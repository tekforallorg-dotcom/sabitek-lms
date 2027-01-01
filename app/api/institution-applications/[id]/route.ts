import { NextRequest } from 'next/server'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { rateLimit, RATE_LIMIT_STANDARD } from '@/lib/rate-limit'
import { extractBearerToken, validateBody } from '@/lib/validations'
import { reviewApplicationSchema } from '@/lib/validations/institution-application'
import { sendWorkspaceWelcomeEmail, sendApplicationRejectionEmail } from '@/lib/email'
import crypto from 'crypto'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Json, TablesInsert } from '@/types/supabase'
import { adminsOf } from '@/lib/institutions/admins.server'
import { issueSignupPass, withdrawSignupPass } from '@/lib/signup-pass.server'
import { isClassEmail } from '@/lib/class-accounts'
import { isClassListAccount } from '@/lib/class-accounts.server'


const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://sabitek.app'

/**
 * Map application org_type to the institution_type enum.
 * 'tutor' maps to 'training_center' (verified instructors get a workspace).
 */
function mapOrgType(orgType: string): string {
  const map: Record<string, string> = {
    school: 'school',
    ngo: 'ngo',
    government: 'government',
    training_center: 'training_center',
    company: 'company',
    tutor: 'training_center',
    other: 'other',
  }
  return map[orgType] || 'other'
}

/**
 * Generate a slug from organisation name.
 * Lowercase, replace spaces/special chars with hyphens, trim.
 */
function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
}

/**
 * Generate a random temporary password (16 chars, URL-safe).
 */
function generateTempPassword(): string {
  return crypto.randomBytes(12).toString('base64url')
}

interface Application {
  id: string
  status: string
  full_name: string
  email: string
  organisation_name: string
  org_type: string
  country: string | null
  institution_id: string | null
}

type Setup =
  | { ok: false; error: string }
  /** `userId`: the applicant, or null when somebody else runs the school by now. */
  | { ok: true; institutionId: string; userId: string | null; tempPassword?: string }

/**
 * Set up the school of an approved application, or finish what an earlier try
 * left undone. Each step first looks at what is there, so it can be run again
 * at any time: one account, one school, one place, whatever happened before.
 *
 * It says `ok` only when somebody can run the school.
 *
 *   1. Find or create the applicant's account
 *   2. Find or create the school, under the application's own id
 *   3. Give the applicant their place as its admin
 */
