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
 * The rule that keeps this honest: a write, an AI call or a money call that the
 * handler will accept as person P is counted against P, or refused. It is never
 * counted against the address instead, because that would give P two allowances.
 *
 * Reads are the one exception, on purpose. When a token cannot be checked, a
 * read goes on under the address's shared allowance and the handler still
 * decides what may be read. A few GET handlers also record something small
 * (a read receipt, an XP sync); those go on too. Refusing them would take a
 * pupil's dashboard away whenever the sign-in service is slow.
 *
 * Opening a lesson and handing in a quiz keep the rule another way: their
 * handlers count the pupil themselves (lib/classwork.server.ts), so a slow
 * check here lets them through and the pupil still has one allowance.
 */
import {
  rateLimit,
  windowOf,
  RATE_LIMIT_AI,
  RATE_LIMIT_AUTH,
  RATE_LIMIT_PERSON_READ,
  RATE_LIMIT_SHARED_READ,
  RATE_LIMIT_STANDARD,
  RATE_LIMIT_STRICT,
  RATE_LIMIT_UNCHECKED_CLASS,
  type RateLimitConfig,
} from '@/lib/rate-limit'

export type Caller =
  /** A session the sign-in service confirmed. */
  | { kind: 'person'; key: string }
  /**
   * Nobody signed in, or credentials that are definitely not a session
   * (`presented`): a token the sign-in service refused, one long past its
   * expiry, or text that is not a token at all.
   */
  | { kind: 'address'; key: string; presented?: boolean }
  /**
   * A token that looks real but was not checked; `retryAt` is when it is worth
   * trying again. `held` marks the two cases where even reads are held to the
   * tight allowance: a header the limiter declined to read (two token-shaped
   * values, or far too long), and an address that has used up its allowance of
   * refused tokens for the minute. `slow` marks a token nobody has spoken
   * against: the sign-in service was not asked, or has not answered.
   */
  | { kind: 'unverified'; key: string; retryAt?: number; held?: boolean; slow?: boolean }

/**
 * Tokens the sign-in service may REFUSE for one address per minute, for each
 * kind of call (reads, writes, AI, money). Real pupils arriving never use it:
 * a confirmed session is not counted. Once an address has had this many
 * refused, no more of its unknown tokens are checked until the minute is up,
 * so invented tokens cannot be used to make this server pour calls into the
 * sign-in service. Sessions already confirmed are not affected.
 */
export const VERIFY_BUDGET: RateLimitConfig = { limit: 100, windowSeconds: 60 }
/** Checks one address may have running at the same moment, for each kind of call: a whole school arriving together, three times over. */
export const MAX_CHECKS_PER_ADDRESS = 3000
/** Checks that may be running at once on one server, for all addresses together. */
export const MAX_CHECKS_RUNNING = 5000
/** A check that has not answered by now is given up on (and its request cancelled), so it stops holding a place. */
export const VERIFY_GIVE_UP_MS = 10_000
/**
 * Checks that may go UNANSWERED for one address, per kind of call, before
 * checking is paused for the rest of a short window. When the sign-in service
 * is failing or refusing to answer, sending it every new token would only add
 * to its trouble; this backs off and tries again a few seconds later. It is
 * counted apart from refused tokens, so an outage is never mistaken for a
 * school sending bad credentials.
 */
export const VERIFY_UNANSWERED: RateLimitConfig = { limit: 50, windowSeconds: 15 }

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
 * Inside that minute the sign-in service's answer is what counts: if it still
 * confirms the session, the caller is that person (and the handler asks the
 * sign-in service again for itself).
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
 * Every way an API handler in this codebase turns the Authorization header
 * into a token. `tests/request-limit.test.ts` fails when a handler reads the
 * header some other way, so this list stays complete.
 */
export const HANDLER_READINGS: ReadonlyArray<(header: string) => string | null> = [
  // extractBearerToken in lib/validations, and `startsWith('Bearer ') ? slice(7)`
  (header) => (header.startsWith('Bearer ') ? header.slice(7) : null),
  // extractBearer in lib/api-auth
  (header) => header.match(/^Bearer\s+(.+)$/i)?.[1] ?? null,
  // `.replace('Bearer ', '')`: takes out the first "Bearer " wherever it is, so
  // text on both sides of it is joined up.
  (header) => header.replace('Bearer ', ''),
  // `.replace(/^Bearer\s+/i, '')`
  (header) => header.replace(/^Bearer\s+/i, ''),
]

