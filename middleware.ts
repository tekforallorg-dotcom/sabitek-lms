import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import {
  AREA_DENIED_REDIRECT,
  allowWhenFactsUnavailable,
  decideAreaAccess,
  getProtectedArea,
} from '@/lib/route-access'
import { loadAreaFacts } from '@/lib/route-access.server'
import { rateLimit } from '@/lib/rate-limit'
import { addressOf, pathGroup, rateLimitFor, type Caller } from '@/lib/request-identity'
import { callers } from '@/lib/request-identity.server'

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
  let caller: Caller = { kind: 'address', key: `ip:${addressOf(request.headers)}` }
  let allowance = rateLimitFor(pathname, request.method, caller.kind)

  if (allowance) {
    try {
      caller = await callers.resolve(request.headers)
      allowance = rateLimitFor(pathname, request.method, caller.kind) ?? allowance
    } catch (error) {
      // Never let the limiter's own trouble block a request: fall back to the address.
      console.error('Caller lookup failed:', error)
    }
    const rateLimitConfig = allowance.config
    const key = `${caller.key}:${pathGroup(pathname)}:${allowance.bucket}`

    const result = rateLimit(key, rateLimitConfig)

    if (!result.success) {
      return NextResponse.json(
        {
          error: 'Too many requests',
          retryAfter: Math.ceil((result.resetAt - Date.now()) / 1000),
        },
        {
          status: 429,
          headers: {
            'X-RateLimit-Limit': result.limit.toString(),
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': result.resetAt.toString(),
            'Retry-After': Math.ceil((result.resetAt - Date.now()) / 1000).toString(),
          },
        }
      )
    }

    const response = NextResponse.next()
    response.headers.set('X-RateLimit-Limit', result.limit.toString())
    response.headers.set('X-RateLimit-Remaining', result.remaining.toString())
    response.headers.set('X-RateLimit-Reset', result.resetAt.toString())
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
      const loginUrl = request.nextUrl.clone()
      loginUrl.pathname = '/auth/login'
      loginUrl.search = ''
      return NextResponse.redirect(loginUrl)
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
        deniedUrl.pathname = AREA_DENIED_REDIRECT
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
