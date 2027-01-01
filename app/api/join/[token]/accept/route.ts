import { NextRequest } from 'next/server'
import { extractBearerToken } from '@/lib/validations'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { rateLimit, RATE_LIMIT_STANDARD } from '@/lib/rate-limit'
import { checkDomainAllowlist } from '@/lib/domain-check'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { CLASS_FULL } from '@/lib/cohorts/full'
import type { Tables } from '@/types/supabase'


/**
 * POST /api/join/[token]/accept
 *
 * AUTHENTICATED endpoint.
 *
 * Flow:
 *   1. Validate invite token (active, not expired, not exhausted)
 *   2. Check cohort is open for enrollment
 *   3. Take the place (claim_cohort_invite): the seat, the cohort_members row and
 *      the invite's use, in one step
 *      - Status = 'active' for invite_only / public / access_code modes
 *      - Status = 'pending_approval' for approval_required mode
 *   4. Write audit log
 *
 * Idempotency: if the user is already a member of this cohort, returns the
 * existing membership without creating a duplicate or incrementing use_count.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params

    if (!token || typeof token !== 'string' || token.length < 16 || token.length > 64) {
      return ApiErrors.notFound('Invite not found')
    }

    // Auth
    const bearerToken = extractBearerToken(request.headers.get('authorization'))
    if (!bearerToken) return ApiErrors.unauthorized()

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(bearerToken)
    if (authError || !user) return ApiErrors.unauthorized()

    // Rate limit accept attempts per user (not IP, to avoid shared-NAT issues)
    const rl = rateLimit(`invite_accept:${user.id}`, RATE_LIMIT_STANDARD)
    if (!rl.success) {
      return ApiErrors.tooManyRequests('Too many requests')
    }

    // ── 1. Fetch invite + cohort + related context ──
    const { data: invite, error: inviteErr } = await supabaseAdmin
      .from('cohort_invites')
      .select(`
        id,
        cohort_id,
        status,
        expires_at,
        max_uses,
        use_count,
        cohort:cohorts!inner(
          id,
          name,
          enrollment_mode,
          seat_limit,
          status,
          default_sponsorship,
          program:programs!inner(id, name, institution_id)
        )
      `)
      .eq('token', token)
      .maybeSingle()

    if (inviteErr || !invite) {
      return ApiErrors.notFound('Invite not found')
    }

    const cohort = invite.cohort as any

    // ── 2. Already in the class? ──
    // Before the invite is looked at: the answer to their last try may have been lost.
    const { data: existingMember } = await supabaseAdmin
      .from('cohort_members')
      .select('id, status, sponsorship, joined_at, applied_at, created_at')
      .eq('cohort_id', invite.cohort_id)
      .eq('user_id', user.id)
      .maybeSingle()

    if (existingMember) {
      // Already enrolled — return success without side effects
      return apiSuccess({
        already_member: true,
        membership: existingMember,
        cohort_id: invite.cohort_id,
        program_id: cohort.program.id,
        cohort_name: cohort.name,
        program_name: cohort.program.name,
      })
    }

    // ── 3. Validate invite is usable ──
    const now = new Date()

    if (invite.status !== 'ACTIVE') {
      return ApiErrors.badRequest(`This invite is ${invite.status.toLowerCase()}`)
    }
    if (invite.expires_at && new Date(invite.expires_at) < now) {
      return ApiErrors.badRequest('This invite has expired')
    }
    if (invite.max_uses !== null && invite.use_count >= invite.max_uses) {
      return ApiErrors.badRequest('This invite has reached its maximum uses')
    }

    // ── 4. Validate cohort is joinable ──
    if (cohort.status !== 'active') {
      return ApiErrors.badRequest(
        cohort.status === 'draft'
          ? 'This class is not open yet. Ask your teacher to open it.'
          : 'This class has closed. Ask your teacher for a new link.'
      )
    }

    // ── 4b. Domain allowlist check ──
    const domainCheck = await checkDomainAllowlist(
      cohort.program.institution_id,
      user.email || ''
    )
    if (!domainCheck.allowed) {
      return ApiErrors.forbidden(domainCheck.reason || 'Your email domain is not allowed for this institution')
    }

    // ── 5. Take the place ──
    // The invite, the class and its seats are checked again and the use is
    // counted in one step, so an invite for one person admits one person.
    const { data: claim, error: claimError } = await supabaseAdmin.rpc('claim_cohort_invite', {
      p_token: token,
      p_user_id: user.id,
    })
    if (claimError) {
      console.error('claim_cohort_invite failed:', claimError)
      return ApiErrors.internal('Failed to join cohort')
    }
    const { result, member } = claim as unknown as {
      result: 'joined' | 'already_member' | 'not_found' | 'invite_closed' | 'class_closed' | 'class_full'
      member: Tables<'cohort_members'>
    }
    if (result === 'not_found') return ApiErrors.notFound('Invite not found')
    if (result === 'invite_closed') return ApiErrors.badRequest('This invite has reached its maximum uses')
    if (result === 'class_closed') return ApiErrors.badRequest('This class has closed. Ask your teacher for a new link.')
    if (result === 'class_full') return ApiErrors.badRequest(CLASS_FULL)
    if (result === 'already_member') {
      return apiSuccess({
        already_member: true,
        membership: member,
        cohort_id: invite.cohort_id,
        program_id: cohort.program.id,
        cohort_name: cohort.name,
        program_name: cohort.program.name,
      })
    }
    const memberStatus = member.status

    // ── 6. Audit log ──
    await supabaseAdmin.from('audit_logs').insert({
      actor_user_id: user.id,
      action:
        memberStatus === 'pending_approval'
          ? 'cohort_invite.accepted_pending'
          : 'cohort_invite.accepted',
      entity_type: 'cohort_member',
      entity_id: member.id,
      after: {
        cohort_id: invite.cohort_id,
        invite_id: invite.id,
        status: memberStatus,
        sponsorship: member.sponsorship,
      },
    })

    return apiSuccess(
      {
        already_member: false,
        membership: {
          id: member.id,
          status: member.status,
          sponsorship: member.sponsorship,
          joined_at: member.joined_at,
          applied_at: member.applied_at,
        },
        cohort_id: invite.cohort_id,
        program_id: cohort.program.id,
        cohort_name: cohort.name,
        program_name: cohort.program.name,
        requires_approval: memberStatus === 'pending_approval',
      },
      201
    )
  } catch (error) {
    console.error('Invite accept error:', error)
    return ApiErrors.internal()
  }
}