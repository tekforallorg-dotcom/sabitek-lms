import { NextRequest } from 'next/server'
import { extractBearerToken } from '@/lib/validations'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { STAFF_HOME } from '@/lib/permissions'
import { isClassEmail } from '@/lib/class-accounts'
import { isClassListAccount } from '@/lib/class-accounts.server'


/**
 * Accept an institution team invite (authenticated).
 * Creates/activates the institution_members row with the invite's role.
 * Instructor invites also upgrade users.role so the instructor
 * dashboard and course builder unlock.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token: inviteToken } = await params

    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) return ApiErrors.unauthorized()

    const { data: { user } } = await supabaseAdmin.auth.getUser(token)
    if (!user) return ApiErrors.unauthorized()

    // A class-list account is a pupil's: teachers of the school can replace its
    // password, so it must never come to hold a staff role, here or at another school.
    if (isClassEmail(user.email) || (await isClassListAccount(user.id))) {
      return ApiErrors.forbidden('A school sign-in account cannot join a team. Ask for an invite to your own email address.')
    }

    const { data: invite } = await supabaseAdmin
      .from('institution_invites')
      .select('*, institution:institutions(name, status)')
      .eq('token', inviteToken)
      .single()

    if (!invite) return ApiErrors.notFound('Invite not found')
    if (invite.status !== 'ACTIVE') return ApiErrors.conflict('This invite is no longer active')
    // An invite only works for an institution a platform admin has approved:
    // accepting it can create an account and make someone an instructor.
    const invitingInstitution = Array.isArray(invite.institution) ? invite.institution[0] : invite.institution
    if (invitingInstitution?.status !== 'approved') {
      return ApiErrors.conflict('This institution is not approved yet, so its invites are not open')
    }
    if (invite.expires_at && new Date(invite.expires_at) < new Date()) {
      return ApiErrors.conflict('This invite has expired')
    }
    if (invite.max_uses !== null && invite.use_count >= invite.max_uses) {
      return ApiErrors.conflict('This invite has been fully used')
    }
    // An invite sent to one address is for the account with that address,
    // not for whoever ends up holding the link. Registering checks the same.
    if (invite.email && (user.email || '').toLowerCase() !== String(invite.email).toLowerCase()) {
      return ApiErrors.forbidden(
        'This invite was sent to a different email address. Sign in with that address to accept it.'
      )
    }

    // Existing membership: activate/upgrade instead of duplicating.
    const { data: existing } = await supabaseAdmin
      .from('institution_members')
      .select('id, status, role')
      .eq('institution_id', invite.institution_id)
      .eq('user_id', user.id)
      .single()

    let memberId: string

    if (existing) {
      if (existing.status === 'active' && existing.role === invite.role) {
        return apiSuccess({ joined: true, already_member: true, role: existing.role })
      }
      // What somebody does is changed by the admin on the team list, where an
      // instructor's courses are handed over first.
      if (existing.status === 'active') {
        return ApiErrors.badRequest('You are already on this team. Ask your school admin to change what you do.')
      }
      const { data: updated, error: updateError } = await supabaseAdmin
        .from('institution_members')
        .update({ status: 'active', role: invite.role, accepted_at: new Date().toISOString() })
        .eq('id', existing.id)
        // Two invites opened at once: the first one counts.
        .neq('status', 'active')
        .select('id')
        .single()
      if (updateError || !updated) {
        console.error('Member update error:', updateError)
        return ApiErrors.internal('Failed to join')
      }
      memberId = updated.id
    } else {
      const { data: inserted, error: insertError } = await supabaseAdmin
        .from('institution_members')
        .insert({
          institution_id: invite.institution_id,
          user_id: user.id,
          role: invite.role,
          status: 'active',
          invited_by: invite.created_by,
          invited_at: invite.created_at,
          accepted_at: new Date().toISOString(),
        })
        .select('id')
        .single()
      if (insertError || !inserted) {
        console.error('Member insert error:', insertError)
        return ApiErrors.internal('Failed to join')
      }
      memberId = inserted.id
    }

    // (A place as an instructor opens the instructor's area by itself: see
    // teaching_follows_place in supabase/migrations/20270101_role_access.sql.)

    // Count the use; exhaust when the cap is reached.
    const newUseCount = (invite.use_count || 0) + 1
    await supabaseAdmin
      .from('institution_invites')
      .update({
        use_count: newUseCount,
        ...(invite.max_uses !== null && newUseCount >= invite.max_uses
          ? { status: 'EXHAUSTED' }
          : {}),
      })
      .eq('id', invite.id)

    await supabaseAdmin.from('audit_logs').insert({
      actor_user_id: user.id,
      action: 'institution_invite.accepted',
      entity_type: 'institution_member',
      entity_id: memberId,
      after: { institution_id: invite.institution_id, role: invite.role },
    })

    const institution = Array.isArray(invite.institution) ? invite.institution[0] : invite.institution

    return apiSuccess({
      joined: true,
      role: invite.role,
      institution_name: institution?.name || 'Institution',
      next_route: STAFF_HOME[invite.role],
    })
  } catch (error) {
    console.error('Team invite accept error:', error)
    return ApiErrors.internal()
  }
}
