import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isAccountActive } from '@/lib/account-gate.server'
import { ACCOUNT_CLOSED } from '@/lib/api-refusals'
import { ApiErrors, apiError, tooManyRequests } from '@/lib/api-response'
import { rateLimit } from '@/lib/rate-limit'
import { pathGroup, rateLimitFor } from '@/lib/request-identity'

/**
 * Who is opening a lesson or handing in a quiz. The middleware lets these two
 * through while it is waiting to hear who somebody is, so what it does for
 * everybody else happens here: the pupil has an allowance of their own, never
 * shared with the school's address, and a closed account gets no further.
 *
 *   const pupil = await classworkPupil(request, token)
 *   if ('refusal' in pupil) return pupil.refusal
 */
export async function classworkPupil(
  request: Request,
  token: string
): Promise<{ userId: string } | { refusal: NextResponse }> {
  const { data, error } = await supabaseAdmin.auth.getUser(token)
  const userId = data?.user?.id
  if (!userId) {
    // No answer is not "you are not signed in": the page would send them to sign in again.
    const unanswered = error?.name === 'AuthRetryableFetchError' || error?.status === 429 || (error?.status ?? 0) >= 500
    return { refusal: unanswered ? apiError('We could not check who you are. Please try again.', 503) : ApiErrors.unauthorized() }
  }

  const path = new URL(request.url).pathname
  const allowance = rateLimitFor(path, request.method, 'person')
  if (allowance) {
    const count = rateLimit(`pupil:${userId}:${pathGroup(path)}:${allowance.bucket}`, allowance.config)
    if (!count.success) return { refusal: tooManyRequests(count.limit, count.resetAt) }
  }

  // Lessons and grades wait until it is known: a database that does not answer
  // must not open them to somebody who was suspended.
  const active = await isAccountActive(userId)
  if (active === null) return { refusal: apiError('We could not check your account. Please try again.', 503) }
  if (!active) {
    return { refusal: NextResponse.json({ error: 'This account is not active', code: ACCOUNT_CLOSED }, { status: 403 }) }
  }
  return { userId }
}
