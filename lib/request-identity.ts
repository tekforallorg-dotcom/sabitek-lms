/**
 * Who a request is counted against by the request limiter, and how much that
 * caller may do.
 *
 * The limiter used to count every request against the internet address it came
 * from. A school usually reaches the internet through one address, so a class
 * opening their dashboards together looked like one very busy visitor and was
 * refused. Now:
 *
 *  - A signed-in person is counted on their own, by user id. The id comes from
 *    their session token, which is checked with the sign-in service once and
 *    then remembered until it expires. A token that was never checked is never
 *    trusted, so nobody gets a fresh allowance by inventing tokens.
 *  - Everyone else is counted by address, with a large allowance for reads
 *    (a class loading the sign-in page) and the old tight one for writes.
 */
import {
  rateLimit,
  RATE_LIMIT_AI,
  RATE_LIMIT_AUTH,
  RATE_LIMIT_PERSON_READ,
  RATE_LIMIT_SHARED_READ,
  RATE_LIMIT_STANDARD,
  RATE_LIMIT_STRICT,
  type RateLimitConfig,
} from '@/lib/rate-limit'

export type Caller = { kind: 'person' | 'address'; key: string }

/** New session tokens one address may have checked per minute (a whole school arriving at once). */
export const VERIFY_BUDGET: RateLimitConfig = { limit: 1200, windowSeconds: 60 }

const MAX_TOKEN_LENGTH = 8192
const MAX_REMEMBERED = 10_000
const REJECTED_FOR_MS = 60_000
const VERIFIED_FOR_MS_MAX = 60 * 60_000
const VERIFY_TIMEOUT_MS = 3000

/** The address a request came from. Vercel sets this header itself; a caller cannot choose it. */
export function addressOf(headers: Headers): string {
  return headers.get('x-forwarded-for')?.split(',')[0]?.trim() || headers.get('x-real-ip') || 'anonymous'
}

export function bearerOf(headers: Headers): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(headers.get('authorization') ?? '')
  if (!match || match[1].length > MAX_TOKEN_LENGTH) return null
  return match[1]
}

/**
 * When a session token says it expires, in milliseconds. Null when the text is
 * not shaped like a session token. This is read WITHOUT checking the signature,
 * so it decides only whether a check is worth making and how long a checked
 * answer is remembered. It never decides who the caller is.
 */
export function tokenExpiry(token: string): number | null {
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null
  try {
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const claims: unknown = JSON.parse(atob(payload + '='.repeat((4 - (payload.length % 4)) % 4)))
    const exp = (claims as { exp?: unknown } | null)?.exp
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null
  } catch {
    return null
  }
}

async function fingerprint(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/**
 * What the sign-in service said about a token:
 * a user id (valid), null (not a valid session), or a throw (it could not say).
 * "Could not say" must not be remembered as "not valid".
 */
export function userIdFromAuthResult(
  user: { id: string } | null | undefined,
  error: { status?: number } | null | undefined
): string | null {
  if (user?.id) return user.id
  const status = error?.status
  if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429) return null
  throw new Error('Session check unavailable')
}

export interface CallerResolverDeps {
  /** Resolves to the user id, or null when the token is not a valid session. Throws when it cannot tell. */
  verifyToken: (token: string) => Promise<string | null>
  now?: () => number
}

export function createCallerResolver(deps: CallerResolverDeps) {
  const now = deps.now ?? Date.now
  const remembered = new Map<string, { userId: string | null; until: number }>()
  const inFlight = new Map<string, Promise<string | null | undefined>>()

  function remember(id: string, userId: string | null, expiresAt: number) {
    if (remembered.size >= MAX_REMEMBERED) {
      const time = now()
      for (const [key, entry] of remembered) if (entry.until <= time) remembered.delete(key)
      // Still full: let go of the oldest answers. They are checked again if they come back.
      for (const key of remembered.keys()) {
        if (remembered.size < MAX_REMEMBERED) break
        remembered.delete(key)
      }
    }
    const until = userId ? Math.min(expiresAt, now() + VERIFIED_FOR_MS_MAX) : now() + REJECTED_FOR_MS
    remembered.set(id, { userId, until })
  }

  async function check(id: string, token: string, expiresAt: number): Promise<string | null | undefined> {
    let userId: string | null
    try {
      userId = await withTimeout(deps.verifyToken(token), VERIFY_TIMEOUT_MS)
    } catch {
      return undefined
    }
    remember(id, userId, expiresAt)
    return userId
  }

  async function resolve(headers: Headers): Promise<Caller> {
    const address = addressOf(headers)
    const byAddress: Caller = { kind: 'address', key: `ip:${address}` }

    const token = bearerOf(headers)
    if (!token) return byAddress
    const expiresAt = tokenExpiry(token)
    if (expiresAt === null || expiresAt <= now()) return byAddress

    const id = await fingerprint(token)
    const known = remembered.get(id)
    if (known && known.until > now()) {
      return known.userId ? { kind: 'person', key: `user:${known.userId}` } : byAddress
    }

    let pending = inFlight.get(id)
    if (!pending) {
      // Checking costs a call to the sign-in service, so an address gets a budget of them.
      if (!rateLimit(`verify:${address}`, VERIFY_BUDGET).success) return byAddress
      pending = check(id, token, expiresAt).finally(() => inFlight.delete(id))
      inFlight.set(id, pending)
    }
    const userId = await pending
    return userId ? { kind: 'person', key: `user:${userId}` } : byAddress
  }

  return { resolve, remembered: () => remembered.size }
}

const AI_PREFIXES = ['/api/sabibot', '/api/sabiquiz/generate', '/api/sabiadvisor/recommend', '/api/advisor', '/api/ai']

/** Signed-out calls that only ask a question, though they are sent as POST. */
const READ_ONLY_POSTS = ['/api/auth/signup-check']

function under(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

/**
 * The allowance for one request, and which counter it draws from. Reads and
 * writes are counted apart so that looking around never uses up the allowance
 * for doing things.
 *
 * Money, AI and password-reset calls keep their tight limits for everyone. The
 * only thing that changes for them is who is counted: the person when signed in.
 */
export function rateLimitFor(
  pathname: string,
  method: string,
  kind: Caller['kind']
): { config: RateLimitConfig; bucket: string } | null {
  if (!pathname.startsWith('/api/')) return null

  if (under(pathname, '/api/billing') || under(pathname, '/api/wallet')) {
    return { config: RATE_LIMIT_STRICT, bucket: 'money' }
  }
  if (under(pathname, '/api/auth/verify-reset')) return { config: RATE_LIMIT_AUTH, bucket: 'reset' }
  if (AI_PREFIXES.some((prefix) => under(pathname, prefix))) return { config: RATE_LIMIT_AI, bucket: 'ai' }

  const verb = method.toUpperCase()
  const isRead =
    verb === 'GET' || verb === 'HEAD' || verb === 'OPTIONS' || READ_ONLY_POSTS.some((path) => under(pathname, path))

  if (!isRead) return { config: RATE_LIMIT_STANDARD, bucket: 'write' }
  return { config: kind === 'person' ? RATE_LIMIT_PERSON_READ : RATE_LIMIT_SHARED_READ, bucket: 'read' }
}

/** The part of the path a counter covers: `/api/learner/dashboard-data`, `/api/institutions/<id>`, and so on. */
export function pathGroup(pathname: string): string {
  return pathname.split('/').slice(0, 4).join('/')
}
