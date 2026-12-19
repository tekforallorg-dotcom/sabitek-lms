import { NextRequest } from 'next/server'
import type { User } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { ApiErrors } from '@/lib/api-response'

function extractBearer(header: string | null): string | null {
  if (!header) return null
  const m = header.match(/^Bearer\s+(.+)$/i)
  return m ? m[1] : null
}

/**
 * Shared guard for institution management APIs: caller must be an ACTIVE
 * member of the given institution holding one of `allowedRoles`.
 * Defaults to institution_admin or program_manager so existing callers
 * behave identically.
 */
export async function requireInstitutionAdmin(
  request: NextRequest,
  institutionId: string,
  allowedRoles: string[] = ['institution_admin', 'program_manager']
): Promise<{ error: ReturnType<typeof ApiErrors.unauthorized> } | { userId: string }> {
  const token = extractBearer(request.headers.get('authorization'))
  if (!token) return { error: ApiErrors.unauthorized() }

  const {
    data: { user },
  } = await supabaseAdmin.auth.getUser(token)
  if (!user) return { error: ApiErrors.unauthorized() }

  const { data: membership } = await supabaseAdmin
    .from('institution_members')
    .select('role, status')
    .eq('institution_id', institutionId)
    .eq('user_id', user.id)
    .eq('status', 'active')
    .maybeSingle()

  if (!membership || !allowedRoles.includes(membership.role)) {
    return { error: ApiErrors.forbidden('Only institution admins can do this') }
  }

  return { userId: user.id }
}

/**
 * Resolve the signed-in caller from the `Authorization: Bearer <token>` header.
 * Returns null when the header is missing or the token is invalid.
 *
 * Routes must take the user id from here, never from the request body or
 * query string: those are caller-controlled.
 */
export async function getRequestUser(request: Request): Promise<User | null> {
  const token = extractBearer(request.headers.get('authorization'))
  if (!token) return null
  const {
    data: { user },
  } = await supabaseAdmin.auth.getUser(token)
  return user ?? null
}

/**
 * Guard for routes that need a signed-in caller.
 *
 *   const auth = await requireUser(request)
 *   if ('error' in auth) return auth.error
 *   const userId = auth.user.id
 *
 * "Not signed in" (no token, or one the sign-in service refuses) is a 401.
 * "Could not tell" (the sign-in service did not answer, or answered with a
 * fault of its own) is a server error. The two must not be mixed up: a page
 * that is told 401 treats the person as signed out, and may throw away work
 * that was theirs.
 */
export async function requireUser(
  request: Request
): Promise<{ error: ReturnType<typeof ApiErrors.unauthorized> } | { user: User }> {
  const token = extractBearer(request.headers.get('authorization'))
  if (!token) return { error: ApiErrors.unauthorized('Sign in required') }
  let result: Awaited<ReturnType<typeof supabaseAdmin.auth.getUser>>
  try {
    result = await supabaseAdmin.auth.getUser(token)
  } catch (error) {
    console.error('Sign-in check failed:', error)
    return { error: ApiErrors.internal('We could not check your sign-in just now. Please try again.') }
  }
  if (result.data?.user) return { user: result.data.user }
  const status = result.error?.status
  // The sign-in service said no: a missing, expired, malformed or revoked session.
  if (!result.error || status === 400 || status === 401 || status === 403 || status === 404) {
    return { error: ApiErrors.unauthorized('Sign in required') }
  }
  console.error('Sign-in check gave no answer:', result.error?.message)
  return { error: ApiErrors.internal('We could not check your sign-in just now. Please try again.') }
}