async function setUpSchool(application: Application): Promise<Setup> {
  const email = application.email.toLowerCase()
  const failed = (error: string): Setup => ({ ok: false, error })
  let tempPassword: string | undefined
  let userId: string

  // A school sign-in name is a pupil's, with no mailbox: it cannot own an organisation.
  if (isClassEmail(email)) {
    return failed('That address is a school sign-in name for a pupil. An organisation needs a real email address.')
  }

  // 1. An existing account is found by the address it signs in with NOW, asked of
  // the sign-in service's own table through a server-only function. A profile's
  // address is a copy taken when the account was made and can be out of date in
  // either direction: it must not decide who gets a workspace.
  const { data: existingAccountId, error: lookupError } = await supabaseAdmin.rpc('account_id_for_email', { p_email: email })
  if (lookupError) {
    console.error('Failed to look up the applicant:', lookupError)
    return failed('We could not look up the applicant.')
  }

  if (existingAccountId) {
    userId = existingAccountId
    if (await isClassListAccount(userId)) {
      return failed("That account is a pupil's school sign-in account. It cannot own an organisation.")
    }
  } else {
    // Create new auth user with temp password
    tempPassword = generateTempPassword()
    // The sign-up gate lets the server create this one account, under this id (see lib/signup-pass.server.ts).
    const passId = await issueSignupPass(email, 'institution_application')
    if (!passId) return failed('Their account could not be made.')
    const { data: newAuth, error: createError } = await supabaseAdmin.auth.admin.createUser({
      id: passId,
      email,
      password: tempPassword,
      email_confirm: true,
      user_metadata: {
        full_name: application.full_name,
        role: 'learner',
      },
      // A record of where the account came from. The sign-up gate does not rely
      // on it (it is written after the gate has run): the pass above is what counts.
      app_metadata: { provisioned_by: 'server' },
    })

    if (createError || !newAuth.user) {
      await withdrawSignupPass(email, passId)
      console.error('Failed to create auth user:', createError)
      return failed('Their account could not be made.')
    }
    userId = newAuth.user.id
  }

  const { data: profile, error: profileError } = await supabaseAdmin
    .from('users')
    .select('id, status')
    .eq('id', userId)
    .maybeSingle()
  if (profileError) return failed('We could not look up the applicant.')
  if (profile && profile.status !== 'active') {
    return failed('The applicant’s account is closed. Open it again under Users first.')
  }
  if (!profile) {
    const { error } = await supabaseAdmin.from('users').insert({
      id: userId,
      email,
      full_name: application.full_name,
      role: 'learner', // base role; institution access via institution_members
    })
    if (error) return failed('Their account could not be made.')
  }

  // 2.
  const institutionId = await findOrCreateSchool(application, userId, email)
  if (!institutionId) return failed('The workspace could not be made.')

  const { error: linkError } = await supabaseAdmin
    .from('institution_applications')
    .update({ institution_id: institutionId })
    .eq('id', application.id)
  if (linkError) {
    console.error('Failed to link the application to its school:', linkError)
    return failed('The workspace could not be linked to the application.')
  }

  // 3. A school that already has an admin is left as it is: they may have
  // changed who runs it since.
  const admins = (await adminsOf([institutionId])).get(institutionId)
  if (admins && !admins.includes(userId)) return { ok: true, institutionId, userId: null }
  if (!admins) {
    const { error: memberError } = await supabaseAdmin.from('institution_members').upsert(
      {
        institution_id: institutionId,
        user_id: userId,
        role: 'institution_admin',
        status: 'active',
        accepted_at: new Date().toISOString(),
      },
      { onConflict: 'institution_id,user_id' }
    )
    if (memberError) console.error('Failed to add institution member:', memberError)
    if (memberError || !(await adminsOf([institutionId])).has(institutionId)) {
      return failed('The applicant could not be made the admin of the school.')
    }
  }

  return { ok: true, institutionId, userId, tempPassword }
}

async function findOrCreateSchool(application: Application, userId: string, email: string): Promise<string | null> {
  if (application.institution_id) return application.institution_id

  // The school has the application's own id, so a second try finds the first one's.
  const existing = async () => {
    const { data, error } = await supabaseAdmin.from('institutions').select('id').eq('id', application.id).maybeSingle()
    if (error) throw new Error(error.message)
    return data?.id ?? null
  }
  const found = await existing()
  if (found) return found

  const base = generateSlug(application.organisation_name) || 'school'
  for (const slug of [base, ...Array.from({ length: 10 }, (_, i) => `${base}-${i + 1}`), `${base}-${Date.now().toString(36)}`]) {
    const { data: taken } = await supabaseAdmin.from('institutions').select('id').eq('slug', slug).maybeSingle()
    if (taken) continue
    const { data: institution, error } = await supabaseAdmin
      .from('institutions')
      .insert({
        id: application.id,
        name: application.organisation_name,
        slug,
        type: mapOrgType(application.org_type) as TablesInsert<'institutions'>['type'],
        status: 'approved',
        created_by: userId,
        contact_email: email,
        country: application.country || null,
      })
      .select('id')
      .single()
    if (institution) return institution.id
    // Taken a moment ago: the address by somebody else, or the id by a second try of ours.
    if (error?.code !== '23505') {
      console.error('Failed to create institution:', error)
      return null
    }
    const ours = await existing()
    if (ours) return ours
  }
  return null
}

/**
 * A new first password for somebody whose account was made here and who has never
 * signed in: the one in an earlier email may not have arrived. Anybody else
 * signs in with the password they have.
 */
