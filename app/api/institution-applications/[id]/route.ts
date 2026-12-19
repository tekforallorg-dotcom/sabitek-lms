import { NextRequest } from 'next/server'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { rateLimit, RATE_LIMIT_STANDARD } from '@/lib/rate-limit'
import { extractBearerToken, validateBody } from '@/lib/validations'
import { reviewApplicationSchema } from '@/lib/validations/institution-application'
import { sendWorkspaceWelcomeEmail, sendApplicationRejectionEmail } from '@/lib/email'
import crypto from 'crypto'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { TablesInsert } from '@/types/supabase'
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

/**
 * Provision an institution workspace from an approved application.
 *
 * Steps:
 *   1. Find or create the auth user for the applicant email
 *   2. Ensure a users profile row exists
 *   3. Create the institutions row
 *   4. Make slug unique if collision
 *   5. Insert institution_members as institution_admin
 *   6. Update the application with institution_id
 *   7. Send workspace welcome email
 */
async function provisionWorkspace(application: {
  id: string
  full_name: string
  email: string
  organisation_name: string
  org_type: string
  country: string | null
  role_title: string | null
}, reviewerId: string): Promise<{ success: boolean; error?: string; institution_id?: string; email_sent?: boolean }> {
  const email = application.email.toLowerCase()
  let isNewUser = false
  let tempPassword: string | undefined
  let userId: string

  // A school sign-in name is a pupil's, with no mailbox: it cannot own an organisation.
  if (isClassEmail(email)) {
    return { success: false, error: 'That address is a school sign-in name for a pupil. An organisation needs a real email address.' }
  }

  // 1. Find or create auth user. An existing account is found by its profile's
  // address (one indexed lookup), not by reading the first page of all accounts.
  const { data: existingProfileByEmail, error: lookupError } = await supabaseAdmin
    .from('users')
    .select('id')
    .eq('email', email)
    .maybeSingle()
  if (lookupError) {
    console.error('Failed to look up the applicant:', lookupError)
    return { success: false, error: 'Failed to look up the applicant. Please try again.' }
  }

  if (existingProfileByEmail) {
    userId = existingProfileByEmail.id
    // A profile's address is a copy taken when the account was made. The account itself may
    // have changed its address since, so the copy is not trusted on its own: the workspace
    // goes to this account only if the sign-in service says it still uses this address.
    const { data: account, error: accountError } = await supabaseAdmin.auth.admin.getUserById(userId)
    if (accountError || !account?.user) {
      console.error('Failed to read the applicant\'s account:', accountError)
      return { success: false, error: 'Failed to look up the applicant. Please try again.' }
    }
    if ((account.user.email || '').toLowerCase() !== email) {
      return {
        success: false,
        error: 'The account on file for this address now signs in with a different address. Ask the applicant to apply again with the address they sign in with.',
      }
    }
    if (await isClassListAccount(userId)) {
      return { success: false, error: 'That account is a pupil\'s school sign-in account. It cannot own an organisation.' }
    }
  } else {
    // Create new auth user with temp password
    tempPassword = generateTempPassword()
    // The sign-up gate lets the server create this one account, under this id (see lib/signup-pass.server.ts).
    const passId = await issueSignupPass(email, 'institution_application')
    if (!passId) {
      return { success: false, error: 'Failed to create user account.' }
    }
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
      // An account already signs in with this address, though no profile carries it (it
      // changed its address to this one). It is not handed a workspace on the strength of a
      // typed address: say so plainly instead of failing without a reason.
      if (createError && (createError.code === 'email_exists' || /already (been )?registered/i.test(createError.message || ''))) {
        return {
          success: false,
          error: 'An account already signs in with this address but could not be matched to a profile. Ask the applicant to sign in and apply from their account.',
        }
      }
    }
    if (createError || !newAuth.user) {
      console.error('Failed to create auth user:', createError)
      return { success: false, error: 'Failed to create user account.' }
    }

    userId = newAuth.user.id
    isNewUser = true
  }

  // 2. Ensure users profile row exists
  const { data: existingProfile } = await supabaseAdmin
    .from('users')
    .select('id')
    .eq('id', userId)
    .maybeSingle()

  if (!existingProfile) {
    await supabaseAdmin.from('users').insert({
      id: userId,
      email,
      full_name: application.full_name,
      role: 'learner', // base role; institution access via institution_members
    })
  }

  // 3. Generate unique slug
  let slug = generateSlug(application.organisation_name)
  let slugSuffix = 0
  while (true) {
    const candidateSlug = slugSuffix === 0 ? slug : `${slug}-${slugSuffix}`
    const { data: existing } = await supabaseAdmin
      .from('institutions')
      .select('id')
      .eq('slug', candidateSlug)
      .maybeSingle()

    if (!existing) {
      slug = candidateSlug
      break
    }
    slugSuffix++
    if (slugSuffix > 10) {
      slug = `${slug}-${Date.now().toString(36)}`
      break
    }
  }

  // 4. Create institution
  const institutionType = mapOrgType(application.org_type)

  const { data: institution, error: instError } = await supabaseAdmin
    .from('institutions')
    .insert({
      name: application.organisation_name,
      slug,
      type: institutionType as TablesInsert<'institutions'>['type'],
      status: 'approved',
      created_by: userId,
      contact_email: email,
      country: application.country || null,
    })
    .select('id')
    .single()

  if (instError || !institution) {
    console.error('Failed to create institution:', instError)
    return { success: false, error: 'Failed to create institution workspace.' }
  }

  const institutionId = (institution as { id: string }).id

  // 5. Add as institution_admin
  const { error: memberError } = await supabaseAdmin
    .from('institution_members')
    .insert({
      institution_id: institutionId,
      user_id: userId,
      role: 'institution_admin',
      status: 'active',
    })

  if (memberError) {
    console.error('Failed to add institution member:', memberError)
    // Non-fatal: institution exists, member can be added manually
  }

  // 6. Update application with institution_id
  await supabaseAdmin
    .from('institution_applications')
    .update({ institution_id: institutionId })
    .eq('id', application.id)

  // 7. Send welcome email. Non-fatal, but surfaced to the admin UI so a
  // silent Resend failure (bad API key / unverified domain) is visible.
  const loginUrl = `${APP_URL}/auth/login`
  let emailSent = false
  try {
    const result = await sendWorkspaceWelcomeEmail({
      to: email,
      userName: application.full_name,
      organisationName: application.organisation_name,
      loginUrl,
      isNewUser,
      tempPassword,
    })
    emailSent = !result?.error
    if (result?.error) {
      console.error('Workspace welcome email failed:', result.error)
    }
  } catch (emailErr) {
    console.error('Failed to send workspace welcome email:', emailErr)
  }

  return { success: true, institution_id: institutionId, email_sent: emailSent }
}

