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
 *    (a school loading the sign-in page) and the old tight one for writes.
 *  - Calls whose permission does not come from the signed-in person at all
 *    (password reset, payment callbacks, public forms, invite lookups) are
 *    always counted by address, signed in or not. Otherwise signing in would
 *    hand out a second allowance for them.
 *
 * The rule that keeps this honest: a request the handler will accept as person
 * P is counted against P, or refused. It is never counted against the address
 * instead, because that would give P two allowances.
 */
import {
  isRateLimited,
  rateLimit,
  RATE_LIMIT_AI,
  RATE_LIMIT_AUTH,
  RATE_LIMIT_PERSON_READ,
  RATE_LIMIT_SHARED_READ,
  RATE_LIMIT_STANDARD,
  RATE_LIMIT_STRICT,
  type RateLimitConfig,
} from '@/lib/rate-limit'

export type Caller =
  /** A session the sign-in service confirmed. */
  | { kind: 'person'; key: string }
  /** Nobody signed in, or a token the sign-in service refused. */
  | { kind: 'address'; key: string }
  /** A token that looks real but could not be checked right now. */
  | { kind: 'unverified'; key: string }

/**
 * New session tokens one address may have checked per minute. Sized for a
 * whole school arriving in the same minute, three times over.
 */
export const VERIFY_BUDGET: RateLimitConfig = { limit: 3000, windowSeconds: 60 }

const MAX_HEADER_LENGTH = 8192
const MAX_REMEMBERED = 10_000
const EVICT_AT_ONCE = 500
const REJECTED_FOR_MS = 60_000
const VERIFIED_FOR_MS_MAX = 60 * 60_000
/** How long one request waits for the check before it is treated as unverified. */
export const VERIFY_WAIT_MS = 2000
/**
 * Our clock and the sign-in service's may differ by a little. A token is only
 * treated as expired without asking once it is this far past its expiry.
 */
const CLOCK_LEEWAY_MS = 60_000