async function newFirstPassword(userId: string): Promise<string | undefined> {
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId)
  if (error || !data.user) throw new Error(error?.message ?? 'no such account')
  if (data.user.last_sign_in_at || data.user.app_metadata?.provisioned_by !== 'server') return undefined
  const password = generateTempPassword()
  const { error: notSet } = await supabaseAdmin.auth.admin.updateUserById(userId, { password })
  if (notSet) throw new Error(notSet.message)
  return password
}

/** Was it accepted for delivery? A failure is said to the admin, who can send it again. */
async function sendWelcome(application: Application, userId: string, firstPassword?: string): Promise<boolean> {
  try {
    const tempPassword = firstPassword ?? (await newFirstPassword(userId))
    const result = await sendWorkspaceWelcomeEmail({
      to: application.email.toLowerCase(),
      userName: application.full_name,
      organisationName: application.organisation_name,
      loginUrl: `${APP_URL}/auth/login`,
      isNewUser: !!tempPassword,
      tempPassword,
    })
    if (result?.error) console.error('Workspace welcome email failed:', result.error)
    return !result?.error
  } catch (error) {
    console.error('Failed to send workspace welcome email:', error)
    return false
  }
}

/** Set the school up (again) and, when it is ready, write to its admin. */
async function setUpAndTell(application: Application, again = false) {
  const school = application.organisation_name
  const setup = await setUpSchool(application).catch((error): Setup => {
    console.error('Setting up the school stopped:', error)
    return { ok: false, error: 'Something did not answer.' }
  })
  if (!setup.ok) {
    console.error('Setting up the school did not finish:', setup.error)
    return {
      status: 'approved',
      provisioned: false,
      email_sent: false,
      institution_id: null,
      message: `${school} is approved but not ready yet. ${setup.error}${again ? '' : ' Find it under Approved and press “Finish setting up”.'}`,
    }
  }
  const ready = { status: 'approved', provisioned: true, institution_id: setup.institutionId }
  if (!setup.userId) return { ...ready, email_sent: null, message: `${school} is ready. It already has an admin.` }
  const emailSent = await sendWelcome(application, setup.userId, setup.tempPassword)
  return {
    ...ready,
    email_sent: emailSent,
    message: emailSent
      ? `${school} is ready. We sent the welcome email to ${application.email}.`
      : `${school} is ready, but the welcome email was not sent. Find it under Approved and press “Send the welcome email again”.`,
  }
}

/** The welcome email once more, to the applicant, while they still run the school. */
async function sendWelcomeAgain(application: Application): Promise<{ sent: boolean; message: string }> {
  const { data: userId, error } = await supabaseAdmin.rpc('account_id_for_email', { p_email: application.email.toLowerCase() })
  if (error) throw new Error(error.message)
  const admins = application.institution_id ? await adminsOf([application.institution_id]) : new Map<string, string[]>()
  if (!userId || !application.institution_id || !admins.get(application.institution_id)?.includes(userId)) {
    return { sent: false, message: `${application.email} is not an admin of ${application.organisation_name}, so the email was not sent.` }
  }
  return (await sendWelcome(application, userId))
    ? { sent: true, message: `We sent the welcome email to ${application.email}.` }
    : { sent: false, message: 'The email was not sent. Please try again in a few minutes.' }
}

