import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import {
  allowWhenFactsUnavailable,
  decideAreaAccess,
  getProtectedArea,
  homeOf,
} from '@/lib/route-access'
import { loadAreaFacts } from '@/lib/route-access.server'
import { signInPath } from '@/lib/post-auth-redirect'
import { decideRequest } from '@/lib/request-identity'
import { callers } from '@/lib/request-identity.server'
import { isAccountClosed } from '@/lib/account-gate.server'
import { ACCOUNT_CLOSED } from '@/lib/api-refusals'

/** Page prefixes that require a signed-in user. */
const PROTECTED_PREFIXES = [
  '/dashboard',
  '/instructor',
  '/institution',
  '/admin',
  '/courses',
  '/certificates',
  '/account',
  '/profile',
]

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  // ── API routes: rate limiting only (they auth via Bearer tokens) ──
  // A signed-in person is counted on their own; everyone else by address.
  // See lib/request-identity.ts for why (a school shares one address).
  const verdict = await decideRequest(pathname, request.method, request.headers, callers.resolve)

  if (verdict) {
    if (!verdict.allowed) {
      const retryAfter = Math.max(1, Math.ceil((verdict.resetAt - Date.now()) / 1000))
      return NextResponse.json(
        {
          error: 'Too many requests',
          retryAfter,
        },
        {
          status: 429,
          headers: {
            'X-RateLimit-Limit': verdict.limit.toString(),
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': verdict.resetAt.toString(),
            'Retry-After': retryAfter.toString(),
          },
        }
      )
    }

    // resolve-route answers a closed account too: it only says where to go, and
    // the pages there send them to the sign-in page (below).
    if (verdict.person && pathname !== '/api/auth/resolve-route' && (await isAccountClosed(verdict.person))) {
      return NextResponse.json({ error: 'This account is not active', code: ACCOUNT_CLOSED }, { status: 403 })
    }

    const response = NextResponse.next()
    response.headers.set('X-RateLimit-Limit', verdict.limit.toString())
    response.headers.set('X-RateLimit-Remaining', verdict.remaining.toString())
    response.headers.set('X-RateLimit-Reset', verdict.resetAt.toString())
    response.headers.set('x-middleware-cache', 'no-cache')

    return response
  }

  // ── Page routes: server-side auth guard (cookie-based sessions) ──
  // Sessions moved from localStorage to cookies (@supabase/ssr), so the
  // server can finally verify who is asking. Role-level checks remain in
  // the route-group layouts + RLS; middleware enforces auth presence and
  // keeps the session token fresh.
  const needsAuth = PROTECTED_PREFIXES.some((p) => pathname.startsWith(p))

  let response = NextResponse.next({ request })

  if (needsAuth) {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll()
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value }) =>
              request.cookies.set(name, value)
            )
            response = NextResponse.next({ request })
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, options)
            )
          },
        },
      }
    )

    // getUser() validates against the auth server (do not trust getSession here).
    const { data: { user } } = await supabase.auth.getUser()

    if (!user) {
      // Sign-in sends the person back to the page they asked for.
      return NextResponse.redirect(new URL(signInPath(pathname + request.nextUrl.search), request.url))
    }

    if (await isAccountClosed(user.id)) {
      return NextResponse.redirect(new URL('/auth/login?closed=1', request.url))
    }

    // ── Role-restricted areas: decided here, on the server ──
    // /admin, /instructor and /institution used to be gated only by client
    // components, so the page was served to anyone signed in and then
    // bounced in the browser. The rules live in lib/route-access.ts.
    const area = getProtectedArea(pathname)
    if (area) {
      const facts = await loadAreaFacts(user.id)
      const allowed = facts
        ? decideAreaAccess(area, pathname, facts)
        : allowWhenFactsUnavailable(area)

      if (!allowed) {
        const deniedUrl = request.nextUrl.clone()
        deniedUrl.pathname = facts ? homeOf(facts) : '/dashboard'
        deniedUrl.search = ''
        const redirect = NextResponse.redirect(deniedUrl)
        // Keep any session cookies refreshed during this request.
        response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie))
        return redirect
      }
    }
  }

  response.headers.set('x-middleware-cache', 'no-cache')
  return response
}

// Apply to all routes that need protection
export const config = {
  matcher: [
    '/dashboard/:path*',
    '/instructor/:path*',
    '/institution/:path*',
    '/admin/:path*',
    '/courses/:path*',
    '/certificates/:path*',
    '/account/:path*',
    '/profile/:path*',
    '/api/:path*',
  ],
}
