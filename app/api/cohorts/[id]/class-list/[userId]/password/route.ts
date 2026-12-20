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
  passwordForAttempt,
} from '@/lib/class-accounts.server'

/**
 * The longest this request may run. The page counts on it: after a lost answer
 * it keeps asking under the same attempt for much longer than this, so a
 * request still running here cannot set a password the page does not know.
 */
export const maxDuration = 60
/** How long an attempt holds a pupil against other attempts. Must be longer than `maxDuration`. */
const ATTEMPT_WINDOW_SECONDS = 75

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
 * Two requests for one pupil must never cross, or the slip a teacher holds
 * could carry a password that a slower request has since replaced. Two things
 * together prevent that, and neither depends on what a browser remembers:
 *
 *  - The page sends an `attempt` (a random id it made). One attempt always
 *    gives one password. If the answer is lost, the page asks again under the
 *    same attempt, and the two requests set the same password, whichever lands
 *    last.
 *  - Which password the account is KNOWN to have is recorded separately, as a
 *    REVISION the database hands out after the sign-in service has accepted
 *    the password (confirm_class_password_attempt), and only if the password
 *    changed exactly once since this attempt began. Any other change, by any
 *    route, makes it unknown. The revision goes out with the password; a slip
 *    is good only while the class still names it.
 *  - The database remembers the attempt in hand for each pupil
 *    (begin_class_password_attempt). A request under ANOTHER attempt is refused
 *    until the one in hand can no longer be running (`ATTEMPT_WINDOW_SECONDS`,
 *    longer than this route may run), and is told how long to wait. So a page
 *    that was reloaded, a second member of staff, or a teacher replacing a
 *    password again straight away all wait, and then get a password of their own.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: cohortId, userId } = await params
    if (!UUID.test(userId)) return ApiErrors.notFound('Pupil not found')
    const sent = await request.json().catch(() => null)
    const attempt = typeof sent?.attempt === 'string' && UUID.test(sent.attempt) ? sent.attempt.toLowerCase() : null
    // Without an attempt the password could not be the same on a retry. Nothing is changed.
    if (!attempt) return ApiErrors.badRequest('This request cannot be read. Reload the page and try again.')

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

    const { data: begun, error: attemptError } = await supabaseAdmin.rpc('begin_class_password_attempt', {
      p_user_id: userId,
      p_attempt: attempt,
      p_window_seconds: ATTEMPT_WINDOW_SECONDS,
    })
    const turn = begun as { wait?: unknown; generation?: unknown } | null
    const wait = typeof turn?.wait === 'number' ? turn.wait : 0
    // The number the database gave THIS request: it is handed back with the confirmation, so that
    // no other request (even one under the same attempt) can confirm in its place.
    const generation = typeof turn?.generation === 'number' ? turn.generation : null
    if (attemptError || (wait <= 0 && generation === null)) {
      if (attemptError) console.error('Class account password attempt not recorded:', attemptError.message)
      return ApiErrors.internal('Could not set a new password. Please try again.')
    }
    if (wait > 0) {
      // Another attempt for this pupil may still be running. Nothing is changed by this request.
      return NextResponse.json(
        {
          error: `A new password for this pupil was asked for a moment ago. Try again in ${wait} ${wait === 1 ? 'second' : 'seconds'}.`,
          wait_seconds: wait,
        },
        { status: 409, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    const password = passwordForAttempt(userId, attempt)
    const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { password })
    if (error) {
      console.error('Class account password reset failed:', error.message)
      return ApiErrors.internal('Could not set a new password. Please try again.')
    }

    // The account has this attempt's password now: say so, so that slips carrying it are good and
    // slips carrying another are not. (The database forgot what it knew the moment the password
    // changed.) If this cannot be written, nothing is known, and the page will not show the slip
    // as good: the teacher is told to ask once more, under the same attempt.
    const { data: revision, error: confirmError } = await supabaseAdmin.rpc('confirm_class_password_attempt', {
      p_user_id: userId,
      p_attempt: attempt,
      p_generation: generation as number,
    })
    // No revision: the database will not say this request's password is the one the account has
    // (the password changed again in the same moment, the pupil changing their own for one, or
    // another request has begun since, even under the same attempt). Then nobody may be handed
    // this password as good; the page asks again.
    if (confirmError || typeof revision !== 'number') {
      if (confirmError) console.error('Class account password attempt not confirmed:', confirmError.message)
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
      { user_id: userId, sign_in_name: displaySignInName(account.email), password, revision },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (error) {
    console.error('POST class-list password error:', error)
    return ApiErrors.internal()
  }
}