/**
 * PATCH /api/institution-applications/[id]
 *
 * Approve or reject an application. Super admin only.
 * On approve: sets up the school + sends email.
 * On reject: persists optional rejection_reason and sends rejection email.
 * For an approved one: finish_setup, when the school is not ready, and
 * send_welcome, to send the welcome email again.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: appId } = await params

    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) return ApiErrors.unauthorized()

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) return ApiErrors.unauthorized()

    // Super admin check
    const { data: profile } = await supabaseAdmin
      .from('users')
      .select('is_super_admin')
      .eq('id', user.id)
      .maybeSingle()

    const profileRow = profile as { is_super_admin: boolean } | null
    if (!profileRow?.is_super_admin) {
      return ApiErrors.forbidden('Only super admins can review applications.')
    }

    const rl = rateLimit(`review_app:${user.id}`, RATE_LIMIT_STANDARD)
    if (!rl.success) {
      return ApiErrors.tooManyRequests
        ? ApiErrors.tooManyRequests('Too many requests.')
        : ApiErrors.badRequest('Too many requests.')
    }

    const body = await request.json().catch(() => ({}))
    const validation = validateBody(reviewApplicationSchema, body)
    if (!validation.success) return validation.error

    const { action, review_notes, rejection_reason } = validation.data

    // Fetch current application
    const { data: existing, error: fetchError } = await supabaseAdmin
      .from('institution_applications')
      .select('*')
      .eq('id', appId)
      .maybeSingle()

    if (fetchError || !existing) {
      return ApiErrors.notFound('Application not found.')
    }

    const app: Application = existing
    const audit = async (name: string, before: Json, after: Json) => {
      try {
        await supabaseAdmin.from('audit_logs').insert({
          actor_user_id: user.id,
          action: `institution_application.${name}`,
          entity_type: 'institution_application',
          entity_id: appId,
          before,
          after,
        })
      } catch {}
    }

    if (action === 'finish_setup' || action === 'send_welcome') {
      if (app.status !== 'approved') return ApiErrors.conflict('This application has not been approved.')
      if (action === 'finish_setup') {
        const result = await setUpAndTell(app, true)
        await audit(action, { institution_id: app.institution_id }, { institution_id: result.institution_id, ready: result.provisioned })
        return apiSuccess(result)
      }
      const { sent, message } = await sendWelcomeAgain(app)
      await audit(action, {}, { sent })
      return apiSuccess({ status: 'approved', provisioned: true, email_sent: sent, message })
    }

    if (app.status !== 'pending') {
      return apiSuccess({
        already_reviewed: true,
        status: app.status,
        message: `This application has already been ${app.status}.`,
      })
    }

    const newStatus = action === 'approve' ? 'approved' : 'rejected'

    // Normalise rejection reason: trim whitespace; empty becomes null.
    const normalisedRejectionReason =
      action === 'reject' && rejection_reason && rejection_reason.trim().length > 0
        ? rejection_reason.trim()
        : null

    // Update application status. Once: of two admins at the same moment, one does it.
    const { data: reviewed, error: updateError } = await supabaseAdmin
      .from('institution_applications')
      .update({
        status: newStatus,
        reviewed_by: user.id,
        reviewed_at: new Date().toISOString(),
        review_notes: review_notes || null,
        rejection_reason: action === 'reject' ? normalisedRejectionReason : null,
      })
      .eq('id', appId)
      .eq('status', 'pending')
      .select('id')

    if (updateError) {
      console.error('Error updating application:', updateError)
      return ApiErrors.internal('Failed to update application.')
    }

    if (reviewed.length === 0) return ApiErrors.conflict('Somebody else has just reviewed this application.')

    // The approval stands whatever happens here: what is left undone is finished from its row.
    const setup = action === 'approve' ? await setUpAndTell(app) : null

    // Send rejection email (non-blocking)
    if (action === 'reject') {
      try {
        await sendApplicationRejectionEmail({
          to: app.email,
          userName: app.full_name,
          organisationName: app.organisation_name,
          reason: normalisedRejectionReason,
        })
        console.info('[applications] rejected', { id: appId, hasReason: !!normalisedRejectionReason })
      } catch (emailErr) {
        console.error('[applications] rejection email failed', emailErr)
        // Non-fatal: the rejection itself is recorded; admin can communicate manually.
      }
    }

    await audit(newStatus, { status: 'pending' }, {
      status: newStatus,
      review_notes: review_notes ?? null,
      rejection_reason: normalisedRejectionReason,
      institution_id: setup?.institution_id ?? null,
    })

    if (setup) return apiSuccess(setup)

    return apiSuccess({
      status: 'rejected',
      message: 'Application rejected. Notification email sent.',
    })
  } catch (error) {
    console.error('PATCH /api/institution-applications/[id] error:', error)
    return ApiErrors.internal()
  }
}