/** The address a request came from. Vercel sets this header itself; a caller cannot choose it. */
export function addressOf(headers: Headers): string {
  return headers.get('x-forwarded-for')?.split(',')[0]?.trim() || headers.get('x-real-ip') || 'anonymous'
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

/**
 * The session token in an Authorization header, read more generously than any
 * API handler reads it. Handlers differ: some need the `Bearer ` prefix, some
 * accept the bare token. If this were stricter than a handler, that handler
 * would let a caller in as a person while the limiter counted them by address.
 *
 * So: any single piece of the header that is shaped like a session token is
 * the token. More than one such piece is ambiguous (no handler accepts it) and
 * is reported so the caller is not counted by address.
 */
export function sessionTokenOf(headers: Headers): { token: string | null; ambiguous: boolean } {
  const header = headers.get('authorization') ?? ''
  if (!header || header.length > MAX_HEADER_LENGTH) return { token: null, ambiguous: header.length > MAX_HEADER_LENGTH }
  const shaped = header.split(/\s+/).filter((piece) => tokenExpiry(piece) !== null)
  if (shaped.length === 1) return { token: shaped[0], ambiguous: false }
  return { token: null, ambiguous: shaped.length > 1 }
}

async function fingerprint(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * What the sign-in service said about a token:
 * a user id (valid), null (definitely not a valid session), or a throw (it
 * could not say). "Could not say" must never be remembered as "not valid".
 */
export function userIdFromAuthResult(
  user: { id: string } | null | undefined,
  error: { status?: number } | null | undefined
): string | null {
  if (user?.id) return user.id
  const status = error?.status
  if (status === 400 || status === 401 || status === 403 || status === 404) return null
  throw new Error('Session check unavailable')
}

export interface CallerResolverDeps {
  /** Resolves to the user id, or null when the token is not a valid session. Throws when it cannot tell. */
  verifyToken: (token: string) => Promise<string | null>
  now?: () => number
  /** Resolves after `ms`. Replaced in tests. */
  wait?: (ms: number) => { done: Promise<void>; cancel: () => void }
}

function defaultWait(ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const done = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  return { done, cancel: () => clearTimeout(timer) }
}

export function createCallerResolver(deps: CallerResolverDeps) {
  const now = deps.now ?? Date.now
  const wait = deps.wait ?? defaultWait
  const remembered = new Map<string, { userId: string | null; until: number }>()
  /** Checks still running, one per token, shared by every request that carries that token. */
  const inFlight = new Map<string, Promise<string | null | undefined>>()

  function remember(id: string, userId: string | null, expiresAt: number) {
    if (remembered.size >= MAX_REMEMBERED) {
      // Let go of the oldest answers in one go, so a full store does not cost a scan per request.
      let dropped = 0
      for (const key of remembered.keys()) {
        if (dropped++ >= EVICT_AT_ONCE) break
        remembered.delete(key)
      }
    }
    // A confirmed session is trusted until the token's own expiry and no longer. After
    // that it is asked about again, and the sign-in service says it has expired.
    const until = userId ? Math.min(expiresAt, now() + VERIFIED_FOR_MS_MAX) : now() + REJECTED_FOR_MS
    remembered.set(id, { userId, until })
  }

  function startCheck(id: string, token: string, expiresAt: number): Promise<string | null | undefined> {
    const check = deps
      .verifyToken(token)
      .then(
        (userId) => {
          remember(id, userId, expiresAt)
          return userId
        },
        () => undefined
      )
      .finally(() => inFlight.delete(id))
    inFlight.set(id, check)
    return check
  }

  async function resolve(headers: Headers): Promise<Caller> {
    const address = addressOf(headers)
    const byAddress: Caller = { kind: 'address', key: `ip:${address}` }
    const unverified: Caller = { kind: 'unverified', key: `ip:${address}` }

    const { token, ambiguous } = sessionTokenOf(headers)
    if (ambiguous) return unverified
    if (!token) return byAddress
    const expiresAt = tokenExpiry(token)
    // A token well past its expiry is refused by every handler, so its sender is signed out.
    if (expiresAt === null || expiresAt + CLOCK_LEEWAY_MS <= now()) return byAddress

    const id = await fingerprint(token)
    const known = remembered.get(id)
    if (known && known.until > now()) {
      return known.userId ? { kind: 'person', key: `user:${known.userId}` } : byAddress
    }

    let pending = inFlight.get(id)
    if (!pending) {
      // Checking costs a call to the sign-in service, so an address gets a budget of them.
      if (!rateLimit(`verify:${address}`, VERIFY_BUDGET).success) return unverified
      pending = startCheck(id, token, expiresAt)
    }

    // Wait a bounded time. The check itself keeps running and is shared by later requests.
    const timer = wait(VERIFY_WAIT_MS)
    const userId = await Promise.race([pending, timer.done.then(() => undefined)])
    timer.cancel()

    if (userId === undefined) return unverified
    if (userId === null) return byAddress
    return { kind: 'person', key: `user:${userId}` }
  }

  return { resolve, remembered: () => remembered.size, checking: () => inFlight.size }
}

const AI_PREFIXES = ['/api/sabibot', '/api/sabiquiz/generate', '/api/sabiadvisor/recommend', '/api/advisor', '/api/ai']

function under(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

/**
 * Calls whose permission does not depend on who is signed in: the secret is in
 * the request itself (a reset token, a payment reference, a cron secret, an
 * invite token) or there is none (public forms and public lookups). They are
 * counted by address whether or not a session is attached.
 *
 * `tests/request-limit.test.ts` checks that every API route without a
 * signed-in check is listed here.
 */
const ADDRESS_ONLY_PREFIXES = [
  '/api/auth/verify-reset',
  '/api/auth/signup-check',
  '/api/billing/verify',
  '/api/billing/webhook',
  '/api/cron',
  '/api/waitlist',
  '/api/contact',
  '/api/platform/flags',
  '/api/verify',
  '/api/advisor/pricing',
  '/api/cohorts/by-slug',
  '/api/community/mentor',
  '/api/community/skills',
]

export function isAddressOnly(pathname: string, method: string): boolean {
  if (ADDRESS_ONLY_PREFIXES.some((prefix) => under(pathname, prefix))) return true
  // Invite lookups and invite sign-up: the invite token is the permission.
  if (under(pathname, '/api/join') && /\/(preview|register)$/.test(pathname)) return true
  // Applying as an organisation is a public form. Reviewing applications is not.
  if (pathname === '/api/institution-applications' && method.toUpperCase() === 'POST') return true
  return false
}

/** Signed-out calls that only ask a question, though they are sent as POST. */
const READ_ONLY_POSTS = ['/api/auth/signup-check']

export interface Allowance {
  config: RateLimitConfig
  /** Which counter this draws from. Reads and writes are counted apart. */
  bucket: string
  /** True when this call must be counted against a person or refused, never against the address instead. */
  needsIdentity: boolean
}

/**
 * The allowance for one request. Money, AI and password-reset calls keep their
 * tight limits for everyone; the only thing that changes for them is who is
 * counted.
 */
export function rateLimitFor(pathname: string, method: string, kind: Caller['kind']): Allowance | null {
  if (!pathname.startsWith('/api/')) return null

  const addressOnly = isAddressOnly(pathname, method)
  const needsIdentity = !addressOnly

  if (under(pathname, '/api/billing') || under(pathname, '/api/wallet')) {
    return { config: RATE_LIMIT_STRICT, bucket: 'money', needsIdentity }
  }
  if (under(pathname, '/api/auth/verify-reset')) return { config: RATE_LIMIT_AUTH, bucket: 'reset', needsIdentity }
  if (under(pathname, '/api/cron')) return { config: RATE_LIMIT_STANDARD, bucket: 'cron', needsIdentity }
  if (AI_PREFIXES.some((prefix) => under(pathname, prefix))) {
    return { config: RATE_LIMIT_AI, bucket: 'ai', needsIdentity }
  }

  const verb = method.toUpperCase()
  const isRead =
    verb === 'GET' || verb === 'HEAD' || verb === 'OPTIONS' || READ_ONLY_POSTS.some((path) => under(pathname, path))

  if (!isRead) return { config: RATE_LIMIT_STANDARD, bucket: 'write', needsIdentity }
  // Reads never need refusing: what can be read is decided by the handler, and
  // a read counted by address draws from an allowance the whole address shares.
  return {
    config: kind === 'person' ? RATE_LIMIT_PERSON_READ : RATE_LIMIT_SHARED_READ,
    bucket: 'read',
    needsIdentity: false,
  }
}

/** The part of the path a counter covers: `/api/learner/dashboard-data`, `/api/institutions/<id>`, and so on. */
export function pathGroup(pathname: string): string {
  return pathname.split('/').slice(0, 4).join('/')
}

export type Verdict =
  | { allowed: true; limit: number; remaining: number; resetAt: number }
  | { allowed: false; limit: number; resetAt: number }

/**
 * Decide one API request. `resolveCaller` is only called when the answer
 * depends on who is asking.
 */
export async function decideRequest(
  pathname: string,
  method: string,
  headers: Headers,
  resolveCaller: (headers: Headers) => Promise<Caller>,
  now: () => number = Date.now
): Promise<Verdict | null> {
  const byAddress: Caller = { kind: 'address', key: `ip:${addressOf(headers)}` }
  if (!rateLimitFor(pathname, method, 'address')) return null

  let caller: Caller = byAddress
  if (!isAddressOnly(pathname, method)) {
    try {
      caller = await resolveCaller(headers)
    } catch (error) {
      console.error('Caller lookup failed:', error)
      // Something attached a token we could not even look at: treat it as unverified if one is there.
      caller = sessionTokenOf(headers).token ? { kind: 'unverified', key: byAddress.key } : byAddress
    }
  }

  const allowance = rateLimitFor(pathname, method, caller.kind)!

  // A token that looks real but could not be checked. The handler may well
  // accept it, so counting this request by address would give that person a
  // second allowance. Ask them to try again in a moment instead.
  if (caller.kind === 'unverified' && allowance.needsIdentity) {
    return { allowed: false, limit: allowance.config.limit, resetAt: now() + 5000 }
  }

  const result = rateLimit(`${caller.key}:${pathGroup(pathname)}:${allowance.bucket}`, allowance.config)
  return result.success
    ? { allowed: true, limit: result.limit, remaining: result.remaining, resetAt: result.resetAt }
    : { allowed: false, limit: result.limit, resetAt: result.resetAt }
}

// ── Wrong guesses ──

/** Wrong class codes or unknown invites one address may send per minute, across every route that checks them. */
const WRONG_GUESSES = RATE_LIMIT_STANDARD

/**
 * Guessing is limited by counting failures, per address, on one counter for
 * every route that checks the same kind of secret. A right answer costs
 * nothing, so a whole class typing the correct class code is never slowed
 * down, while a group of accounts behind one address cannot share out the
 * guessing.
 *
 * Like every counter here it lives in the memory of one server process. Routes
 * that the host runs in separate processes each keep their own count, so the
 * worst case is thirty wrong tries per route per minute, which is what each
 * route allowed before. One count for the whole site needs a shared store.
 */
export function tooManyWrongGuesses(kind: 'class_code' | 'invite', headers: Headers): boolean {
  return isRateLimited(`miss:${kind}:${addressOf(headers)}`, WRONG_GUESSES)
}

export function recordWrongGuess(kind: 'class_code' | 'invite', headers: Headers): void {
  rateLimit(`miss:${kind}:${addressOf(headers)}`, WRONG_GUESSES)
}
