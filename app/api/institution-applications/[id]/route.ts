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

interface Application {
  id: string
  status: string
  full_name: string
  email: string
  organisation_name: string
  org_type: string
  country: string | null
  institution_id: string | null
  /** The account the school was approved for. Once it is set, the address is never looked up again. */
  applicant_user_id: string | null
}

type Setup =
  /** `similar`: schools that may be this one already. A person says whether one is. */
  | { ok: false; error: string; similar?: { id: string; name: string }[] }
  /** `userId`: the applicant, or null when somebody else runs the school by now. */
  | { ok: true; institutionId: string; userId: string | null }

const failed = (error: string) => ({ ok: false as const, error })

/**
 * Set up the school of an approved application, or finish what an earlier try
 * left undone. Each step first looks at what is there, so it can be run again
 * at any time: one account, one school, one place, whatever happened before.
 *
 * It says `ok` only when somebody can run the school.
 *
 *   1. Settle which account the school is for, and write that down for good
 *   2. Find or create the school, under the application's own id
 *   3. Give that account its place as the admin
 */
async function setUpSchool(application: Application, notThese: string[]): Promise<Setup> {
  const email = application.email.toLowerCase()

  // A school sign-in name is a pupil's, with no mailbox: it cannot own an organisation.
  if (isClassEmail(email)) {
    return failed('That address is a school sign-in name for a pupil. An organisation needs a real email address.')
  }

  // The school has the application's own id, so a second try finds the first one's.
  const { data: school, error: schoolError } = await supabaseAdmin
    .from('institutions')
    .select('id, created_by')
    .eq('id', application.institution_id ?? application.id)
    .maybeSingle()
  if (schoolError) return failed('We could not look up the school.')

  // Somebody runs it already: there is nothing to set up, and nobody to choose.
  // (Before the account was written down, the school itself said who it was made for.)
  const known = application.applicant_user_id ?? school?.created_by ?? null
  const running = school && application.institution_id ? (await adminsOf([school.id])).get(school.id) : undefined
  if (school && running) {
    return { ok: true, institutionId: school.id, userId: known && running.includes(known) ? known : null }
  }

  // 1.
  let userId = known
  if (!userId) {
    const { data: theirs, error: lookupError } = await accountUsing(email)
    if (lookupError) {
      console.error('Failed to look up the applicant:', lookupError)
      return failed('We could not look up the applicant.')
    }
    userId = theirs
  }
  // Before anything is made for them: an earlier release may have made the school
  // without writing that down, or somebody applied twice. Which one it is, is not guessed.
  if (!school) {
    const similar = await schoolsLike(application, email, userId)
    // A yes is for the schools that were shown, not for one that has appeared since.
    if (similar.some(({ id }) => !notThese.includes(id))) {
      const names = similar.map(({ name }) => name).join(', ')
      return { ...failed(`There is already a school called ${names}, which may be this one. Nothing was made.`), similar }
    }
  }
  if (!userId) {
    const made = await createAccount(application, email)
    if (!made) return failed('Their account could not be made.')
    userId = made
  }
  if (await isClassListAccount(userId)) {
    return failed("That account is a pupil's school sign-in account. It cannot own an organisation.")
  }
  // One that is only the school's own word is checked before it is written down.
  let problem = known ? await problemWith(userId, application, email) : null
  if (problem) return failed(problem)
  if (!application.applicant_user_id) {
    // Only if nobody has: two tries at the same moment are for one account.
    const { data: written, error } = await supabaseAdmin
      .from('institution_applications')
      .update({ applicant_user_id: userId })
      .eq('id', application.id)
      .is('applicant_user_id', null)
      .select('id')
    if (error) console.error('Failed to write down whose school it is:', error)
    if (error || written.length === 0) return failed('We could not save whose school it is.')
  }
  if (!known) problem = await problemWith(userId, application, email)
  if (problem) return failed(problem)

  // 2.
  const institutionId = school?.id ?? (await createSchool(application, userId, email))
  if (!institutionId) return failed('The workspace could not be made.')

  const { error: linkError } = await supabaseAdmin
    .from('institution_applications')
    .update({ institution_id: institutionId })
    .eq('id', application.id)
  if (linkError) {
    console.error('Failed to link the application to its school:', linkError)
    return failed('The workspace could not be linked to the application.')
  }

  // 3. A school that got an admin meanwhile is left as it is.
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

  return { ok: true, institutionId, userId }
}

/**
 * The account that signs in with this address NOW, asked of the sign-in
 * service's own table through a server-only function. A profile's address is a
 * copy taken when the account was made and can be out of date in either
 * direction: it must not decide who gets a workspace. Asked once for an
 * application: see `applicant_user_id`.
 */
const accountUsing = (email: string) => supabaseAdmin.rpc('account_id_for_email', { p_email: email })