/**
 * PATCH /api/institution-applications/[id]
 *
 * Approve or reject an application. Super admin only.
 * On approve: auto-provisions institution workspace + sends email.
 * On reject: persists optional rejection_reason and sends rejection email.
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

    const app = existing as {
      id: string
      status: string
      full_name: string
      email: string
      organisation_name: string
      org_type: string
      country: string | null
      role_title: string | null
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

    // Update application status
    const { error: updateError } = await supabaseAdmin
      .from('institution_applications')
      .update({
        status: newStatus,
        reviewed_by: user.id,
        reviewed_at: new Date().toISOString(),
        review_notes: review_notes || null,
        rejection_reason: action === 'reject' ? normalisedRejectionReason : null,
      })
      .eq('id', appId)

    if (updateError) {
      console.error('Error updating application:', updateError)
      return ApiErrors.internal('Failed to update application.')
    }

    // Auto-provision on approval
    let provisionResult: { success: boolean; error?: string; institution_id?: string; email_sent?: boolean } | null = null
    if (action === 'approve') {
      provisionResult = await provisionWorkspace(app, user.id)
      if (!provisionResult.success) {
        console.error('Workspace provisioning failed:', provisionResult.error)
        // Status is already approved. Log the failure but don't revert.
        // Admin can see the error and retry or provision manually.
      }
    }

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

    // Audit log (non-blocking)
    try {
      await supabaseAdmin.from('audit_logs').insert({
        actor_user_id: user.id,
        action: `institution_application.${newStatus}`,
        entity_type: 'institution_application',
        entity_id: appId,
        before: { status: 'pending' },
        after: {
          status: newStatus,
          review_notes,
          rejection_reason: action === 'reject' ? normalisedRejectionReason : null,
          institution_id: provisionResult?.institution_id || null,
        },
      })
    } catch {}

    if (action === 'approve') {
      const emailSent = provisionResult?.email_sent === true
      return apiSuccess({
        status: 'approved',
        provisioned: provisionResult?.success || false,
        email_sent: emailSent,
        institution_id: provisionResult?.institution_id || null,
        message: provisionResult?.success
          ? emailSent
            ? 'Application approved. Workspace created and welcome email sent.'
            : 'Application approved and workspace created, but the welcome email FAILED to send. Check the Resend API key and sender domain, then contact the applicant manually.'
          : `Application approved, but workspace provisioning had an issue: ${provisionResult?.error || 'Unknown error'}. You may need to provision manually.`,
      })
    }

    return apiSuccess({
      status: 'rejected',
      message: 'Application rejected. Notification email sent.',
    })
  } catch (error) {
    console.error('PATCH /api/institution-applications/[id] error:', error)
    return ApiErrors.internal()
  }
}