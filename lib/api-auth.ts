import { NextRequest, NextResponse } from 'next/server'
import type { User } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { ApiErrors } from '@/lib/api-response'
import { ACCOUNT_CLOSED } from '@/lib/api-refusals'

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

  const { data: membership, error } = await supabaseAdmin
    .from('institution_members')
    .select('role, status')
    .eq('institution_id', institutionId)
    .eq('user_id', user.id)
    .eq('status', 'active')
    .maybeSingle()

  // Not being able to look is not a "no".
  if (error) return { error: ApiErrors.internal('Could not check your role. Please try again.') }
  if (!membership || !allowedRoles.includes(membership.role)) {
    return { error: ApiErrors.forbidden('Only institution admins can do this') }
  }

  return { userId: user.id }
}

/** Who is asking, as their account says it now. */
export interface ActiveUser {
  userId: string
  isSuperAdmin: boolean
  /** users.role, not what they do at an organisation. */
  role: string | null
  createdAt: string | null
}

/**
 * Guard for routes that answer with other people's records: the caller must be
 * signed in to an ACTIVE account. A session outlives a suspension, a
 * deactivation or a deletion, so the account is looked up on every request,
 * before anything is read for it. Says as well whether the caller is a super
 * admin, which is only ever true for an active one.
 *
 * A lookup that fails is a 500, not a 403: browsers drop what they hold about
 * learners on a 403, and a database hiccup should not look like a dismissal.
 *
 *   const auth = await requireActiveUser(request)
 *   if ('error' in auth) return auth.error
 */
export async function requireActiveUser(
  request: Request
): Promise<{ error: ReturnType<typeof ApiErrors.unauthorized> } | ActiveUser> {
  const user = await getRequestUser(request)
  if (!user) return { error: ApiErrors.unauthorized('Sign in required') }

  const { data: account, error } = await supabaseAdmin
    .from('users')
    .select('is_super_admin, status, role, created_at')
    .eq('id', user.id)
    .maybeSingle()

  if (error) {
    console.error('account lookup failed:', error.message)
    return { error: ApiErrors.internal('Could not check your account') }
  }
  if (account?.status !== 'active') {
    // The code tells the browser this is about the person, not about one course.
    return { error: NextResponse.json({ error: 'This account is not active', code: ACCOUNT_CLOSED }, { status: 403 }) }
  }
  return { userId: user.id, isSuperAdmin: account.is_super_admin === true, role: account.role, createdAt: account.created_at }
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

/**
 * Guard for platform admin routes: the caller must be a super admin whose
 * account is active. A session outlives a suspension or a deletion, so the
 * account status is checked on every request, as the admin pages do.
 *
 *   const auth = await requireSuperAdmin(request)
 *   if ('error' in auth) return auth.error
 */
export async function requireSuperAdmin(
  request: Request
): Promise<{ error: ReturnType<typeof ApiErrors.unauthorized> } | { userId: string }> {
  const user = await getRequestUser(request)
  if (!user) return { error: ApiErrors.unauthorized() }

  const { data: profile, error } = await supabaseAdmin
    .from('users')
    .select('is_super_admin, status')
    .eq('id', user.id)
    .maybeSingle()

  if (error || !profile?.is_super_admin || profile.status !== 'active') {
    return { error: ApiErrors.forbidden() }
  }
  return { userId: user.id }
}
