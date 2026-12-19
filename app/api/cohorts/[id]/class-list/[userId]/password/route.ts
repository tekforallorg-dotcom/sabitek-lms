import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/api-auth'
import { ApiErrors } from '@/lib/api-response'
import { rateLimit, RATE_LIMIT_STANDARD } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { displaySignInName } from '@/lib/class-accounts'
import {
  CLASS_LIST_STAFF,
  SEAT_HOLDING_STATUSES,
  resettableClassAccount,
  loadClassListContext,
  newStartingPassword,
  passwordForAttempt,
} from '@/lib/class-accounts.server'

/**
 * The longest this request may run. The page counts on it: after a lost answer
 * it keeps asking under the same attempt for much longer than this, so a
 * request still running here cannot set a password the page does not know.
 */
export const maxDuration = 60

type RouteParams = { params: Promise<{ id: string; userId: string }> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/cohorts/[id]/class-list/[userId]/password
 *
 * Give a pupil a new password. A class-list account has no mailbox, so the
 * usual "email me a reset link" cannot work: the pupil asks a teacher, and the
 * teacher does this.
 *
 * Only for accounts that were made from a class list of the same institution,
 * are in this cohort, and are still nothing more than a pupil (see
 * resettableClassAccount). It must never work on an ordinary account, or on a
 * class account that has since been given a staff role anywhere: that would
 * let staff take over someone who holds more than a pupil's own work.
 *
 * The page sends an `attempt` (a random id it made). One attempt always gives
 * one password. If the answer is lost, the page asks again under the same
 * attempt, and the two requests set the same password, so it does not matter
 * which of them the sign-in service applies last.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: cohortId, userId } = await params
    if (!UUID.test(userId)) return ApiErrors.notFound('Pupil not found')

    const auth = await requireUser(request)
    if ('error' in auth) return auth.error

    if (!rateLimit(`class_password:${auth.user.id}`, RATE_LIMIT_STANDARD).success) {
      return ApiErrors.tooManyRequests('Too many requests')
    }

    const access = await loadClassListContext(auth.user.id, cohortId, CLASS_LIST_STAFF)
    if (!access.ok) {
      if (access.reason === 'unavailable') return ApiErrors.internal('We could not check your access just now. Please try again.')
      if (access.reason === 'not_found') return ApiErrors.notFound('Cohort not found')
      if (access.reason === 'not_approved') return ApiErrors.forbidden('This organisation has not been approved yet')
      return ApiErrors.forbidden('You do not have access to this class list')
    }
    const { institution } = access.context

    const { data: member } = await supabaseAdmin
      .from('cohort_members')
      .select('id')
      .eq('cohort_id', cohortId)
      .eq('user_id', userId)
      .in('status', [...SEAT_HOLDING_STATUSES])
      .maybeSingle()
    if (!member) return ApiErrors.notFound('Pupil not found in this cohort')

    const account = await resettableClassAccount(userId, institution.id)
    if (!account) {
      return ApiErrors.forbidden('Only class-list accounts can be given a new password here')
    }

    const sent = await request.json().catch(() => null)
    const attempt = typeof sent?.attempt === 'string' && UUID.test(sent.attempt) ? sent.attempt : null
    const password = attempt ? passwordForAttempt(userId, attempt) : newStartingPassword()
    const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { password })
    if (error) {
      console.error('Class account password reset failed:', error.message)
      return ApiErrors.internal('Could not set a new password. Please try again.')
    }

    const { error: logError } = await supabaseAdmin.from('audit_logs').insert({
      actor_user_id: auth.user.id,
      action: 'class_list.password_reset',
      entity_type: 'user',
      entity_id: userId,
      after: { cohort_id: cohortId, institution_id: institution.id },
    })
    // The password is already changed and must still reach the teacher. What could not be written down is in the server log.
    if (logError) console.error('Class list password entry not written:', logError.message, auth.user.id, userId)

    return NextResponse.json(
      { user_id: userId, sign_in_name: displaySignInName(account.email), password },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (error) {
    console.error('POST class-list password error:', error)
    return ApiErrors.internal()
  }
}
