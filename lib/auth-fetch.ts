import { supabase } from '@/lib/supabase'

/**
 * Browser-side fetch that attaches the signed-in user's access token as
 * `Authorization: Bearer <token>`. API routes identify the caller from this
 * header (see `requireUser` in lib/api-auth.ts), so use it for every call to
 * an authenticated `/api/*` route.
 *
 * When nobody is signed in the request goes out without the header and the
 * route answers 401.
 *
 * When the session could not be READ (the sign-in service did not answer while
 * the token was being renewed), nothing is sent and this throws, like a
 * dropped connection. Sending the request without the header would get a 401
 * back, and the page would take the person for signed out when they are not.
 * The error it throws then carries `notSent: true` (see `wasNotSent`): a
 * caller that must know whether the server may have acted can tell this apart
 * from a request that went out and got no answer.
 */
/** True for an error from `authFetch` that was thrown before anything was sent: the server did nothing. */
export const wasNotSent = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { notSent?: unknown }).notSent === true

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const {
    data: { session },
    error,
  } = await supabase.auth.getSession()
  if (error) throw Object.assign(error, { notSent: true })

  const headers = new Headers(init.headers)
  if (session?.access_token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${session.access_token}`)
  }

  return fetch(input, { ...init, headers })
}