async function createAccount(application: Application, email: string): Promise<string | null> {
  // The sign-up gate lets the server create this one account, under this id (see lib/signup-pass.server.ts).
  const passId = await issueSignupPass(email, 'institution_application')
  if (!passId) return null
  const { data: newAuth, error: createError } = await supabaseAdmin.auth.admin.createUser({
    id: passId,
    email,
    // Nobody is told this one: they choose their own from the welcome email.
    password: crypto.randomBytes(24).toString('base64url'),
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
    return null
  }
  return newAuth.user.id
}

/** Why this account may not be given the school, or null. Makes its profile if it has none. */
async function problemWith(userId: string, application: Application, email: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId)
  if (error && error.status !== 404) return 'We could not look up the applicant.'
  if (data.user?.email?.toLowerCase() !== email) {
    return `The account this school was approved for no longer uses ${email}. Nobody was given the school. Ask the school who should run it.`
  }

  const { data: profile, error: profileError } = await supabaseAdmin.from('users').select('id, status').eq('id', userId).maybeSingle()
  if (profileError) return 'We could not look up the applicant.'
  if (profile) return profile.status === 'active' ? null : 'The applicant’s account is closed. Open it again under Users first.'

  const { error: notMade } = await supabaseAdmin.from('users').insert({
    id: userId,
    email,
    full_name: application.full_name,
    role: 'learner', // base role; institution access via institution_members
  })
  return notMade ? 'Their account could not be made.' : null
}

/** Every school that no application is linked to, of this applicant or of this name. */
async function schoolsLike(application: Application, email: string, userId: string | null): Promise<{ id: string; name: string }[]> {
  const schools = () => supabaseAdmin.from('institutions').select('id, name')
  const name = application.organisation_name.trim().replace(/[\\%_]/g, '\\$&')
  const answers = await Promise.all([
    schools().ilike('name', name),
    schools().eq('contact_email', email),
    ...(userId ? [schools().eq('created_by', userId)] : []),
  ])
  const found = answers.flatMap(({ data, error }) => {
    if (error) throw new Error(error.message)
    return data
  })
  if (found.length === 0) return []
  const { data: linked, error } = await supabaseAdmin
    .from('institution_applications')
    .select('institution_id')
    .in('institution_id', found.map((school) => school.id))
  if (error) throw new Error(error.message)
  const taken = new Set(linked.map((other) => other.institution_id))
  return [...new Map(found.filter((school) => !taken.has(school.id)).map((school) => [school.id, school])).values()]
}

async function createSchool(application: Application, userId: string, email: string): Promise<string | null> {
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
    const { data: ours } = await supabaseAdmin.from('institutions').select('id').eq('id', application.id).maybeSingle()
    if (ours) return ours.id
  }
  return null
}

/**
 * Write to the admin of the school, if this account still has the address it was
 * approved with. Somebody who has never signed in gets a link to choose a
 * password; anybody else is told to sign in. No password is ever set or sent.
 */
async function sendWelcome(application: Application, userId: string): Promise<boolean> {
  try {
    const email = application.email.toLowerCase()
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId)
    if (error) throw error
    if (data.user.email?.toLowerCase() !== email) throw new Error('the account has another address now')

    let choosePasswordUrl: string | undefined
    if (!data.user.last_sign_in_at) {
      const { data: link, error: noLink } = await supabaseAdmin.auth.admin.generateLink({ type: 'recovery', email })
      if (noLink) throw noLink
      // The link is for whoever has the address at this moment: it has to be the same person.
      if (link.user.id !== userId) throw new Error('the address belongs to another account now')
      choosePasswordUrl = `${APP_URL}/auth/confirm?type=recovery&token_hash=${encodeURIComponent(link.properties.hashed_token)}`
    }
    const result = await sendWorkspaceWelcomeEmail({
      to: email,
      userName: application.full_name,
      organisationName: application.organisation_name,
      loginUrl: `${APP_URL}/auth/login`,
      choosePasswordUrl,
    })
    if (result?.error) console.error('Workspace welcome email failed:', result.error)
    return !result?.error
  } catch (error) {
    console.error('Failed to send workspace welcome email:', error)
    return false
  }
}

/** Set the school up (again) and, when it is ready, write to its admin. */
async function setUpAndTell(application: Application, { again = false, notThese = [] as string[] } = {}) {
  const school = application.organisation_name
  const setup = await setUpSchool(application, notThese).catch((error): Setup => {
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
      similar: setup.similar ?? null,
      message: `${school} is approved but not ready yet. ${setup.error}${again ? '' : ' Find it under Approved and press “Finish setting up”.'}`,
    }
  }
  const ready = { status: 'approved', provisioned: true, institution_id: setup.institutionId }
  if (!setup.userId) return { ...ready, email_sent: null, message: `${school} is ready. It already has an admin.` }
  const emailSent = await sendWelcome(application, setup.userId)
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
  const notTheirs = { sent: false, message: `${application.email} is not an admin of ${application.organisation_name}, so the email was not sent.` }
  if (!application.institution_id) return notTheirs
  const { data: school, error } = await supabaseAdmin.from('institutions').select('created_by').eq('id', application.institution_id).maybeSingle()
  if (error) throw new Error(error.message)
  const userId = application.applicant_user_id ?? school?.created_by
  const admins = (await adminsOf([application.institution_id])).get(application.institution_id)
  if (!userId || !admins?.includes(userId)) return notTheirs
  return (await sendWelcome(application, userId))
    ? { sent: true, message: `We sent the welcome email to ${application.email}.` }
    : { sent: false, message: `The email was not sent. Try again in a few minutes. If it keeps failing, check that they still use ${application.email}.` }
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
        const result = await setUpAndTell(app, { again: true, notThese: validation.data.separate_from })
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