/**
 * The session token in an Authorization header, read at least as generously as
 * any API handler reads it. Handlers differ: some need the `Bearer ` prefix,
 * some accept the bare token, some cut "Bearer " out of the middle. If this
 * were stricter than a handler, that handler would let a caller in as a person
 * while the limiter counted them by address.
 *
 * So the candidates are every whitespace-separated piece of the header AND
 * everything any handler's own reading produces. Exactly one candidate shaped
 * like a session token is the token. More than one is ambiguous (a header
 * built so that two readers see two different tokens) and is reported, so the
 * caller is refused instead of being counted by address.
 */
export function sessionTokenOf(headers: Headers): { token: string | null; ambiguous: boolean } {
  const header = headers.get('authorization') ?? ''
  if (!header || header.length > MAX_HEADER_LENGTH) return { token: null, ambiguous: header.length > MAX_HEADER_LENGTH }
  const candidates = new Set(header.split(/\s+/))
  for (const read of HANDLER_READINGS) {
    const seen = read(header)?.trim()
    if (seen) candidates.add(seen)
  }
  const shaped = [...candidates].filter((candidate) => tokenExpiry(candidate) !== null)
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

type Unverified = Extract<Caller, { kind: 'unverified' }>

export interface CallerResolverDeps {
  /** Resolves to the user id, or null when the token is not a valid session. Throws when it cannot tell. */
  verifyToken: (token: string) => Promise<string | null>
  now?: () => number
  /** Resolves after `ms`. Replaced in tests. */
  wait?: (ms: number) => { done: Promise<void>; cancel: () => void }
  /** The same, for giving up on a check that never answers. Replaced in tests. */
  giveUp?: (ms: number) => { done: Promise<void>; cancel: () => void }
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
  const giveUp = deps.giveUp ?? defaultWait
  /** Checks running now, per address and kind of call. */
  const running = new Map<string, number>()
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

  function startCheck(
    id: string,
    token: string,
    expiresAt: number,
    lane: string
  ): Promise<string | null | undefined> {
    running.set(lane, (running.get(lane) ?? 0) + 1)
    const deadline = giveUp(VERIFY_GIVE_UP_MS)
    const check = Promise.race([
      deps.verifyToken(token),
      deadline.done.then((): string | null => {
        throw new Error('Session check gave no answer')
      }),
    ])
      .then(
        (userId) => {
          remember(id, userId, expiresAt)
          // A token the sign-in service refused is counted against the address.
          if (userId === null) rateLimit(`verify-refused:${lane}`, VERIFY_BUDGET)
          return userId
        },
        () => {
          // No answer (an error, "too many requests", or nothing in time): counted apart, for backing off.
          rateLimit(`verify-unanswered:${lane}`, VERIFY_UNANSWERED)
          return undefined
        }
      )
      .finally(() => {
        deadline.cancel()
        inFlight.delete(id)
        const left = (running.get(lane) ?? 1) - 1
        if (left > 0) running.set(lane, left)
        else running.delete(lane)
      })
    inFlight.set(id, check)
    return check
  }

  /**
   * Why no new check may be started for this lane right now, as the caller to
   * return; null when one may. Every such caller is `held`: the request must
   * not then get the large shared allowance for reads, which would hand the
   * handlers the very calls to the sign-in service this is holding back.
   */
  function holdOn(lane: string, unverified: Unverified): Unverified | null {
    // This address has had its allowance of refused tokens for the minute.
    const spent = windowOf(`verify-refused:${lane}`)
    if (spent && spent.count >= VERIFY_BUDGET.limit) return { ...unverified, retryAt: spent.resetAt, held: true }
    // The sign-in service has not been answering for this address: back off for a few seconds.
    const silent = windowOf(`verify-unanswered:${lane}`)
    if (silent && silent.count >= VERIFY_UNANSWERED.limit) return { ...unverified, retryAt: silent.resetAt, held: true, slow: true }
    // Too many checks running already, for the whole server or for this address.
    if (inFlight.size >= MAX_CHECKS_RUNNING) return { ...unverified, held: true, slow: true }
    if ((running.get(lane) ?? 0) >= MAX_CHECKS_PER_ADDRESS) return { ...unverified, held: true, slow: true }
    return null
  }

  /** `scope` is the kind of call (read, write, ai, money): each has its own budget of checks. */
  async function resolve(headers: Headers, scope = 'any'): Promise<Caller> {
    const address = addressOf(headers)
    const byAddress: Caller = { kind: 'address', key: `ip:${address}` }
    // Signed out, but something was sent as credentials. A handler would spend a
    // call to the sign-in service finding out it is worthless, so these requests
    // do not get the large shared allowance for reads (see decideRequest).
    const refused: Caller = { kind: 'address', key: `ip:${address}`, presented: true }
    const unverified: Unverified = { kind: 'unverified', key: `ip:${address}` }

    const { token, ambiguous } = sessionTokenOf(headers)
    if (ambiguous) return { ...unverified, held: true }
    if (!token) return headers.get('authorization')?.trim() ? refused : byAddress
    const expiresAt = tokenExpiry(token)
    // A token well past its expiry is refused by every handler, so its sender is signed out.
    if (expiresAt === null || expiresAt + CLOCK_LEEWAY_MS <= now()) return refused

    const id = await fingerprint(token)
    const known = remembered.get(id)
    if (known && known.until > now()) {
      return known.userId ? { kind: 'person', key: `user:${known.userId}` } : refused
    }

    // Checking costs a call to the sign-in service. Each kind of call has its own
    // lane per address, so a flood of invented tokens at the AI endpoints, say,
    // does not stop new sessions being checked for quiz submissions.
    const lane = `${scope}:${address}`

    let pending = inFlight.get(id)
    if (!pending) {
      const hold = holdOn(lane, unverified)
      if (hold) return hold
      pending = startCheck(id, token, expiresAt, lane)
    }

    // Wait a bounded time. The check itself keeps running and is shared by later requests.
    const timer = wait(VERIFY_WAIT_MS)
    const userId = await Promise.race([pending, timer.done.then(() => undefined)])
    timer.cancel()

    // No answer. If this lane is being held (it may have been all along: this request
    // may have joined a check another kind of call started), the request is held too.
    if (userId === undefined) return { ...(holdOn(lane, unverified) ?? unverified), slow: true }
    if (userId === null) return refused
    // The token ran out (by more than the allowance for clock differences) while
    // it was being checked: the answer is already stale.
    if (expiresAt + CLOCK_LEEWAY_MS <= now()) return holdOn(lane, unverified) ?? unverified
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

/**
 * Public price lists that share a route file with a signed-in method. Only
 * their GET is public.
 */
const PUBLIC_PRICE_LISTS = ['/api/wallet/topup', '/api/sabiquiz/generate', '/api/advisor/pricing']

function isReadVerb(method: string): boolean {
  const verb = method.toUpperCase()
  return verb === 'GET' || verb === 'HEAD' || verb === 'OPTIONS'
}

export function isAddressOnly(pathname: string, method: string): boolean {
  if (ADDRESS_ONLY_PREFIXES.some((prefix) => under(pathname, prefix))) return true
  // Invite lookups and invite sign-up: the invite token is the permission.
  if (under(pathname, '/api/join') && /\/(preview|register)$/.test(pathname)) return true
  // Applying as an organisation is a public form. Reviewing applications is not.
  if (pathname === '/api/institution-applications' && method.toUpperCase() === 'POST') return true
  if (isReadVerb(method)) {
    if (PUBLIC_PRICE_LISTS.includes(pathname)) return true
    // One published review. Deleting it is the signed-in author's call.
    if (/^\/api\/community\/reviews\/[^/]+$/.test(pathname)) return true
  }
  return false
}

/**
 * Opening a lesson and handing in a quiz. Their handlers confirm the pupil and
 * count them there as well (`classworkPupil` in lib/classwork.server.ts), which
 * is what lets these two through while the check here is slow. A route may only
 * be added together with that call.
 */
const COUNTED_BY_HANDLER = ['/api/learner/lesson-data', '/api/quizzes/grade']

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

  // A price list is a plain read, though it lives under a money or AI path.
  if (isReadVerb(method) && PUBLIC_PRICE_LISTS.includes(pathname)) {
    return { config: RATE_LIMIT_SHARED_READ, bucket: 'read', needsIdentity: false }
  }

  if (under(pathname, '/api/billing') || under(pathname, '/api/wallet')) {
    return { config: RATE_LIMIT_STRICT, bucket: 'money', needsIdentity }
  }
  if (under(pathname, '/api/auth/verify-reset')) return { config: RATE_LIMIT_AUTH, bucket: 'reset', needsIdentity }
  if (under(pathname, '/api/cron')) return { config: RATE_LIMIT_STANDARD, bucket: 'cron', needsIdentity }
  if (AI_PREFIXES.some((prefix) => under(pathname, prefix))) {
    return { config: RATE_LIMIT_AI, bucket: 'ai', needsIdentity }
  }

  const isRead = isReadVerb(method) || READ_ONLY_POSTS.some((path) => under(pathname, path))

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
  /** `person`: the user id, when the sign-in service confirmed one. */
  | { allowed: true; limit: number; remaining: number; resetAt: number; person?: string }
  | { allowed: false; limit: number; resetAt: number }

/**
 * Decide one API request. `resolveCaller` is only called when the answer
 * depends on who is asking.
 */
export async function decideRequest(
  pathname: string,
  method: string,
  headers: Headers,
  resolveCaller: (headers: Headers, scope: string) => Promise<Caller>,
  now: () => number = Date.now
): Promise<Verdict | null> {
  const byAddress: Caller = { kind: 'address', key: `ip:${addressOf(headers)}` }
  const signedOut = rateLimitFor(pathname, method, 'address')
  if (!signedOut) return null

  let caller: Caller = byAddress
  if (!isAddressOnly(pathname, method)) {
    try {
      caller = await resolveCaller(headers, signedOut.bucket)
    } catch (error) {
      console.error('Caller lookup failed:', error)
      // Something attached a token we could not even look at: treat it as unverified if one is
      // there, and held, since nothing is known about whether this address is being held.
      caller = sessionTokenOf(headers).token ? { kind: 'unverified', key: byAddress.key, held: true } : byAddress
    }
  }

  const allowance = rateLimitFor(pathname, method, caller.kind)!

  // A slow check is no reason to lose a pupil's answers or send them out of a
  // lesson. The address has a bounded allowance for these, so a flood of tokens
  // nobody can check still ends here. (Lesson reads that are not being held go
  // on below, under the allowance a whole school shares.)
  if (
    caller.kind === 'unverified' && caller.slow &&
    COUNTED_BY_HANDLER.includes(pathname) && (allowance.needsIdentity || caller.held)
  ) {
    const { success, ...count } = rateLimit(`${caller.key}:${pathname}:unchecked`, RATE_LIMIT_UNCHECKED_CLASS)
    return success ? { allowed: true, ...count } : { allowed: false, limit: count.limit, resetAt: count.resetAt }
  }

  // A token that looks real but could not be checked. The handler may well
  // accept it, so counting this request by address would give that person a
  // second allowance. Ask them to try again instead: in a moment, or, when this
  // address has used up its token checks, when those are available again.
  if (caller.kind === 'unverified' && allowance.needsIdentity) {
    return { allowed: false, limit: allowance.config.limit, resetAt: caller.retryAt ?? now() + 5000 }
  }

  // Credentials that are definitely not a session, sent with a read. The large
  // shared allowance is for a school reading while signed out; these requests
  // would each make the handler ask the sign-in service about a worthless
  // token, so they keep the old tight allowance.
  // The same goes for a header the limiter declined to read, and for an address
  // that has used up its allowance of refused tokens: nothing honest does either.
  const worthless =
    allowance.bucket === 'read' &&
    ((caller.kind === 'address' && caller.presented === true) || (caller.kind === 'unverified' && caller.held === true))
  const config = worthless ? RATE_LIMIT_STANDARD : allowance.config
  const bucket = worthless ? 'refused' : allowance.bucket

  const result = rateLimit(`${caller.key}:${pathGroup(pathname)}:${bucket}`, config)
  if (result.success) {
    const person = caller.kind === 'person' ? caller.key.slice('user:'.length) : undefined
    return { allowed: true, limit: result.limit, remaining: result.remaining, resetAt: result.resetAt, ...(person && { person }) }
  }
  // A held read is worth trying again as soon as checking resumes, which may be sooner than this counter starts over.
  const retryAt = caller.kind === 'unverified' && caller.retryAt ? Math.min(result.resetAt, caller.retryAt) : result.resetAt
  return { allowed: false, limit: result.limit, resetAt: retryAt }
}

// ── Wrong class codes ──

/** Different wrong class codes one address may send per minute, across every route that checks one. */
const CLASS_CODE_TRIES = RATE_LIMIT_STANDARD
/** A class code in the database is at most 50 characters. Longer text cannot be one, and is never kept. */
export const MAX_CLASS_CODE_LENGTH = 50
/**
 * How long a route may spend looking a code up. The route cancels its lookup
 * at this point, so no lookup outlives the place it holds.
 */
export const CLASS_CODE_LOOKUP_DEADLINE_MS = 8_000
/** A try that never reported back stops holding its place after this long. Well past the lookup deadline. */
const CHECK_HELD_FOR_MS = 60_000
const SWEEP_EVERY_MS = 60_000
/** Addresses that may have guesses on record at once on one server. Past this, new ones are refused. */
const MAX_ADDRESSES_GUESSING = 20_000

/**
 * A class code as it is compared everywhere: trimmed, upper-cased. The routes
 * compare with this too, so what the gate remembers as wrong is exactly what a
 * route would find wrong.
 */
export function normalizeClassCode(code: string): string {
  return code.trim().toUpperCase()
}

interface Reservation {
  waiting: number
  /** When the latest request for this code arrived. */
  since: number
}
interface AddressGuesses {
  /** Codes being checked right now. Identical codes share one place. */
  checking: Map<string, Reservation>
  /** Codes found wrong, and until when each one counts. */
  wrong: Map<string, number>
}
const guessesByAddress = new Map<string, AddressGuesses>()
let lastSweep = 0

function prune(state: AddressGuesses, at: number) {
  for (const [guess, entry] of state.checking) if (entry.since + CHECK_HELD_FOR_MS <= at) state.checking.delete(guess)
  for (const [guess, until] of state.wrong) if (until <= at) state.wrong.delete(guess)
}

function isEmpty(state: AddressGuesses): boolean {
  return state.checking.size === 0 && state.wrong.size === 0
}

function sweep(at: number) {
  lastSweep = at
  for (const [address, state] of guessesByAddress) {
    prune(state, at)
    if (isEmpty(state)) guessesByAddress.delete(address)
  }
}

/**
 * The record for one address, with everything out of date removed. The only
 * place a record is added, so the bound on addresses holds everywhere. Null
 * when there is no record and none may be (or need be) made.
 *
 * Records of addresses that have gone quiet are cleared the next time any
 * code is checked on this server, at most once a minute. A server on which no
 * code is checked at all keeps its last few records until it is recycled.
 */
function recordFor(address: string, at: number, create: boolean): AddressGuesses | null {
  if (at - lastSweep >= SWEEP_EVERY_MS || at < lastSweep) sweep(at)
  const existing = guessesByAddress.get(address)
  if (existing) {
    prune(existing, at)
    return existing
  }
  if (!create) return null
  if (guessesByAddress.size >= MAX_ADDRESSES_GUESSING) sweep(at)
  if (guessesByAddress.size >= MAX_ADDRESSES_GUESSING) return null
  const made: AddressGuesses = { checking: new Map(), wrong: new Map() }
  guessesByAddress.set(address, made)
  return made
}

function dropIfEmpty(address: string) {
  const state = guessesByAddress.get(address)
  if (state && isEmpty(state)) guessesByAddress.delete(address)
}

/** How many different wrong class codes this address has on its count right now. */
export function wrongClassCodesSoFar(headers: Headers, now: () => number = Date.now): number {
  return recordFor(addressOf(headers), now(), false)?.wrong.size ?? 0
}

/** How many addresses have guesses on record. For tests. */
export function addressesWithGuesses(): number {
  return guessesByAddress.size
}

export type GuessOutcome = 'right' | 'wrong' | 'unknown'

export type ClassCodeGate =
  /** Too many different wrong codes from this address this minute: answer "too many tries". */
  | { verdict: 'refused' }
  /** Already found wrong this minute, or text that cannot be a code: answer "wrong" without looking it up. */
  | { verdict: 'wrong' }
  /** Look the code up, then call `settle` with what happened. */
  | { verdict: 'check'; settle: (outcome: GuessOutcome) => void }

/**
 * Guessing a class code (8 characters, about 40 bits) is limited by counting
 * DIFFERENT wrong codes per address, on one count for every route that checks
 * a code. A group of accounts behind one address cannot share out the
 * guessing, and a class typing its code is not slowed:
 *
 *  - A right answer costs nothing.
 *  - The same wrong code counts once a minute however many people send it, and
 *    is answered "wrong" without another lookup. Thirty pupils copying one
 *    typo from the board are one wrong try, and the corrected code works
 *    straight away.
 *  - A try takes its place BEFORE the code is looked up and gives it back when
 *    the answer is in. Otherwise many requests sent at the same moment would
 *    all see "29 wrong so far" and all get a look. Requests carrying the same
 *    code share one place.
 *  - `scope` is the cohort the code is being tried against, when the route
 *    checks one cohort (its page or its id). The same text tried against two
 *    cohorts is two guesses.
 *
 * Once thirty different wrong codes are on the count, EVERY code from that
 * address is refused until one of them is a minute old: right, wrong, seen
 * before or not. Anything else would answer a guess for free. (Remembering
 * codes that were right, or answering "wrong" for ones seen before, would let
 * someone at the address tell them apart from codes nobody has tried.) So a
 * class whose address has just sent thirty different mistakes waits out the
 * minute. Before this change a route allowed thirty tries a minute per
 * address in total, right or wrong.
 *
 * A wrong answer is never taken back by a later one: if two lookups of the
 * same code overlap and disagree, it stays on the count for its minute.
 *
 * Invite links are not counted like this. An invite token is 24 random bytes
 * (lib/crypto.ts): it cannot be guessed, and counting unknown ones only
 * penalised real traffic (the sign-up page looks a token up as both kinds of
 * invite, so every valid class invite produced one "unknown").
 *
 * Like every counter here it lives in the memory of one server process. Routes
 * that the host runs in separate processes each keep their own count, so the
 * worst case is thirty wrong tries per route per minute, which is what each
 * route allowed before. One count for the whole site needs a shared store.
 */
export function beginClassCodeCheck(
  headers: Headers,
  code: string,
  options: { scope?: string; now?: () => number } = {}
): ClassCodeGate {
  const now = options.now ?? Date.now
  const address = addressOf(headers)
  const typed = normalizeClassCode(code)
  // Nothing, or more than a code can hold: wrong without a lookup, and nothing is kept.
  if (!typed || typed.length > MAX_CLASS_CODE_LENGTH) return { verdict: 'wrong' }
  const guess = `${options.scope ?? ''}:${typed}`

  const state = recordFor(address, now(), true)
  if (!state) return { verdict: 'refused' }

  // Thirty different wrong codes are on the count: the same refusal for every code,
  // whatever is known about it, including one that is being checked this moment.
  if (state.wrong.size >= CLASS_CODE_TRIES.limit) return { verdict: 'refused' }
  // Found wrong within the last minute: it still is, and needs no second lookup,
  // even while an older lookup of the same code has yet to answer.
  if (state.wrong.has(guess)) return { verdict: 'wrong' }

  const sameCode = state.checking.get(guess)
  if (!sameCode) {
    // Places in use: different wrong codes this minute, plus different codes being checked now.
    let inUse = state.wrong.size
    for (const key of state.checking.keys()) if (!state.wrong.has(key)) inUse++
    if (inUse >= CLASS_CODE_TRIES.limit) return { verdict: 'refused' }
  }

  const reservation: Reservation = sameCode ?? { waiting: 0, since: now() }
  reservation.waiting++
  // The place is held from the latest request for this code, not the first.
  reservation.since = now()
  if (!sameCode) state.checking.set(guess, reservation)

  let settled = false
  return {
    verdict: 'check',
    settle(outcome) {
      if (settled) return
      settled = true
      const at = now()
      reservation.waiting--
      // A wrong answer is recorded even if this address's record has been cleared meanwhile.
      const current = recordFor(address, at, outcome === 'wrong')
      if (current) {
        // Give the place back only if it is still this try's own: a try that reports
        // back late must not take away the place of a newer try for the same code.
        if (current.checking.get(guess) === reservation && reservation.waiting <= 0) current.checking.delete(guess)
        if (outcome === 'wrong') current.wrong.set(guess, at + CLASS_CODE_TRIES.windowSeconds * 1000)
      }
      dropIfEmpty(address)
    },
  }
}
