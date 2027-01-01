import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isRateLimited,
  rateLimit,
  usedSoFar,
  windowOf,
  RATE_LIMIT_AI,
  RATE_LIMIT_AUTH,
  RATE_LIMIT_PERSON_READ,
  RATE_LIMIT_SHARED_READ,
  RATE_LIMIT_STANDARD,
  RATE_LIMIT_STRICT,
  RATE_LIMIT_UNCHECKED_CLASS,
} from '@/lib/rate-limit'
import {
  CLASS_CODE_LOOKUP_DEADLINE_MS,
  HANDLER_READINGS,
  MAX_CLASS_CODE_LENGTH,
  MAX_CHECKS_PER_ADDRESS,
  MAX_CHECKS_RUNNING,
  VERIFY_BUDGET,
  VERIFY_GIVE_UP_MS,
  VERIFY_UNANSWERED,
  VERIFY_WAIT_MS,
  addressOf,
  addressesWithGuesses,
  beginClassCodeCheck,
  createCallerResolver,
  decideRequest,
  isAddressOnly,
  pathGroup,
  rateLimitFor,
  sessionTokenOf,
  tokenExpiry,
  userIdFromAuthResult,
  wrongClassCodesSoFar,
  type Caller,
  type ClassCodeGate,
  type GuessOutcome,
} from '@/lib/request-identity'

// ── The database and sign-in service, replaced for the route tests further down ──

// The mail client refuses to load without a key. Nothing in these tests sends mail.
vi.hoisted(() => {
  process.env.RESEND_API_KEY ||= 're_test_not_a_real_key'
})

const db = vi.hoisted(() => ({
  /** What the next cohort lookup answers. A test may hand out promises it settles by hand. */
  cohortLookup: (() => Promise.resolve({ data: null, error: null })) as () => Promise<{
    data: unknown
    error: unknown
  }>,
  cohortLookups: 0,
  /** The query steps of the latest cohort lookup, in order: select, eq, abortSignal, ... */
  cohortLookupSteps: [] as string[],
}))

// The sign-up gate builds its own database client. Replaced, so these tests never reach a real database.
vi.mock('@/lib/auth-gating', () => ({
  resolveSignupGate: async (inviteToken?: string) => ({ allowed: !!inviteToken, reason: inviteToken ? 'invite_valid' : 'invite_required' }),
}))

vi.mock('@/lib/supabase-admin', () => {
  const query = (table: string) => {
    const chain: Record<string, unknown> = {}
    const steps: string[] = []
    for (const step of ['select', 'eq', 'in', 'limit', 'order', 'abortSignal']) {
      chain[step] = () => {
        steps.push(step)
        return chain
      }
    }
    const answer = () => {
      if (table === 'cohorts') {
        db.cohortLookups++
        db.cohortLookupSteps = steps
        return db.cohortLookup()
      }
      return Promise.resolve({ data: null, error: null })
    }
    chain.maybeSingle = answer
    // The real `.single()` answers with an error when there is no row; `.maybeSingle()` does not.
    chain.single = async () => {
      const result = await answer()
      return result.data === null && !result.error
        ? { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } }
        : result
    }
    return chain
  }
  return {
    supabaseAdmin: {
      from: query,
      auth: { getUser: async () => ({ data: { user: { id: 'route-test-user' } }, error: null }) },
    },
  }
})

const ROOT = join(__dirname, '..')
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600
/** One fixed expiry, for tests that need to build the same token twice. */
const EXP = Math.floor(Date.now() / 1000) + 3600
/** A token shaped like a session token. `name` makes each one different. */
const token = (name: string, exp = inAnHour()) =>
  `${b64({ alg: 'HS256' })}.${b64({ sub: name, exp })}.${Buffer.from(`sig-${name}`).toString('base64url')}`

let addressCounter = 0
/** A fresh address per test, because the counters are shared by the whole test run. */
const freshAddress = () => `203.0.${Math.floor(++addressCounter / 250)}.${addressCounter % 250}`
const headersFor = (address: string, authorization?: string) =>
  new Headers({ 'x-forwarded-for': `${address}, 10.0.0.1`, ...(authorization ? { authorization } : {}) })
const signedIn = (address: string, bearer: string) => headersFor(address, `Bearer ${bearer}`)

/** A promise the test settles by hand, so nothing depends on real time. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
/** A wait the test ends by hand. */
function manualWait() {
  const waits: Array<{ ms: number; finish: () => void; cancelled: boolean }> = []
  const wait = (ms: number) => {
    const d = deferred<void>()
    const entry = { ms, finish: () => d.resolve(), cancelled: false }
    waits.push(entry)
    return { done: d.promise, cancel: () => (entry.cancelled = true) }
  }
  return { wait, waits }
}
/** Waits until the condition holds. Hashing a token happens off the main thread, so one tick is not enough. */
const until = (condition: () => boolean) => vi.waitFor(() => expect(condition()).toBe(true))

describe('reading the request', () => {
  it('reads the address', () => {
    expect(addressOf(headersFor('198.51.100.7'))).toBe('198.51.100.7')
    expect(addressOf(new Headers({ 'x-real-ip': '198.51.100.8' }))).toBe('198.51.100.8')
    expect(addressOf(new Headers())).toBe('anonymous')
  })

  it('reads when a token expires, and refuses text that is not a token', () => {
    expect(tokenExpiry(token('a', 2_000_000_000))).toBe(2_000_000_000_000)
    for (const text of [
      'not-a-token',
      'a.b',
      'a.b.c.d',
      `${b64({})}.${b64({ sub: 'x' })}.sig`,
      `${b64({})}.${b64({ exp: 'soon' })}.sig`,
      `${b64({})}.!!!.sig`,
      `${b64({})}.${Buffer.from('not json').toString('base64url')}.sig`,
    ]) {
      expect(tokenExpiry(text)).toBeNull()
    }
  })

  it('finds the token however a handler would accept it', () => {
    const mine = token('formats')
    // Every way a header can carry a token that some API handler accepts.
    for (const header of [`Bearer ${mine}`, `bearer ${mine}`, `BEARER   ${mine}`, mine, ` ${mine} `, `Token ${mine}`]) {
      expect(sessionTokenOf(new Headers({ authorization: header }))).toEqual({ token: mine, ambiguous: false })
    }
    expect(sessionTokenOf(new Headers())).toEqual({ token: null, ambiguous: false })
    expect(sessionTokenOf(new Headers({ authorization: 'Basic abc' }))).toEqual({ token: null, ambiguous: false })
    expect(sessionTokenOf(new Headers({ authorization: 'Bearer cron-secret' }))).toEqual({ token: null, ambiguous: false })
  })

  it('reports a header with two tokens, or an oversized one, instead of picking', () => {
    expect(sessionTokenOf(new Headers({ authorization: `Bearer ${token('a')} ${token('b')}` }))).toEqual({
      token: null,
      ambiguous: true,
    })
    expect(sessionTokenOf(new Headers({ authorization: `Bearer ${'a'.repeat(9000)}` }))).toEqual({
      token: null,
      ambiguous: true,
    })
  })

  it('every way an API handler reads the token is one the limiter reads too', () => {
    // If a handler starts reading the header some new way, this fails and the
    // limiter's reading has to be checked against it.
    const known = [
      /extractBearerToken\(/,
      /extractBearer\(/,
      /\.replace\('Bearer ', ''\)/,
      /\.replace\(\/\^Bearer\\s\+\/i, ''\)/,
      /startsWith\('Bearer '\) \? authHeader\.slice\(7\)/,
      /!== `Bearer \$\{cronSecret\}`/,
      /Authorization: authHeader/,
    ]
    const unknown: string[] = []
    for (const file of routeFiles()) {
      const text = source(file)
      if (!/headers\.get\(['"]authorization['"]\)/i.test(text)) continue
      if (!known.some((pattern) => pattern.test(text))) unknown.push(file)
    }
    expect(unknown).toEqual([])
    expect(source('lib/validations/index.ts')).toContain("if (!authHeader?.startsWith('Bearer ')) return null")
    expect(source('lib/api-auth.ts')).toContain('header.match(/^Bearer\\s+(.+)$/i)')
  })

  it('whatever token a handler would pull out of a header, the limiter sees the same one or refuses to pick', () => {
    // Some handlers cut "Bearer " out of the middle of the header, which joins
    // the text on both sides. So a header can be built that one reader sees as
    // one token and another reader sees as a different one. Try "Bearer " at
    // every position of a real token, with and without a proper prefix.
    const mine = token('spliced')
    const headers: string[] = []
    for (let i = 0; i <= mine.length; i++) {
      const spliced = `${mine.slice(0, i)}Bearer ${mine.slice(i)}`
      headers.push(spliced, `Bearer ${spliced}`, `bearer ${spliced}`, `${spliced} ${token('other')}`)
    }
    headers.push(mine, `Bearer ${mine}`, `Bearer  ${mine}`, `Bearer ${mine} `, `Bearer Bearer ${mine}`, `Token ${mine}`)

    // The handlers' own expressions, written out here from the source so this
    // test does not take the limiter's word for what a handler does.
    const asHandlersReadIt: Array<(authHeader: string) => string | null> = [
      (authHeader) => (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null),
      (authHeader) => {
        const m = authHeader.match(/^Bearer\s+(.+)$/i)
        return m ? m[1] : null
      },
      (authHeader) => authHeader.replace('Bearer ', ''),
      (authHeader) => authHeader.replace(/^Bearer\s+/i, ''),
    ]
    expect(source('lib/validations/index.ts')).toContain('return authHeader.slice(7)')
    expect(source('lib/api-auth.ts')).toContain('return m ? m[1] : null')
    expect(source('app/api/wallet/route.ts')).toContain(".replace('Bearer ', '')")
    // And the limiter's list says the same thing for every header tried below.
    expect(HANDLER_READINGS).toHaveLength(asHandlersReadIt.length)

    let handlerSawAToken = 0
    for (const raw of headers) {
      // The platform trims a header's value before any code sees it.
      const header = new Headers({ authorization: raw }).get('authorization') ?? ''
      const seen = sessionTokenOf(new Headers({ authorization: raw }))
      expect(HANDLER_READINGS.map((read) => read(header))).toEqual(asHandlersReadIt.map((read) => read(header)))
      for (const read of asHandlersReadIt) {
        const handlerToken = read(header)?.trim()
        if (!handlerToken || tokenExpiry(handlerToken) === null) continue
        handlerSawAToken++
        // The limiter either checks the very token the handler will use, or refuses the request.
        expect(seen.ambiguous || seen.token === handlerToken, raw).toBe(true)
      }
    }
    expect(handlerSawAToken).toBeGreaterThan(100)

    // The two cases worth naming. Cutting "Bearer " out of the signature:
    const tail = mine.slice(-4)
    expect(sessionTokenOf(new Headers({ authorization: `${mine.slice(0, -4)}Bearer ${tail}` }))).toEqual({
      token: null,
      ambiguous: true,
    })
    // Cutting it out of the payload leaves no other token-shaped piece, so the joined-up token is the one checked.
    const dot = mine.indexOf('.') + 5
    expect(sessionTokenOf(new Headers({ authorization: `${mine.slice(0, dot)}Bearer ${mine.slice(dot)}` }))).toEqual({
      token: mine,
      ambiguous: false,
    })
  })

  it('tells "not a valid session" from "could not check"', () => {
    expect(userIdFromAuthResult({ id: 'u1' }, null)).toBe('u1')
    for (const status of [400, 401, 403, 404]) expect(userIdFromAuthResult(null, { status })).toBeNull()
    for (const error of [{ status: 408 }, { status: 429 }, { status: 500 }, { status: 503 }, {}, null]) {
      expect(() => userIdFromAuthResult(null, error)).toThrow()
    }
  })
})

describe('who a request is counted against', () => {
  it('counts a signed-out visitor by address, without asking the sign-in service', async () => {
    const verifyToken = vi.fn(async () => 'u1')
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    expect(await callers.resolve(headersFor(address))).toEqual({ kind: 'address', key: `ip:${address}` })
    expect(verifyToken).not.toHaveBeenCalled()
  })

  it('counts a signed-in person by user id, and checks their token only once', async () => {
    const verifyToken = vi.fn(async () => 'user-1')
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    const mine = token('one')
    for (let i = 0; i < 5; i++) {
      expect(await callers.resolve(signedIn(address, mine))).toEqual({ kind: 'person', key: 'user:user-1' })
    }
    expect(verifyToken).toHaveBeenCalledTimes(1)
    expect(verifyToken).toHaveBeenCalledWith(mine)
  })

  it('is the same person with or without the Bearer prefix', async () => {
    const callers = createCallerResolver({ verifyToken: async () => 'user-prefix' })
    const address = freshAddress()
    const mine = token('prefix')
    expect((await callers.resolve(headersFor(address, mine))).key).toBe('user:user-prefix')
    expect((await callers.resolve(headersFor(address, `Bearer ${mine}`))).key).toBe('user:user-prefix')
  })

  it('checks once when a page sends several requests at the same moment', async () => {
    const check = deferred<string | null>()
    const verifyToken = vi.fn(() => check.promise)
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    const mine = token('burst')
    const all = Promise.all([1, 2, 3, 4, 5].map(() => callers.resolve(signedIn(address, mine))))
    await until(() => verifyToken.mock.calls.length > 0)
    // Give the other four time to arrive as well.
    await new Promise((r) => setTimeout(r, 20))
    // All five are waiting on one check: none of them could have been served from memory.
    expect(verifyToken).toHaveBeenCalledTimes(1)
    expect(callers.checking()).toBe(1)
    expect(callers.remembered()).toBe(0)
    check.resolve('user-2')
    expect((await all).map((c) => c.key)).toEqual(Array(5).fill('user:user-2'))
    expect(verifyToken).toHaveBeenCalledTimes(1)
    expect(callers.checking()).toBe(0)
  })

  it('two pupils behind one address are two callers, even when checked at the same moment', async () => {
    const checks = new Map<string, ReturnType<typeof deferred<string | null>>>()
    const callers = createCallerResolver({
      verifyToken: (t) => {
        const d = deferred<string | null>()
        checks.set(t, d)
        return d.promise
      },
    })
    const address = freshAddress()
    const amina = token('amina')
    const bello = token('bello')
    const both = Promise.all([callers.resolve(signedIn(address, amina)), callers.resolve(signedIn(address, bello))])
    await until(() => checks.size === 2)
    // Answer in the opposite order to the requests.
    checks.get(bello)!.resolve('bello-id')
    checks.get(amina)!.resolve('amina-id')
    expect((await both).map((c) => c.key)).toEqual(['user:amina-id', 'user:bello-id'])
  })

  it('a person with a new token (after their session renews) is still the same caller', async () => {
    const callers = createCallerResolver({ verifyToken: async () => 'same-person' })
    const address = freshAddress()
    expect((await callers.resolve(signedIn(address, token('before')))).key).toBe('user:same-person')
    expect((await callers.resolve(signedIn(address, token('after')))).key).toBe('user:same-person')
  })

  it('never trusts a token the sign-in service refused, and does not keep asking about it', async () => {
    const verifyToken = vi.fn(async () => null)
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    const forged = token('forged')
    for (let i = 0; i < 4; i++) {
      // Signed out, and marked as having sent credentials that are worth nothing.
      expect(await callers.resolve(signedIn(address, forged))).toEqual({
        kind: 'address',
        key: `ip:${address}`,
        presented: true,
      })
    }
    expect(verifyToken).toHaveBeenCalledTimes(1)
    // Nothing sent at all is plain signed out.
    expect(await callers.resolve(headersFor(address))).toEqual({ kind: 'address', key: `ip:${address}` })
  })

  it('asks again about a refused token after a minute', async () => {
    let time = 1_700_000_000_000
    const verifyToken = vi.fn(async () => null)
    const callers = createCallerResolver({ verifyToken, now: () => time })
    const address = freshAddress()
    const forged = token('later', 4_000_000_000)
    await callers.resolve(signedIn(address, forged))
    time += 59_000
    await callers.resolve(signedIn(address, forged))
    expect(verifyToken).toHaveBeenCalledTimes(1)
    time += 2_000
    await callers.resolve(signedIn(address, forged))
    expect(verifyToken).toHaveBeenCalledTimes(2)
  })

  it('does not ask about text that is not a token, or a token long past its expiry', async () => {
    const verifyToken = vi.fn(async () => 'u')
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    expect((await callers.resolve(signedIn(address, 'garbage'))).kind).toBe('address')
    expect((await callers.resolve(signedIn(address, token('old', 1_000)))).kind).toBe('address')
    expect(verifyToken).not.toHaveBeenCalled()
  })

  it('trusts a confirmed session until the token expires, then asks again instead of trusting memory', async () => {
    let time = 1_700_000_000_000
    let answer: string | null = 'u9'
    const verifyToken = vi.fn(async () => answer)
    const callers = createCallerResolver({ verifyToken, now: () => time })
    const address = freshAddress()
    const mine = token('short', time / 1000 + 600)
    expect((await callers.resolve(signedIn(address, mine))).kind).toBe('person')
    time += 599_000
    expect((await callers.resolve(signedIn(address, mine))).kind).toBe('person')
    expect(verifyToken).toHaveBeenCalledTimes(1)
    // Just past expiry. Memory must not answer: the sign-in service is asked, and now refuses.
    time += 2_000
    answer = null
    expect((await callers.resolve(signedIn(address, mine))).kind).toBe('address')
    expect(verifyToken).toHaveBeenCalledTimes(2)
    // Long past expiry: not worth asking at all.
    time += 120_000
    expect((await callers.resolve(signedIn(address, mine))).kind).toBe('address')
    expect(verifyToken).toHaveBeenCalledTimes(2)
  })

  it('does not trust a long-lived token for more than an hour without asking again', async () => {
    let time = 1_700_000_000_000
    const verifyToken = vi.fn(async () => 'u-long')
    const callers = createCallerResolver({ verifyToken, now: () => time })
    const address = freshAddress()
    const mine = token('long', time / 1000 + 86_400)
    await callers.resolve(signedIn(address, mine))
    time += 59 * 60_000
    await callers.resolve(signedIn(address, mine))
    expect(verifyToken).toHaveBeenCalledTimes(1)
    time += 2 * 60_000
    await callers.resolve(signedIn(address, mine))
    expect(verifyToken).toHaveBeenCalledTimes(2)
  })

  it('reports "unverified" when the check fails, and does not remember the failure', async () => {
    let fail = true
    const verifyToken = vi.fn(async () => {
      if (fail) throw new Error('sign-in service is down')
      return 'u5'
    })
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    const mine = token('flaky')
    expect(await callers.resolve(signedIn(address, mine))).toEqual({ kind: 'unverified', key: `ip:${address}`, slow: true })
    expect(callers.remembered()).toBe(0)
    fail = false
    expect(await callers.resolve(signedIn(address, mine))).toEqual({ kind: 'person', key: 'user:u5' })
    expect(verifyToken).toHaveBeenCalledTimes(2)
  })

  it('stops waiting after two seconds, keeps the check running, and uses its answer afterwards', async () => {
    const check = deferred<string | null>()
    const verifyToken = vi.fn(() => check.promise)
    const { wait, waits } = manualWait()
    const callers = createCallerResolver({ verifyToken, wait })
    const address = freshAddress()
    const mine = token('slow')

    const first = callers.resolve(signedIn(address, mine))
    await until(() => waits.length === 1)
    expect(waits[0].ms).toBe(VERIFY_WAIT_MS)
    waits[0].finish()
    expect((await first).kind).toBe('unverified')

    // A second request while the first check is still out does not start another.
    const second = callers.resolve(signedIn(address, mine))
    await until(() => waits.length === 2)
    expect(verifyToken).toHaveBeenCalledTimes(1)
    check.resolve('u-slow')
    expect(await second).toEqual({ kind: 'person', key: 'user:u-slow' })
    expect(waits[1].cancelled).toBe(true)

    // And the answer was remembered.
    expect((await callers.resolve(signedIn(address, mine))).kind).toBe('person')
    expect(verifyToken).toHaveBeenCalledTimes(1)
  })

  it('reports a header with two tokens as unverified', async () => {
    const verifyToken = vi.fn(async () => 'u')
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    const caller = await callers.resolve(headersFor(address, `Bearer ${token('x')} ${token('y')}`))
    expect(caller).toEqual({ kind: 'unverified', key: `ip:${address}`, held: true })
    expect(await callers.resolve(headersFor(address, `Bearer ${'a'.repeat(9000)}`))).toEqual({
      kind: 'unverified',
      key: `ip:${address}`,
      held: true,
    })
    expect(verifyToken).not.toHaveBeenCalled()
  })

  it('gives one address a budget of refused token checks, so invented tokens cannot flood the sign-in service', async () => {
    const verifyToken = vi.fn(async () => null)
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    const past: Caller[] = []
    for (let i = 0; i < VERIFY_BUDGET.limit + 25; i++) {
      const caller = await callers.resolve(signedIn(address, token(`invented-${i}`)), 'ai')
      if (i >= VERIFY_BUDGET.limit) past.push(caller)
    }
    expect(verifyToken).toHaveBeenCalledTimes(VERIFY_BUDGET.limit)
    // Past the budget a token is unverified, not signed out, and says when checks are available again.
    // It is also held to the tight allowance for reads: this address is sending worthless tokens.
    expect(new Set(past.map((c) => c.kind))).toEqual(new Set(['unverified']))
    expect(past.every((c) => c.kind === 'unverified' && c.held === true)).toBe(true)
    // The budget is small: a hundred refused tokens a minute, where a school arriving costs it nothing.
    expect(VERIFY_BUDGET.limit).toBe(100)
    const retryAt = past[0].kind === 'unverified' ? past[0].retryAt : undefined
    expect(retryAt).toBeGreaterThan(Date.now() + 30_000)
    expect(retryAt).toBeLessThanOrEqual(Date.now() + 60_000)
    // Another address is not affected.
    await callers.resolve(signedIn(freshAddress(), token('elsewhere')), 'ai')
    expect(verifyToken).toHaveBeenCalledTimes(VERIFY_BUDGET.limit + 1)
  })

  it('a budget used up on one kind of call leaves the other kinds alone', async () => {
    const verifyToken = vi.fn(async (t: string) => (t.includes(b64({ sub: 'real-pupil', exp: EXP })) ? 'real-pupil' : null))
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    // Invented tokens thrown at the AI endpoints from inside the school.
    for (let i = 0; i < VERIFY_BUDGET.limit; i++) await callers.resolve(signedIn(address, token(`flood-${i}`)), 'ai')
    const pupil = token('real-pupil', EXP)
    // A pupil who has just signed in and sends an AI call first is asked to wait.
    expect((await callers.resolve(signedIn(address, pupil), 'ai')).kind).toBe('unverified')
    // The same pupil submitting a quiz is checked and counted as themselves.
    expect(await callers.resolve(signedIn(address, pupil), 'write')).toEqual({ kind: 'person', key: 'user:real-pupil' })
    // Once known, they are known for every kind of call, the AI ones included.
    expect(await callers.resolve(signedIn(address, pupil), 'ai')).toEqual({ kind: 'person', key: 'user:real-pupil' })
  })

  it('confirmed sessions cost the budget nothing: three schools of pupils can arrive one after another', async () => {
    const verifyToken = vi.fn(async (t: string) => `user-of-${t.slice(-12)}`)
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    const PUPILS = 3000
    for (let i = 0; i < PUPILS; i++) {
      const caller = await callers.resolve(signedIn(address, token(`arrival-${i}`)), 'read')
      expect(caller.kind).toBe('person')
    }
    expect(verifyToken).toHaveBeenCalledTimes(PUPILS)
  })

  it('when the sign-in service stops answering, checking backs off for a few seconds instead of sending it every new token', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const verifyToken = vi.fn(async (): Promise<string | null> => {
        throw new Error('429 from the sign-in service')
      })
      const callers = createCallerResolver({ verifyToken })
      const address = freshAddress()
      const seen: Caller[] = []
      for (let i = 0; i < VERIFY_UNANSWERED.limit + 40; i++) {
        seen.push(await callers.resolve(signedIn(address, token(`down-${i}`)), 'write'))
      }
      // Fifty were asked about. After that nothing more is sent until the window is over.
      expect(verifyToken).toHaveBeenCalledTimes(VERIFY_UNANSWERED.limit)
      // While it was still being tried, a token was simply "not checked": reads go on under the school's allowance.
      expect(seen.slice(0, VERIFY_UNANSWERED.limit - 1).every((c) => c.kind === 'unverified' && !c.held)).toBe(true)
      // From the fiftieth unanswered check on, tokens are held, and told when to try again: within fifteen seconds.
      const held = seen.slice(VERIFY_UNANSWERED.limit - 1)
      expect(held.every((c) => c.kind === 'unverified' && c.held === true)).toBe(true)
      const retryAt = held[0].kind === 'unverified' ? held[0].retryAt! : 0
      expect(retryAt - Date.now()).toBeGreaterThan(0)
      expect(retryAt - Date.now()).toBeLessThanOrEqual(VERIFY_UNANSWERED.windowSeconds * 1000)
      // An outage is not a school sending bad credentials: nothing was counted as refused.
      expect(usedSoFar(`verify-refused:write:${address}`)).toBe(0)
      // Another kind of call from the same address is tried separately.
      await callers.resolve(signedIn(address, token('down-read')), 'read')
      expect(verifyToken).toHaveBeenCalledTimes(VERIFY_UNANSWERED.limit + 1)

      // Sixteen seconds later it tries again, and when the service answers, pupils are confirmed as usual.
      vi.setSystemTime(Date.now() + 16_000)
      verifyToken.mockImplementation(async () => 'back-again')
      expect(await callers.resolve(signedIn(address, token('down-later')), 'write')).toEqual({ kind: 'person', key: 'user:back-again' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('one address may have 3,000 checks running at once for one kind of call, and no more', async () => {
    const never = new Promise<string | null>(() => {})
    const verifyToken = vi.fn(() => never)
    const { wait, waits } = manualWait()
    const giveUp = manualWait()
    const callers = createCallerResolver({ verifyToken, wait, giveUp: giveUp.wait })
    const address = freshAddress()
    const waiting: Promise<Caller>[] = []
    for (let i = 0; i < MAX_CHECKS_PER_ADDRESS; i++) waiting.push(callers.resolve(signedIn(address, token(`many-${i}`)), 'read'))
    await until(() => callers.checking() === MAX_CHECKS_PER_ADDRESS)
    // One more is not started, and is held: it must not fall back on the large allowance for reads.
    expect(await callers.resolve(signedIn(address, token('many-extra')), 'read')).toMatchObject({ kind: 'unverified', held: true })
    expect(verifyToken).toHaveBeenCalledTimes(MAX_CHECKS_PER_ADDRESS)
    // Another kind of call from the same address has its own room.
    void callers.resolve(signedIn(address, token('many-write')), 'write')
    await until(() => verifyToken.mock.calls.length === MAX_CHECKS_PER_ADDRESS + 1)

    // Checks that never answer are given up on, and their places come back.
    expect(giveUp.waits.every((w) => w.ms === VERIFY_GIVE_UP_MS)).toBe(true)
    giveUp.waits.forEach((w) => w.finish())
    await until(() => callers.checking() === 0)
    // So many went unanswered that reads from this address now back off for a few seconds.
    const after = await callers.resolve(signedIn(address, token('many-after')), 'read')
    expect(after).toMatchObject({ kind: 'unverified', held: true })
    expect(after.kind === 'unverified' && after.retryAt).toBeGreaterThan(Date.now())
    expect(verifyToken).toHaveBeenCalledTimes(MAX_CHECKS_PER_ADDRESS + 1)
    await until(() => waits.length >= MAX_CHECKS_PER_ADDRESS)
    waits.forEach((w) => w.finish())
    await Promise.all(waiting)
  })

  it('a request that joins a running check and stops waiting for it is held if its own kind of call is being held', async () => {
    const check = deferred<string | null>()
    const verifyToken = vi.fn(() => check.promise)
    const { wait, waits } = manualWait()
    const callers = createCallerResolver({ verifyToken, wait })
    const address = freshAddress()
    const shared = token('joined-while-held')
    // A write starts the check.
    const write = callers.resolve(signedIn(address, shared), 'write')
    await until(() => verifyToken.mock.calls.length === 1)
    // Reads from this address are being held: the sign-in service has not answered its last fifty.
    for (let i = 0; i < VERIFY_UNANSWERED.limit; i++) rateLimit(`verify-unanswered:read:${address}`, VERIFY_UNANSWERED)
    const read = callers.resolve(signedIn(address, shared), 'read')
    await until(() => waits.length === 2)
    // Both stop waiting after two seconds. The write is simply unchecked; the read is held.
    waits.forEach((w) => w.finish())
    expect(await write).toEqual({ kind: 'unverified', key: `ip:${address}`, slow: true })
    expect(await read).toMatchObject({ kind: 'unverified', held: true })
    expect(verifyToken).toHaveBeenCalledTimes(1)
    // If the check does confirm the session, the person is the person, held lane or not.
    check.resolve('joined-user')
    await until(() => callers.checking() === 0)
    expect(await callers.resolve(signedIn(address, shared), 'read')).toEqual({ kind: 'person', key: 'user:joined-user' })
  })

  it('refuses to start more checks once a server has very many running, and starts none for the next token', async () => {
    const never = new Promise<string | null>(() => {})
    const verifyToken = vi.fn(() => never)
    const { wait, waits } = manualWait()
    const callers = createCallerResolver({ verifyToken, wait })
    const waiting: Promise<Caller>[] = []
    let address = freshAddress()
    for (let i = 0; i < MAX_CHECKS_RUNNING; i++) {
      if (i % 2000 === 0) address = freshAddress()
      waiting.push(callers.resolve(signedIn(address, token(`stuck-${i}`)), 'read'))
    }
    await until(() => callers.checking() === MAX_CHECKS_RUNNING)
    const next = await callers.resolve(signedIn(freshAddress(), token('one-too-many')), 'read')
    expect(next).toMatchObject({ kind: 'unverified', held: true })
    expect(verifyToken).toHaveBeenCalledTimes(MAX_CHECKS_RUNNING)
    await until(() => waits.length === MAX_CHECKS_RUNNING)
    waits.forEach((w) => w.finish())
    expect(new Set((await Promise.all(waiting)).map((c) => c.kind))).toEqual(new Set(['unverified']))
  })

  it('a token that runs out while it is being checked is not trusted on the strength of that check', async () => {
    let clock = Date.now()
    const check = deferred<string | null>()
    const verifyToken = vi.fn(() => check.promise)
    const callers = createCallerResolver({ verifyToken, now: () => clock })
    const address = freshAddress()
    const soon = token('runs-out', Math.floor(clock / 1000) + 5)
    const asked = callers.resolve(signedIn(address, soon), 'write')
    await until(() => verifyToken.mock.calls.length === 1)
    // The answer arrives after the token's expiry, past the allowance for clock differences.
    clock += 5_000 + 61_000
    check.resolve('late-user')
    expect((await asked).kind).toBe('unverified')
  })

  it('inside the minute allowed for clock differences, the sign-in service\'s answer stands', async () => {
    let clock = Date.now()
    const check = deferred<string | null>()
    const callers = createCallerResolver({ verifyToken: () => check.promise, now: () => clock })
    const asked = callers.resolve(signedIn(freshAddress(), token('just-expired', Math.floor(clock / 1000) + 5)), 'write')
    // Half a second past the token's own expiry by our clock; the sign-in service still confirms it.
    clock += 5_500
    check.resolve('still-valid-user')
    expect(await asked).toEqual({ kind: 'person', key: 'user:still-valid-user' })
  })

  it('once an address has had its refused tokens for the minute, a check already running still finishes, and nothing new is asked', async () => {
    const slow = deferred<string | null>()
    const verifyToken = vi.fn(async (t: string) => (t === token('slow-real', EXP) ? slow.promise : null))
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    // A real pupil's check is still running when the address reaches its hundredth refused token.
    const real = callers.resolve(signedIn(address, token('slow-real', EXP)), 'write')
    await until(() => verifyToken.mock.calls.length === 1)
    for (let i = 0; i < VERIFY_BUDGET.limit; i++) await callers.resolve(signedIn(address, token(`no-${i}`)), 'write')
    expect(verifyToken).toHaveBeenCalledTimes(VERIFY_BUDGET.limit + 1)
    // More tokens are turned away without asking, real or not: there is no telling them apart without asking.
    for (let i = 0; i < 5; i++) {
      expect(await callers.resolve(signedIn(address, token(`extra-${i}`)), 'write')).toMatchObject({ kind: 'unverified', held: true })
    }
    expect(verifyToken).toHaveBeenCalledTimes(VERIFY_BUDGET.limit + 1)
    // The pupil whose check was already running is confirmed, and stays known.
    slow.resolve('slow-real')
    expect(await real).toEqual({ kind: 'person', key: 'user:slow-real' })
    expect(await callers.resolve(signedIn(address, token('slow-real', EXP)), 'ai')).toEqual({ kind: 'person', key: 'user:slow-real' })
  })
})

describe('how much a caller may do', () => {
  it('only limits API paths', () => {
    expect(rateLimitFor('/dashboard', 'GET', 'person')).toBeNull()
    expect(rateLimitFor('/apiary', 'GET', 'address')).toBeNull()
  })

  it('keeps money, AI and password reset tight for everyone', () => {
    for (const kind of ['person', 'address', 'unverified'] as const) {
      expect(rateLimitFor('/api/billing/initialize', 'POST', kind)?.config).toBe(RATE_LIMIT_STRICT)
      expect(rateLimitFor('/api/wallet', 'GET', kind)?.config).toBe(RATE_LIMIT_STRICT)
      expect(rateLimitFor('/api/sabibot', 'POST', kind)?.config).toBe(RATE_LIMIT_AI)
      expect(rateLimitFor('/api/ai/qa', 'POST', kind)?.config).toBe(RATE_LIMIT_AI)
      expect(rateLimitFor('/api/sabiquiz/generate', 'POST', kind)?.config).toBe(RATE_LIMIT_AI)
      expect(rateLimitFor('/api/advisor/pricing', 'POST', kind)?.config).toBe(RATE_LIMIT_AI)
      expect(rateLimitFor('/api/auth/verify-reset', 'POST', kind)?.config).toBe(RATE_LIMIT_AUTH)
      expect(rateLimitFor('/api/cron/nudges', 'GET', kind)?.config).toBe(RATE_LIMIT_STANDARD)
    }
    expect([RATE_LIMIT_STRICT.limit, RATE_LIMIT_AI.limit, RATE_LIMIT_AUTH.limit]).toEqual([10, 20, 5])
  })

  it('keeps writes at the old allowance', () => {
    for (const kind of ['person', 'address'] as const) {
      expect(rateLimitFor('/api/cohorts/join', 'POST', kind)?.config).toBe(RATE_LIMIT_STANDARD)
      expect(rateLimitFor('/api/learner/progress', 'PATCH', kind)?.config).toBe(RATE_LIMIT_STANDARD)
      expect(rateLimitFor('/api/contact', 'DELETE', kind)?.config).toBe(RATE_LIMIT_STANDARD)
    }
    expect(RATE_LIMIT_STANDARD.limit).toBe(30)
  })

  it('gives a signed-in person their own reading allowance, and a shared address room for a school', () => {
    expect(rateLimitFor('/api/learner/dashboard-data', 'GET', 'person')?.config).toBe(RATE_LIMIT_PERSON_READ)
    expect(rateLimitFor('/api/auth/resolve-route', 'GET', 'person')?.config).toBe(RATE_LIMIT_PERSON_READ)
    expect(rateLimitFor('/api/catalog', 'GET', 'address')?.config).toBe(RATE_LIMIT_SHARED_READ)
    expect(rateLimitFor('/api/catalog', 'GET', 'unverified')?.config).toBe(RATE_LIMIT_SHARED_READ)
    // The sign-in page asks this on load. It is a question, sent as POST.
    expect(rateLimitFor('/api/auth/signup-check', 'POST', 'address')?.config).toBe(RATE_LIMIT_SHARED_READ)
    expect(RATE_LIMIT_PERSON_READ.limit).toBe(120)
    // 1,000 pupils opening the same signed-out page in one minute, twice over.
    expect(RATE_LIMIT_SHARED_READ.limit).toBeGreaterThanOrEqual(2000)
    // A whole school may be part-way through its first check at the same moment, three times over.
    expect(MAX_CHECKS_PER_ADDRESS).toBeGreaterThanOrEqual(3000)
  })

  it('counts reads and writes apart, per endpoint', () => {
    expect(rateLimitFor('/api/learner/x', 'GET', 'person')?.bucket).toBe('read')
    expect(rateLimitFor('/api/learner/x', 'POST', 'person')?.bucket).toBe('write')
    expect(pathGroup('/api/learner/dashboard-data')).toBe('/api/learner/dashboard-data')
    expect(pathGroup('/api/institutions/abc/reports')).toBe('/api/institutions/abc')
    expect(pathGroup('/api/catalog')).toBe('/api/catalog')
  })

  it('says which calls must be counted against a person or refused', () => {
    expect(rateLimitFor('/api/cohorts/join', 'POST', 'unverified')?.needsIdentity).toBe(true)
    expect(rateLimitFor('/api/sabibot', 'POST', 'unverified')?.needsIdentity).toBe(true)
    expect(rateLimitFor('/api/wallet/topup', 'POST', 'unverified')?.needsIdentity).toBe(true)
    // Reads, and calls that never depend on the person, do not.
    expect(rateLimitFor('/api/learner/dashboard-data', 'GET', 'unverified')?.needsIdentity).toBe(false)
    expect(rateLimitFor('/api/auth/verify-reset', 'POST', 'unverified')?.needsIdentity).toBe(false)
    expect(rateLimitFor('/api/billing/webhook', 'POST', 'unverified')?.needsIdentity).toBe(false)
  })
})

function routeFiles(dir = 'app/api'): string[] {
  const out: string[] = []
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name)
    if (statSync(join(ROOT, rel)).isDirectory()) out.push(...routeFiles(rel))
    else if (name === 'route.ts') out.push(relative(ROOT, join(ROOT, rel)).split(sep).join('/'))
  }
  return out
}

describe('calls that are always counted by address', () => {
  it('covers password reset, payment callbacks, cron, public forms and invite lookups', () => {
    for (const [path, method] of [
      ['/api/auth/verify-reset', 'POST'],
      ['/api/auth/signup-check', 'POST'],
      ['/api/billing/verify', 'GET'],
      ['/api/billing/webhook', 'POST'],
      ['/api/cron/nudges', 'GET'],
      ['/api/waitlist', 'POST'],
      ['/api/contact', 'POST'],
      ['/api/join/abc/preview', 'GET'],
      ['/api/join/team/abc/preview', 'GET'],
      ['/api/join/team/abc/register', 'POST'],
      ['/api/institution-applications', 'POST'],
      ['/api/verify/SABITEK-AL-1', 'GET'],
      // Public price lists and one published review: only their GET.
      ['/api/wallet/topup', 'GET'],
      ['/api/sabiquiz/generate', 'GET'],
      ['/api/advisor/pricing', 'GET'],
      ['/api/community/reviews/abc', 'GET'],
    ]) {
      expect(isAddressOnly(path, method), `${method} ${path}`).toBe(true)
    }
  })

  it('a public price list is a plain read with room for a school, not a money or AI call', () => {
    for (const path of ['/api/wallet/topup', '/api/sabiquiz/generate', '/api/advisor/pricing']) {
      expect(rateLimitFor(path, 'GET', 'address'), path).toEqual({
        config: RATE_LIMIT_SHARED_READ,
        bucket: 'read',
        needsIdentity: false,
      })
    }
    // The paid actions on the same paths keep their tight limits and need a person.
    expect(rateLimitFor('/api/wallet/topup', 'POST', 'person')).toEqual({
      config: RATE_LIMIT_STRICT,
      bucket: 'money',
      needsIdentity: true,
    })
    expect(rateLimitFor('/api/sabiquiz/generate', 'POST', 'person')).toEqual({
      config: RATE_LIMIT_AI,
      bucket: 'ai',
      needsIdentity: true,
    })
  })

  it('does not cover calls that act as the signed-in person', () => {
    for (const [path, method] of [
      ['/api/join/abc/accept', 'POST'],
      ['/api/join/team/abc/accept', 'POST'],
      ['/api/institution-applications', 'GET'],
      ['/api/institution-applications/abc', 'PATCH'],
      ['/api/billing/initialize', 'POST'],
      ['/api/wallet', 'GET'],
      ['/api/cohorts/join', 'POST'],
      ['/api/cohorts/join-by-slug', 'POST'],
      ['/api/auth/resolve-route', 'GET'],
      ['/api/advisor/cv', 'POST'],
      ['/api/wallet/topup', 'POST'],
      ['/api/sabiquiz/generate', 'POST'],
      ['/api/community/reviews/abc', 'DELETE'],
      ['/api/community/reviews', 'GET'],
    ]) {
      expect(isAddressOnly(path, method), `${method} ${path}`).toBe(false)
    }
  })

  it('includes every API method that never looks at who is signed in', () => {
    // A method with no signed-in check takes its permission from somewhere else,
    // so a session attached to the request must not buy it a second allowance.
    // This looks at each exported method on its own: a file can hold a public
    // GET next to a signed-in POST.
    const checksCaller =
      /authorization|requireUser|requireActiveUser|getRequestUser|requireInstitutionAdmin|requireSuperAdmin|requireAdmin|requireInstitutionRole|requireCohortAccess/i
    const missing: string[] = []
    let methods = 0
    for (const file of routeFiles()) {
      const text = source(file)
      const path = '/' + file.replace(/\/route\.ts$/, '').replace(/^app\//, '').replace(/\[[^\]]+\]/g, 'x')

      // Top-level pieces of the file: each starts at a function or const declaration in column 0.
      const starts = [...text.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+)\s*=)/gm)]
      const pieces = starts.map((m, i) => ({
        name: m[1] ?? m[2],
        exported: m[0].startsWith('export'),
        body: text.slice(m.index!, i + 1 < starts.length ? starts[i + 1].index! : text.length),
      }))
      // Helpers in the same file that themselves look at who is signed in, directly or through another helper.
      const helpers = new Set<string>()
      for (let pass = 0; pass < 3; pass++) {
        for (const piece of pieces) {
          if (piece.exported || helpers.has(piece.name)) continue
          const calls = [...helpers].some((name) => new RegExp(`\\b${name}\\(`).test(piece.body))
          if (checksCaller.test(piece.body) || calls) helpers.add(piece.name)
        }
      }
      for (const piece of pieces) {
        if (!piece.exported || !/^(GET|POST|PUT|PATCH|DELETE)$/.test(piece.name)) continue
        methods++
        const checks =
          checksCaller.test(piece.body) || [...helpers].some((name) => new RegExp(`\\b${name}\\(`).test(piece.body))
        if (!checks && !isAddressOnly(path, piece.name)) missing.push(`${piece.name} ${path}`)
      }
    }
    expect(methods).toBeGreaterThan(150)
    expect(missing).toEqual([])
  })
})

describe('deciding a request', () => {
  const person = (id: string) => async (): Promise<Caller> => ({ kind: 'person', key: `user:${id}` })
  const asAddress = (address: string) => async (): Promise<Caller> => ({ kind: 'address', key: `ip:${address}` })
  const asUnverified = (address: string) => async (): Promise<Caller> => ({ kind: 'unverified', key: `ip:${address}` })
  const run = (
    path: string,
    method: string,
    address: string,
    resolve: (h: Headers, scope: string) => Promise<Caller>,
    auth?: string
  ) => decideRequest(path, method, headersFor(address, auth), resolve)

  it('does not limit pages', async () => {
    expect(await run('/dashboard', 'GET', freshAddress(), person('p'))).toBeNull()
  })

  it('a class of 40 behind one address all get their dashboard; one pupil hammering is stopped alone', async () => {
    const address = freshAddress()
    const tag = `class-${address}`
    for (let pupil = 0; pupil < 40; pupil++) {
      for (let call = 0; call < 20; call++) {
        const verdict = await run('/api/learner/dashboard-data', 'GET', address, person(`${tag}-${pupil}`))
        expect(verdict?.allowed).toBe(true)
      }
    }
    const noisy = await Promise.all(
      Array.from({ length: 125 }, () => run('/api/learner/dashboard-data', 'GET', address, person(`${tag}-noisy`)))
    )
    expect(noisy.filter((v) => v?.allowed)).toHaveLength(120)
    expect((await run('/api/learner/dashboard-data', 'GET', address, person(`${tag}-0`)))?.allowed).toBe(true)
  })

  it('a class of 40 each submitting a quiz in the same minute all get through', async () => {
    const address = freshAddress()
    for (let pupil = 0; pupil < 40; pupil++) {
      expect((await run('/api/quizzes/grade', 'POST', address, person(`quiz-${address}-${pupil}`)))?.allowed).toBe(true)
    }
  })

  it('1,000 signed-out pupils opening the sign-in page from one address all get an answer', async () => {
    const address = freshAddress()
    const verdicts = await Promise.all(
      Array.from({ length: 1000 }, () => run('/api/auth/signup-check', 'POST', address, asAddress(address)))
    )
    expect(verdicts.filter((v) => v?.allowed)).toHaveLength(1000)
  })

  it('signed-out writes from one address stop at 30, as before', async () => {
    const address = freshAddress()
    const verdicts = await Promise.all(
      Array.from({ length: 33 }, () => run('/api/cohorts/join', 'POST', address, asAddress(address)))
    )
    expect(verdicts.filter((v) => v?.allowed)).toHaveLength(30)
  })

  it('never asks who the caller is for a call that is always counted by address', async () => {
    const resolve = vi.fn(person('someone'))
    const address = freshAddress()
    const mine = `Bearer ${token('valid-session')}`
    // Five password-reset tries, with a valid session attached to every one.
    const verdicts = await Promise.all(
      Array.from({ length: 12 }, () => run('/api/auth/verify-reset', 'POST', address, resolve, mine))
    )
    expect(resolve).not.toHaveBeenCalled()
    // Signing in buys nothing: five in total, exactly as without a session.
    expect(verdicts.filter((v) => v?.allowed)).toHaveLength(5)
    expect((await run('/api/auth/verify-reset', 'POST', address, asAddress(address)))?.allowed).toBe(false)
  })

  it('payment callbacks keep ten per address whoever is signed in', async () => {
    const resolve = vi.fn(person('payer'))
    const address = freshAddress()
    const verdicts = await Promise.all(
      Array.from({ length: 14 }, () => run('/api/billing/verify', 'GET', address, resolve, `Bearer ${token('p')}`))
    )
    expect(resolve).not.toHaveBeenCalled()
    expect(verdicts.filter((v) => v?.allowed)).toHaveLength(10)
  })

  it('refuses a write, an AI call or a money call whose token could not be checked, and counts nothing', async () => {
    const address = freshAddress()
    for (const [path, method, counter] of [
      ['/api/cohorts/join', 'POST', 'write'],
      ['/api/sabibot', 'POST', 'ai'],
      ['/api/wallet/topup', 'POST', 'money'],
    ]) {
      const verdict = await run(path, method, address, asUnverified(address))
      expect(verdict?.allowed, path).toBe(false)
      // Nothing was drawn from the address's allowance: that would be a second allowance for this person.
      expect(usedSoFar(`ip:${address}:${pathGroup(path)}:${counter}`), path).toBe(0)
    }
    // The counter names above are the real ones: a signed-out call does draw from them.
    await run('/api/sabibot', 'POST', address, asAddress(address))
    await run('/api/wallet/topup', 'POST', address, asAddress(address))
    expect(usedSoFar(`ip:${address}:/api/sabibot:ai`)).toBe(1)
    expect(usedSoFar(`ip:${address}:/api/wallet/topup:money`)).toBe(1)
    // The address's own signed-out allowance is intact.
    const signedOut = await Promise.all(
      Array.from({ length: 30 }, () => run('/api/cohorts/join', 'POST', address, asAddress(address)))
    )
    expect(signedOut.every((v) => v?.allowed)).toBe(true)
  })

  it('tells the caller which kind of call it is, and passes on when token checks are available again', async () => {
    const address = freshAddress()
    const scopes: string[] = []
    const retryAt = Date.now() + 42_000
    const outOfChecks = async (_h: Headers, scope: string): Promise<Caller> => {
      scopes.push(scope)
      return { kind: 'unverified', key: `ip:${address}`, retryAt }
    }
    const refused = await run('/api/sabibot', 'POST', address, outOfChecks)
    expect(refused).toEqual({ allowed: false, limit: RATE_LIMIT_AI.limit, resetAt: retryAt })
    await run('/api/quizzes/grade', 'POST', address, outOfChecks)
    await run('/api/wallet/topup', 'POST', address, outOfChecks)
    await run('/api/learner/dashboard-data', 'GET', address, outOfChecks)
    expect(scopes).toEqual(['ai', 'write', 'money', 'read'])
  })

  it('the sign-up page of 1,000 pupils with a valid class invite: every lookup it makes is answered', async () => {
    // What app/auth/register/page.tsx sends for an invite link: is sign-up open
    // for this invite, is it a team invite, and the class invite's details.
    const address = freshAddress()
    const invite = 'dKF0y_c8nBxLpQzM4N6vHjK2RwTsPvXy'
    const resolve = vi.fn(asAddress(address))
    for (let pupil = 0; pupil < 1000; pupil++) {
      const answers = await Promise.all([
        run('/api/auth/signup-check', 'POST', address, resolve),
        run(`/api/join/team/${invite}/preview`, 'GET', address, resolve),
        run(`/api/join/${invite}/preview`, 'GET', address, resolve),
      ])
      expect(answers.every((v) => v?.allowed)).toBe(true)
    }
    expect(resolve).not.toHaveBeenCalled()
  })

  it('a read sent with credentials that are definitely not a session keeps the old tight allowance', async () => {
    // The handler would ask the sign-in service about the worthless token every
    // time, so these do not get the 2,000 a school has for signed-out reads.
    const address = freshAddress()
    const worthless = async (): Promise<Caller> => ({ kind: 'address', key: `ip:${address}`, presented: true })
    const verdicts = []
    for (let i = 0; i < 35; i++) verdicts.push(await run('/api/auth/resolve-route', 'GET', address, worthless))
    expect(verdicts.filter((v) => v?.allowed)).toHaveLength(30)
    expect(verdicts[0]).toMatchObject({ allowed: true, limit: 30 })
    // Signed-out reads with nothing attached still have the school's allowance, on their own count.
    const plain = await run('/api/auth/resolve-route', 'GET', address, asAddress(address))
    expect(plain).toMatchObject({ allowed: true, limit: RATE_LIMIT_SHARED_READ.limit })
    // Writes are unchanged: thirty, on the signed-out write count.
    const write = await run('/api/cohorts/join', 'POST', address, worthless)
    expect(write).toMatchObject({ allowed: true, limit: 30 })
    expect(usedSoFar(`ip:${address}:/api/cohorts/join:write`)).toBe(1)
  })

  it('a read sent with a header the limiter declined to read (two tokens, or far too long) is held to thirty as well', async () => {
    const address = freshAddress()
    const declined = async (): Promise<Caller> => ({ kind: 'unverified', key: `ip:${address}`, held: true })
    const verdicts = []
    for (let i = 0; i < 35; i++) verdicts.push(await run('/api/auth/resolve-route', 'GET', address, declined))
    expect(verdicts.filter((v) => v?.allowed)).toHaveLength(30)
    // A write with such a header is refused outright, as for any token that was not checked.
    expect((await run('/api/cohorts/join', 'POST', address, declined))?.allowed).toBe(false)
    // A token that simply could not be checked right now still reads under the school's allowance.
    const unchecked = await run('/api/learner/dashboard-data', 'GET', address, asUnverified(address))
    expect(unchecked).toMatchObject({ allowed: true, limit: RATE_LIMIT_SHARED_READ.limit })
  })

  it('still serves reads when a token could not be checked', async () => {
    const address = freshAddress()
    expect((await run('/api/learner/dashboard-data', 'GET', address, asUnverified(address)))?.allowed).toBe(true)
  })

  it('if working out the caller throws: reads go on by address, a write carrying a token is refused', async () => {
    const broken = async (): Promise<Caller> => {
      throw new Error('boom')
    }
    const address = freshAddress()
    const mine = `Bearer ${token('throws')}`
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    // The read is served, on the tight allowance: nothing is known about this caller.
    expect(await run('/api/catalog', 'GET', address, broken, mine)).toMatchObject({ allowed: true, limit: 30 })
    expect((await run('/api/cohorts/join', 'POST', address, broken, mine))?.allowed).toBe(false)
    // No token at all: a plain signed-out write, counted by address.
    expect((await run('/api/cohorts/join', 'POST', address, broken))?.allowed).toBe(true)
    quiet.mockRestore()
  })
})

describe('wrong class codes', () => {
  type Options = { scope?: string; now?: () => number }
  const settle = (gate: ClassCodeGate, outcome: GuessOutcome) => {
    if (gate.verdict === 'check') gate.settle(outcome)
  }
  /** Send one code and report it wrong. Returns what the gate said. */
  const wrong = (headers: Headers, code: string, options?: Options) => {
    const gate = beginClassCodeCheck(headers, code, options)
    settle(gate, 'wrong')
    return gate.verdict
  }
  const right = (headers: Headers, code: string, options?: Options) => {
    const gate = beginClassCodeCheck(headers, code, options)
    settle(gate, 'right')
    return gate.verdict
  }
  const verdict = (headers: Headers, code: string, options?: Options) => beginClassCodeCheck(headers, code, options).verdict

  it('thirty different wrong class codes from one address, whoever sends them, then no more tries', () => {
    const headers = headersFor(freshAddress())
    for (let i = 0; i < 30; i++) expect(wrong(headers, `WRONG${i}`)).toBe('check')
    expect(verdict(headers, 'ANOTHER1')).toBe('refused')
    expect(wrongClassCodesSoFar(headers)).toBe(30)
    // Another address is not affected.
    expect(verdict(headersFor(freshAddress()), 'ANOTHER1')).toBe('check')
  })

  it('a right answer costs nothing, and neither does a database that could not answer', () => {
    const headers = headersFor(freshAddress())
    for (let i = 0; i < 500; i++) {
      const gate = beginClassCodeCheck(headers, i % 2 ? 'K3P9XMQ7' : `OUTAGE${i}`)
      expect(gate.verdict).toBe('check')
      settle(gate, i % 2 ? 'right' : 'unknown')
    }
    expect(wrongClassCodesSoFar(headers)).toBe(0)
  })

  it('thirty pupils copying the same typo from the board are one wrong try, and the corrected code works at once', () => {
    const headers = headersFor(freshAddress())
    // All at the same moment: they share one place and one count.
    const together = Array.from({ length: 30 }, (_, i) => beginClassCodeCheck(headers, i % 2 ? 'K3P9XMQ1' : ' k3p9xmq1 '))
    expect(together.every((g) => g.verdict === 'check')).toBe(true)
    together.forEach((g) => settle(g, 'wrong'))
    expect(wrongClassCodesSoFar(headers)).toBe(1)
    // And one after another: it is already known to be wrong, so it is answered without another lookup.
    for (let i = 0; i < 30; i++) expect(verdict(headers, 'K3P9XMQ1')).toBe('wrong')
    expect(wrongClassCodesSoFar(headers)).toBe(1)
    // The teacher corrects it: the right code goes straight through, for everyone.
    const corrected = Array.from({ length: 30 }, () => beginClassCodeCheck(headers, 'K3P9XMQ7'))
    expect(corrected.every((g) => g.verdict === 'check')).toBe(true)
    corrected.forEach((g) => settle(g, 'right'))
    // 29 more different wrong codes are still available before the limit.
    for (let i = 0; i < 29; i++) expect(wrong(headers, `OTHER${i}`)).toBe('check')
    expect(verdict(headers, 'ONEMORE')).toBe('refused')
  })

  it('once thirty different wrong codes are on the count, every code gets the same refusal, whatever is known about it', () => {
    const headers = headersFor(freshAddress())
    // A code this address got right a moment ago, and thirty different mistakes.
    expect(right(headers, 'K3P9XMQ7', { scope: 'jss-1a' })).toBe('check')
    for (let i = 0; i < 30; i++) expect(wrong(headers, `MISTAKE${i}`, { scope: i % 2 ? 'jss-1a' : undefined })).toBe('check')
    // Right before, wrong before, or never seen: nobody at the address can tell which from the answer.
    expect(verdict(headers, 'K3P9XMQ7', { scope: 'jss-1a' })).toBe('refused')
    expect(verdict(headers, 'MISTAKE1', { scope: 'jss-1a' })).toBe('refused')
    expect(verdict(headers, 'MISTAKE0')).toBe('refused')
    expect(verdict(headers, 'NEVERSEEN', { scope: 'jss-1a' })).toBe('refused')
    expect(wrongClassCodesSoFar(headers)).toBe(30)
  })

  it('a code that was right and is then wrong (the teacher changed it) is counted like any other, and never past thirty', () => {
    const headers = headersFor(freshAddress())
    expect(right(headers, 'OLDCODE1')).toBe('check')
    for (let i = 0; i < 30; i++) wrong(headers, `FILLER${i}`)
    // The count is full, so the changed code is not even compared: it cannot become a thirty-first wrong code.
    expect(verdict(headers, 'OLDCODE1')).toBe('refused')
    expect(wrongClassCodesSoFar(headers)).toBe(30)

    const other = headersFor(freshAddress())
    expect(right(other, 'OLDCODE1')).toBe('check')
    expect(wrong(other, 'OLDCODE1')).toBe('check')
    expect(wrongClassCodesSoFar(other)).toBe(1)
    expect(verdict(other, 'OLDCODE1')).toBe('wrong')
  })

  it('two lookups of the same code that overlap and disagree: the wrong answer stays on the count', () => {
    const headers = headersFor(freshAddress())
    for (let i = 0; i < 29; i++) wrong(headers, `EARLY${i}`)
    const older = beginClassCodeCheck(headers, 'CHANGING')
    const newer = beginClassCodeCheck(headers, 'CHANGING')
    // The newer lookup answers first, wrong. Then the older one answers right (the code was changed in between).
    settle(newer, 'wrong')
    expect(wrongClassCodesSoFar(headers)).toBe(30)
    // While the older lookup of that code is still out, the count is full: the code is refused like any other.
    expect(verdict(headers, 'CHANGING')).toBe('refused')
    expect(verdict(headers, 'ANOTHER')).toBe('refused')
    settle(older, 'right')
    expect(wrongClassCodesSoFar(headers)).toBe(30)
    expect(verdict(headers, 'CHANGING')).toBe('refused')
    expect(verdict(headers, 'ANOTHER')).toBe('refused')

    // Below a full count the same holds: once one lookup says wrong, a lookup still out does not buy another.
    const fresh = headersFor(freshAddress())
    const first = beginClassCodeCheck(fresh, 'CHANGING')
    const second = beginClassCodeCheck(fresh, 'CHANGING')
    settle(second, 'wrong')
    expect(verdict(fresh, 'CHANGING')).toBe('wrong')
    settle(first, 'unknown')
    expect(verdict(fresh, 'CHANGING')).toBe('wrong')
    expect(wrongClassCodesSoFar(fresh)).toBe(1)
  })

  it('the same text tried against two classes is two guesses', () => {
    const headers = headersFor(freshAddress())
    wrong(headers, 'SAMETEXT', { scope: 'cohort-a' })
    wrong(headers, 'SAMETEXT', { scope: 'cohort-b' })
    wrong(headers, 'SAMETEXT')
    expect(wrongClassCodesSoFar(headers)).toBe(3)
  })

  it('across a minute boundary, sending the same wrong codes again buys nothing', () => {
    const headers = headersFor(freshAddress())
    let clock = Date.now()
    const now = () => clock
    for (let i = 0; i < 30; i++) expect(wrong(headers, `ROUND${i}`, { now })).toBe('check')
    // At second 59 the same thirty are sent again: no lookups, the same refusal as anything else,
    // and nothing about the minute changes.
    clock += 59_000
    for (let i = 0; i < 30; i++) expect(verdict(headers, `ROUND${i}`, { now })).toBe('refused')
    expect(verdict(headers, 'DIFFERENT', { now })).toBe('refused')
    // At second 61 the first minute's thirty have run out, and that is all: thirty more, not sixty.
    clock += 2_000
    expect(wrongClassCodesSoFar(headers, now)).toBe(0)
    const next = Array.from({ length: 40 }, (_, i) => wrong(headers, `NEXT${i}`, { now }))
    expect(next.filter((v) => v === 'check')).toHaveLength(30)
  })

  it('sixty different guesses sent at the same moment: thirty get a look, before any answer is in', () => {
    const headers = headersFor(freshAddress())
    const guesses = Array.from({ length: 60 }, (_, i) => beginClassCodeCheck(headers, `GUESS${i}`))
    // Nothing has been settled yet: the limit holds on tries in progress, not only on finished ones.
    expect(guesses.filter((g) => g.verdict === 'check')).toHaveLength(30)
    expect(guesses.filter((g) => g.verdict === 'refused')).toHaveLength(30)
    guesses.forEach((g) => settle(g, 'wrong'))
    expect(verdict(headers, 'GUESS99')).toBe('refused')
  })

  it('a class of 1,000 sending the same right code at the same moment is one try, and all get through', () => {
    const headers = headersFor(freshAddress())
    // 29 wrong tries are already on the count.
    for (let i = 0; i < 29; i++) wrong(headers, `EARLIER${i}`)
    const guesses = Array.from({ length: 1000 }, (_, i) => beginClassCodeCheck(headers, i % 2 ? 'k3p9xmq7' : ' K3P9XMQ7 '))
    expect(guesses.every((g) => g.verdict === 'check')).toBe(true)
    guesses.forEach((g) => settle(g, 'right'))
    // The place is given back: one more different code may still be tried.
    expect(verdict(headers, 'DIFFERENT')).toBe('check')
  })

  it('slow lookups do not reopen the door: places are held well past the point a lookup is cancelled', () => {
    const headers = headersFor(freshAddress())
    let clock = Date.now()
    const now = () => clock
    const stuck = Array.from({ length: 30 }, (_, i) => beginClassCodeCheck(headers, `STUCK${i}`, { now }))
    expect(stuck.every((g) => g.verdict === 'check')).toBe(true)
    // Half a minute on, with every lookup still unanswered, nothing more is let in.
    clock += 31_000
    expect(verdict(headers, 'LATER', { now })).toBe('refused')
    // A route cancels its lookup long before a place could run out.
    expect(CLASS_CODE_LOOKUP_DEADLINE_MS).toBeLessThan(31_000)
    expect(source('app/api/cohorts/join/route.ts')).toContain('.abortSignal(AbortSignal.timeout(CLASS_CODE_LOOKUP_DEADLINE_MS))')
    // When the answers do come in, they are all counted.
    stuck.forEach((g) => settle(g, 'wrong'))
    expect(wrongClassCodesSoFar(headers, now)).toBe(30)
  })

  it('a place is held from the latest request for a code, not the first', () => {
    const headers = headersFor(freshAddress())
    let clock = Date.now()
    const now = () => clock
    beginClassCodeCheck(headers, 'SHARED', { now })
    clock += 50_000
    // A second request for the same code, and 29 other codes, all still unanswered.
    beginClassCodeCheck(headers, 'SHARED', { now })
    for (let i = 0; i < 29; i++) beginClassCodeCheck(headers, `PENDING${i}`, { now })
    // 65 seconds after the first request, 15 after the second: the shared place is still held.
    clock += 15_000
    expect(verdict(headers, 'NOROOM', { now })).toBe('refused')
  })

  it('settling twice counts once; a try that never reports back gives its place up after a minute', () => {
    const headers = headersFor(freshAddress())
    const guess = beginClassCodeCheck(headers, 'ONCE')
    settle(guess, 'wrong')
    settle(guess, 'wrong')
    expect(wrongClassCodesSoFar(headers)).toBe(1)

    const other = headersFor(freshAddress())
    let clock = Date.now()
    const now = () => clock
    for (let i = 0; i < 30; i++) beginClassCodeCheck(other, `LOST${i}`, { now })
    expect(verdict(other, 'NEXT', { now })).toBe('refused')
    clock += 61_000
    expect(verdict(other, 'NEXT', { now })).toBe('check')
  })

  it('a try that reports back late does not take the place of a newer try for the same code, whatever it reports', () => {
    for (const lateAnswer of ['unknown', 'right', 'wrong'] as const) {
      const headers = headersFor(freshAddress())
      let clock = Date.now()
      const now = () => clock
      const old = beginClassCodeCheck(headers, 'SLOWCODE', { now })
      clock += 61_000
      // The old place has run out. A new try for the same code, and 29 others, fill every place.
      const newer = beginClassCodeCheck(headers, 'SLOWCODE', { now })
      const others = Array.from({ length: 29 }, (_, i) => beginClassCodeCheck(headers, `FILL${i}`, { now }))
      expect(newer.verdict, lateAnswer).toBe('check')
      expect(others.every((g) => g.verdict === 'check')).toBe(true)
      expect(verdict(headers, 'NOROOM', { now })).toBe('refused')

      // The old try finally reports back.
      settle(old, lateAnswer)
      expect(wrongClassCodesSoFar(headers, now), lateAnswer).toBe(lateAnswer === 'wrong' ? 1 : 0)
      // The newer try for the same code still holds its place: thirty places are still in use.
      expect(verdict(headers, 'NOROOM', { now }), lateAnswer).toBe('refused')

      // Once the newer try and the others answer (all right), places are free again.
      settle(newer, 'right')
      others.forEach((g) => settle(g, 'right'))
      expect(verdict(headers, 'ROOMNOW', { now }), lateAnswer).toBe('check')
    }
  })

  it('text that cannot be a code is answered "wrong" without a lookup, and nothing of it is kept', () => {
    const headers = headersFor(freshAddress())
    for (const impossible of ['', '   ', 'A'.repeat(MAX_CLASS_CODE_LENGTH + 1), 'B'.repeat(1_000_000)]) {
      expect(verdict(headers, impossible)).toBe('wrong')
    }
    expect(wrongClassCodesSoFar(headers)).toBe(0)
    // The longest text a code can be is still checked.
    expect(wrong(headers, 'C'.repeat(MAX_CLASS_CODE_LENGTH))).toBe('check')
    expect(wrongClassCodesSoFar(headers)).toBe(1)
    expect(source('supabase/schema/schema_snapshot.sql')).toContain(`access_code character varying(${MAX_CLASS_CODE_LENGTH})`)
  })

  it('records of addresses that have gone quiet are cleared within a couple of minutes, however little traffic there is', () => {
    // An hour ahead of every other test, so only this test's records are in play.
    let clock = Date.now() + 60 * 60_000
    const now = () => clock
    const quiet = headersFor(freshAddress())
    wrong(quiet, 'ONETYPO', { now })
    expect(addressesWithGuesses()).toBe(1)
    // Two minutes later a single request from somewhere else is enough to clear it.
    clock += 2 * 60_000
    const elsewhere = beginClassCodeCheck(headersFor(freshAddress()), 'ANYCODE', { now })
    settle(elsewhere, 'unknown')
    expect(addressesWithGuesses()).toBe(0)
  })

  it('every route that checks a class code takes a place first and reports what happened', () => {
    for (const path of [
      'app/api/cohorts/join/route.ts',
      'app/api/cohorts/join-by-slug/route.ts',
      'app/api/cohorts/[id]/join/route.ts',
    ]) {
      const text = source(path)
      const begin = text.indexOf('beginClassCodeCheck(request.headers')
      expect(begin, path).toBeGreaterThan(-1)
      expect(text.indexOf('guess.settle(', begin), path).toBeGreaterThan(begin)
      // "Too many tries" is answered before anything is compared: otherwise every guess would still get an answer.
      const refusal = text.indexOf("guess.verdict === 'refused'", begin)
      expect(refusal, path).toBeGreaterThan(begin)
      expect(refusal, path).toBeLessThan(text.indexOf('guess.settle(', begin))
    }
  })

  it('invite lookups are not counted as guesses anywhere', () => {
    for (const path of [
      'app/api/join/[token]/preview/route.ts',
      'app/api/join/team/[token]/preview/route.ts',
      'app/api/join/team/[token]/register/route.ts',
      'app/api/join/[token]/accept/route.ts',
      'app/api/join/team/[token]/accept/route.ts',
      'app/api/auth/signup-check/route.ts',
    ]) {
      expect(source(path), path).not.toMatch(/WrongGuess|beginClassCodeCheck\(/)
    }
    // Because an invite token cannot be guessed: 24 random bytes.
    expect(source('lib/crypto.ts')).toContain("randomBytes(24).toString('base64url')")
    expect(source('app/api/institutions/[id]/invites/route.ts')).toContain("randomBytes(24).toString('base64url')")
  })

  it('isRateLimited does not count as a use', () => {
    const key = `peek-${freshAddress()}`
    const config = { limit: 2, windowSeconds: 60 }
    for (let i = 0; i < 10; i++) expect(isRateLimited(key, config)).toBe(false)
    rateLimit(key, config)
    expect(isRateLimited(key, config)).toBe(false)
    rateLimit(key, config)
    expect(isRateLimited(key, config)).toBe(true)
  })
})

describe('the routes themselves', () => {
  const joinByCode = async (address: string, code: string) => {
    const { POST } = await import('@/app/api/cohorts/join/route')
    return POST(
      new NextRequest('https://www.sabitek.app/api/cohorts/join', {
        method: 'POST',
        headers: { ...Object.fromEntries(signedIn(address, token('joiner'))), 'content-type': 'application/json' },
        body: JSON.stringify({ access_code: code }),
      })
    )
  }

  beforeEach(() => {
    db.cohortLookups = 0
    db.cohortLookup = () => Promise.resolve({ data: null, error: null })
  })

  it('sixty wrong class codes sent together: thirty reach the database, the rest are refused at once', async () => {
    const address = freshAddress()
    const lookups: Array<ReturnType<typeof deferred<{ data: unknown; error: unknown }>>> = []
    db.cohortLookup = () => {
      const d = deferred<{ data: unknown; error: unknown }>()
      lookups.push(d)
      return d.promise
    }
    const answers = Array.from({ length: 60 }, (_, i) => joinByCode(address, `WRONG${String(i).padStart(3, '0')}`))
    // The thirty refusals arrive while every database lookup is still unanswered.
    await until(() => lookups.length === 30)
    const early = await Promise.all(answers.slice(30).map((a) => a.then((r) => r.status)))
    expect(early.every((status) => status === 429)).toBe(true)
    expect(db.cohortLookups).toBe(30)

    lookups.forEach((d) => d.resolve({ data: null, error: null }))
    const late = await Promise.all(answers.slice(0, 30).map((a) => a.then((r) => r.status)))
    expect(late.every((status) => status === 400)).toBe(true)
    // The allowance is now used up for this address.
    expect((await joinByCode(address, 'ONEMORE1')).status).toBe(429)
    expect(db.cohortLookups).toBe(30)
  })

  it('a database that cannot answer is not a wrong code: nothing is counted and the pupil is told to retry', async () => {
    const address = freshAddress()
    db.cohortLookup = () => Promise.resolve({ data: null, error: { message: 'connection lost' } })
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (let i = 0; i < 40; i++) expect((await joinByCode(address, `OUTAGE${i}`)).status).toBe(500)
    quiet.mockRestore()
    expect(wrongClassCodesSoFar(headersFor(address))).toBe(0)
    // When the database is back, the school still has all its tries.
    db.cohortLookup = () => Promise.resolve({ data: null, error: null })
    expect((await joinByCode(address, 'WRONG001')).status).toBe(400)
  })

  it('two classes with the same code: nobody is put in either, and it is not a wrong guess', async () => {
    const address = freshAddress()
    // What the database answers when more than one row matches a single-row lookup.
    db.cohortLookup = () =>
      Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } })
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await joinByCode(address, 'SHARED01')
    quiet.mockRestore()
    expect(res.status).toBe(409)
    expect(JSON.stringify(await res.json())).toContain('more than one class')
    expect(wrongClassCodesSoFar(headersFor(address))).toBe(0)
    // The lookup must be able to see that there are two: it may not ask for just the first,
    // however the query is put together. And it carries its deadline.
    expect(db.cohortLookupSteps).not.toContain('limit')
    expect(db.cohortLookupSteps).toEqual(['select', 'eq', 'abortSignal'])
  })

  it('joining from a class page: a blank never opens a class whose code was not saved, and odd input holds no place', async () => {
    const { POST } = await import('@/app/api/cohorts/join-by-slug/route')
    const address = freshAddress()
    const cohort = {
      id: 'cohort-slug-test',
      name: 'JSS 1A',
      status: 'active',
      enrollment_mode: 'access_code',
      access_code: null as string | null,
      access_code_expires_at: null,
      seat_limit: null,
      enrollment_start_date: null,
      enrollment_end_date: null,
      allow_late_enrollment: false,
      start_date: null,
      default_sponsorship: 'institution_sponsored',
      send_welcome_email: false,
      program_id: 'p',
      programs: null,
    }
    db.cohortLookup = () => Promise.resolve({ data: cohort, error: null })
    const join = async (access_code: unknown) =>
      POST(
        new NextRequest('https://www.sabitek.app/api/cohorts/join-by-slug', {
          method: 'POST',
          headers: { ...Object.fromEntries(signedIn(address, token('slug-joiner'))), 'content-type': 'application/json' },
          body: JSON.stringify({ slug: 'jss-1a', access_code }),
        })
      )

    // No code was ever saved for this class. On the live site a blank used to match it.
    for (const blank of ['', ' ', '   \t ', undefined, null]) {
      const res = await join(blank)
      expect(res.status, JSON.stringify(blank)).toBe(400)
      expect(JSON.stringify(await res.json())).toContain('no access code yet')
    }

    cohort.access_code = 'K3P9XMQ7'
    // Global join: spaces alone are not a code either.
    const lookupsBefore = db.cohortLookups
    expect((await joinByCode(address, '   ')).status).toBe(400)
    expect(db.cohortLookups).toBe(lookupsBefore)

    // Not text at all: refused before a place is taken, and nothing is left held.
    for (const odd of [12345, true, { code: 'K3P9XMQ7' }, ['K3P9XMQ7'], '  ']) {
      expect((await join(odd)).status, JSON.stringify(odd)).toBe(400)
    }
    expect(wrongClassCodesSoFar(headersFor(address))).toBe(0)
    // A real wrong code is one wrong try, against this class.
    expect((await join('WRONG123')).status).toBe(400)
    expect(wrongClassCodesSoFar(headersFor(address))).toBe(1)
    // The class page compares the way the gate remembers: capitals and spaces do not make a different code.
    expect(source('app/api/cohorts/join-by-slug/route.ts')).toContain('normalizeClassCode(typed) === normalizeClassCode(configured)')
    expect(source('app/api/cohorts/[id]/join/route.ts')).toContain(
      'normalizeClassCode(cohort.access_code) === normalizeClassCode(input.access_code)'
    )
    // The same wrong code again is the same answer, still one wrong try.
    expect((await join('wrong123 ')).status).toBe(400)
    expect(wrongClassCodesSoFar(headersFor(address))).toBe(1)
    // A megabyte of text is not a code: refused, and none of it is kept.
    expect((await join('X'.repeat(1_000_000))).status).toBe(400)
    expect(wrongClassCodesSoFar(headersFor(address))).toBe(1)
    // Thirty different ones use the allowance up; the thirty-first is refused before it is compared,
    // even though it is the right code: nobody at this address has got it right yet.
    for (let i = 0; i < 29; i++) expect((await join(`WRONG${i}`)).status).toBe(400)
    expect((await join('K3P9XMQ7')).status).toBe(429)
  })

  it('the sign-up page\'s own lookups, 1,000 times from one school, through the routes\' own counters too', async () => {
    const signupCheck = (await import('@/app/api/auth/signup-check/route')).POST
    const classPreview = (await import('@/app/api/join/[token]/preview/route')).GET
    const address = freshAddress()
    const invite = 'dKF0y_c8nBxLpQzM4N6vHjK2RwTsPvXy'
    const statuses = new Set<number>()
    const previews = new Set<number>()
    for (let i = 0; i < 1000; i++) {
      const check = await signupCheck(
        new NextRequest('https://www.sabitek.app/api/auth/signup-check', {
          method: 'POST',
          headers: { ...Object.fromEntries(headersFor(address)), 'content-type': 'application/json' },
          body: JSON.stringify({ invite_token: invite }),
        })
      )
      const preview = await classPreview(
        new NextRequest(`https://www.sabitek.app/api/join/${invite}/preview`, { headers: headersFor(address) }),
        { params: Promise.resolve({ token: invite }) }
      )
      statuses.add(check.status)
      previews.add(preview.status)
      expect(await check.json()).toMatchObject({ allowed: true })
    }
    // Every one of the thousand is answered: "yes, this invite opens sign-up", and (the pretend
    // database holding no invites) "not found" for its details. Never "too many", never an error.
    expect([...statuses]).toEqual([200])
    expect([...previews]).toEqual([404])
  })

  it('a team-invite lookup for a link that is a class invite answers "not found" every time, never "too many"', async () => {
    // The sign-up page asks this for every invite link. For a class invite the
    // answer is "not a team invite", 1,000 times over from one school.
    const { GET } = await import('@/app/api/join/team/[token]/preview/route')
    const address = freshAddress()
    const statuses = new Set<number>()
    for (let i = 0; i < 1000; i++) {
      const res = await GET(
        new NextRequest('https://www.sabitek.app/api/join/team/dKF0y_c8nBxLpQzM4N6vHjK2RwTsPvXy/preview', {
          headers: headersFor(address),
        }),
        { params: Promise.resolve({ token: 'dKF0y_c8nBxLpQzM4N6vHjK2RwTsPvXy' }) }
      )
      statuses.add(res.status)
    }
    expect([...statuses]).toEqual([404])
  })
})

// ── The middleware itself, with the sign-in service replaced ──

const verifyMock = vi.hoisted(() => ({
  verify: vi.fn<(token: string) => Promise<string | null>>(),
  /** How many requests have started waiting for a check, so a test can wait for them to be waiting. */
  waiting: 0,
}))

vi.mock('@/lib/request-identity.server', async () => {
  const identity = await vi.importActual<typeof import('@/lib/request-identity')>('@/lib/request-identity')
  return {
    callers: identity.createCallerResolver({
      verifyToken: (t: string) => verifyMock.verify(t),
      wait: (ms: number) => {
        verifyMock.waiting++
        let timer: ReturnType<typeof setTimeout> | undefined
        const done = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms)
        })
        return { done, cancel: () => clearTimeout(timer) }
      },
    }),
  }
})
vi.mock('@/lib/route-access.server', () => ({ loadAreaFacts: vi.fn(async () => null) }))

describe('the middleware', () => {
  beforeEach(() => {
    verifyMock.verify.mockReset()
  })

  it('a counter can be read without being counted', () => {
    const key = `window-${freshAddress()}`
    expect(windowOf(key)).toBeNull()
    const first = rateLimit(key, { limit: 5, windowSeconds: 60 })
    rateLimit(key, { limit: 5, windowSeconds: 60 })
    expect(windowOf(key)).toEqual({ count: 2, resetAt: first.resetAt })
    expect(windowOf(key)).toEqual({ count: 2, resetAt: first.resetAt })
  })

  it('a flood of invented tokens at one endpoint: the sign-in service is asked a hundred times, not once per request', async () => {
    verifyMock.verify.mockResolvedValue(null)
    const address = freshAddress()
    const statuses: number[] = []
    for (let i = 0; i < 400; i++) {
      const authorization = `Bearer ${token(`mw-pour-${i}`)}`
      statuses.push((await call('/api/auth/resolve-route', { address, authorization })).status)
    }
    // Thirty reach the handler (the old limiter let five through here, thirty on most endpoints). The rest are refused.
    expect(statuses.filter((status) => status === 200)).toHaveLength(30)
    expect(statuses.filter((status) => status === 429)).toHaveLength(370)
    // And after the hundredth refused token, the sign-in service is not asked again this minute.
    expect(verifyMock.verify).toHaveBeenCalledTimes(VERIFY_BUDGET.limit)
    // Another endpoint, same address, same flood: its reads are refused too once its thirty are used,
    // without one more call to the sign-in service.
    const elsewhere: number[] = []
    for (let i = 0; i < 40; i++) {
      const res = await call('/api/learner/dashboard-data', { address, authorization: `Bearer ${token(`mw-pour-b-${i}`)}` })
      elsewhere.push(res.status)
    }
    expect(elsewhere.slice(0, 30).every((status) => status === 200)).toBe(true)
    expect(elsewhere.slice(30)).toEqual(Array(10).fill(429))
    expect(verifyMock.verify).toHaveBeenCalledTimes(VERIFY_BUDGET.limit)
  })

  it('the same flood sent all at once, before any answer is in: every answer is counted, and then it stops', async () => {
    const answers: Array<ReturnType<typeof deferred<string | null>>> = []
    verifyMock.verify.mockImplementation(() => {
      const d = deferred<string | null>()
      answers.push(d)
      return d.promise
    })
    const address = freshAddress()
    const sent = Array.from({ length: 300 }, (_, i) =>
      call('/api/quizzes/grade', { method: 'POST', address, authorization: `Bearer ${token(`mw-burst-${i}`)}` })
    )
    await until(() => answers.length === 300)
    // All 300 were asked about: nothing had been refused yet when they arrived.
    answers.forEach((d) => d.resolve(null))
    await Promise.all(sent)
    expect(usedSoFar(`verify-refused:write:${address}`)).toBe(300)
    // From here on nothing more is asked this minute, however many more arrive.
    for (let i = 0; i < 50; i++) {
      await call('/api/quizzes/grade', { method: 'POST', address, authorization: `Bearer ${token(`mw-burst-more-${i}`)}` })
    }
    expect(verifyMock.verify).toHaveBeenCalledTimes(300)
  })

  it('a sign-in service that answers "too many requests": fifty tries, then reads from that address are held to thirty until it recovers', async () => {
    verifyMock.verify.mockRejectedValue(Object.assign(new Error('over_request_rate_limit'), { status: 429 }))
    const address = freshAddress()
    const statuses: number[] = []
    for (let i = 0; i < 120; i++) {
      const authorization = `Bearer ${token(`mw-degraded-${i}`)}`
      statuses.push((await call('/api/learner/dashboard-data', { address, authorization })).status)
    }
    // Fifty were tried. The first 49 were served under the school's allowance; with the fiftieth the
    // limiter stops asking and holds what it cannot check: thirty held reads are served, then none.
    expect(verifyMock.verify).toHaveBeenCalledTimes(VERIFY_UNANSWERED.limit)
    expect(statuses.slice(0, 79).every((status) => status === 200)).toBe(true)
    expect(statuses.slice(79)).toEqual(Array(41).fill(429))
    // The refused reads are told to come back when checking resumes (fifteen seconds at most), not in a minute.
    const refusedRead = await call('/api/learner/dashboard-data', { address, authorization: `Bearer ${token('mw-degraded-r')}` })
    expect(refusedRead.status).toBe(429)
    expect(Number(refusedRead.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(Number(refusedRead.headers.get('Retry-After'))).toBeLessThanOrEqual(VERIFY_UNANSWERED.windowSeconds)

    // Writes have their own count of unanswered checks. Use it up the same way.
    verifyMock.verify.mockClear()
    for (let i = 0; i < VERIFY_UNANSWERED.limit; i++) {
      const res = await call('/api/cohorts/join', { method: 'POST', address, authorization: `Bearer ${token(`mw-degraded-w-${i}`)}` })
      expect(res.status).toBe(429)
    }
    expect(verifyMock.verify).toHaveBeenCalledTimes(VERIFY_UNANSWERED.limit)
    // The next write starts no check at all, and is told to retry when the pause ends.
    const write = await call('/api/cohorts/join', { method: 'POST', address, authorization: `Bearer ${token('mw-degraded-w-next')}` })
    expect(write.status).toBe(429)
    expect(verifyMock.verify).toHaveBeenCalledTimes(VERIFY_UNANSWERED.limit)
    expect(Number(write.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(Number(write.headers.get('Retry-After'))).toBeLessThanOrEqual(VERIFY_UNANSWERED.windowSeconds)
  })

  it('a pupil confirmed before the sign-in service went quiet carries on working through it', async () => {
    const address = freshAddress()
    const authorization = `Bearer ${token('mw-known-pupil', EXP)}`
    verifyMock.verify.mockResolvedValue('mw-known-pupil')
    expect((await call('/api/learner/dashboard-data', { address, authorization })).status).toBe(200)
    // Now it answers nothing, and the address runs through its unanswered checks on both kinds of call.
    verifyMock.verify.mockRejectedValue(new Error('down'))
    for (let i = 0; i < VERIFY_UNANSWERED.limit; i++) {
      await call('/api/learner/dashboard-data', { address, authorization: `Bearer ${token(`mw-quiet-r-${i}`)}` })
      await call('/api/quizzes/grade', { method: 'POST', address, authorization: `Bearer ${token(`mw-quiet-w-${i}`)}` })
    }
    verifyMock.verify.mockClear()
    // The known pupil is not asked about again, and reads and writes as themselves.
    const read = await call('/api/learner/dashboard-data', { address, authorization })
    const write = await call('/api/quizzes/grade', { method: 'POST', address, authorization })
    expect([read.status, write.status]).toEqual([200, 200])
    expect(read.headers.get('X-RateLimit-Limit')).toBe('120')
    expect(verifyMock.verify).not.toHaveBeenCalled()
  })

  it('a read that joins a check started by another kind of call stays held when that check gives no answer', async () => {
    const address = freshAddress()
    // Reads from this address are being held (the sign-in service has not been answering), and their thirty are used.
    verifyMock.verify.mockRejectedValue(new Error('down'))
    for (let i = 0; i < VERIFY_UNANSWERED.limit + 30; i++) {
      await call('/api/learner/dashboard-data', { address, authorization: `Bearer ${token(`mw-join-fill-${i}`)}` })
    }
    const next = `Bearer ${token('mw-join-next')}`
    expect((await call('/api/learner/dashboard-data', { address, authorization: next })).status).toBe(429)

    // A write starts checking a token; reads carrying the same token join that check.
    const check = deferred<string | null>()
    verifyMock.verify.mockImplementation(() => check.promise)
    const sharedToken = token('mw-join-shared', EXP)
    const shared = `Bearer ${sharedToken}`
    const waitingBefore = verifyMock.waiting
    const callsBefore = verifyMock.verify.mock.calls.length
    const write = call('/api/cohorts/join', { method: 'POST', address, authorization: shared })
    const joined = Array.from({ length: 5 }, () => call('/api/learner/dashboard-data', { address, authorization: shared }))
    // All six are waiting on the one check before it gives its answer: the reads really did join it.
    await until(() => verifyMock.waiting - waitingBefore === 6)
    expect(verifyMock.verify.mock.calls.slice(callsBefore).map(([t]) => t)).toEqual([sharedToken])
    check.reject(new Error('still down'))
    // None of the joined reads slips through on the school's 2,000: they are held like every other read here.
    expect((await Promise.all(joined)).map((res) => res.status)).toEqual([429, 429, 429, 429, 429])
    expect((await write).status).toBe(429)
  })

  it('a header carrying two tokens: reads stop at thirty, a write is refused, and the sign-in service is never asked', async () => {
    const address = freshAddress()
    const authorization = `Bearer ${token('mw-two-a')} ${token('mw-two-b')}`
    const statuses: number[] = []
    for (let i = 0; i < 33; i++) statuses.push((await call('/api/auth/resolve-route', { address, authorization })).status)
    expect(statuses.filter((status) => status === 200)).toHaveLength(30)
    expect(statuses.slice(30)).toEqual([429, 429, 429])
    expect((await call('/api/quizzes/grade', { method: 'POST', address, authorization })).status).toBe(429)
    expect(verifyMock.verify).not.toHaveBeenCalled()
  })

  it('reads sent with invented, expired or meaningless credentials stop at thirty, where a school signed out has 2,000', async () => {
    verifyMock.verify.mockResolvedValue(null)
    const address = freshAddress()
    const longAgo = Math.floor(Date.now() / 1000) - 3600
    const statuses: number[] = []
    for (let i = 0; i < 36; i++) {
      const authorization =
        i % 3 === 0 ? `Bearer ${token(`mw-invented-${i}`)}` : i % 3 === 1 ? `Bearer ${token('mw-old', longAgo)}` : 'Bearer not-a-token'
      statuses.push((await call('/api/auth/resolve-route', { address, authorization })).status)
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(30)
    expect(statuses.slice(30)).toEqual([429, 429, 429, 429, 429, 429])
    // Only the invented ones were worth asking the sign-in service about.
    expect(verifyMock.verify).toHaveBeenCalledTimes(12)
    // A pupil with nothing attached (the sign-in page) is not affected.
    const plain = await call('/api/auth/resolve-route', { address })
    expect(plain.status).toBe(200)
    expect(plain.headers.get('X-RateLimit-Limit')).toBe('2000')
  })

  const call = async (path: string, init: { method?: string; address: string; authorization?: string }) => {
    const { middleware } = await import('@/middleware')
    return middleware(
      new NextRequest(`https://www.sabitek.app${path}`, {
        method: init.method ?? 'GET',
        headers: headersFor(init.address, init.authorization),
      })
    )
  }

  it('answers a signed-in read with the person allowance in its headers', async () => {
    verifyMock.verify.mockResolvedValue('mw-user-1')
    const response = await call('/api/learner/dashboard-data', {
      address: freshAddress(),
      authorization: `Bearer ${token('mw-1')}`,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('X-RateLimit-Limit')).toBe('120')
    expect(response.headers.get('X-RateLimit-Remaining')).toBe('119')
    expect(response.headers.get('x-middleware-cache')).toBe('no-cache')
  })

  it('answers a signed-out read with the shared allowance', async () => {
    const response = await call('/api/catalog', { address: freshAddress() })
    expect(response.headers.get('X-RateLimit-Limit')).toBe('2000')
    expect(verifyMock.verify).not.toHaveBeenCalled()
  })

  it('two pupils on one address each have their own count; the 31st write of one is refused with the old body', async () => {
    verifyMock.verify.mockImplementation(async (t) => (t === token('mw-a', 4_100_000_000) ? 'mw-a' : 'mw-b'))
    const address = freshAddress()
    const a = `Bearer ${token('mw-a', 4_100_000_000)}`
    const b = `Bearer ${token('mw-b', 4_100_000_000)}`
    for (let i = 0; i < 30; i++) {
      expect((await call('/api/quizzes/grade', { method: 'POST', address, authorization: a })).status).toBe(200)
    }
    const refused = await call('/api/quizzes/grade', { method: 'POST', address, authorization: a })
    expect(refused.status).toBe(429)
    const body = await refused.json()
    expect(body.error).toBe('Too many requests')
    expect(body.retryAfter).toBeGreaterThan(0)
    expect(refused.headers.get('Retry-After')).toBe(String(body.retryAfter))
    expect(refused.headers.get('X-RateLimit-Remaining')).toBe('0')
    // The other pupil, same address, same minute, is untouched.
    expect((await call('/api/quizzes/grade', { method: 'POST', address, authorization: b })).status).toBe(200)
  })

  it('a token sent without the Bearer prefix is counted against the same person', async () => {
    verifyMock.verify.mockResolvedValue('mw-bare')
    const address = freshAddress()
    const mine = token('mw-bare')
    for (let i = 0; i < 10; i++) {
      await call('/api/wallet', { address, authorization: i % 2 ? mine : `Bearer ${mine}` })
    }
    // Ten in total, whichever way the header was written.
    expect((await call('/api/wallet', { address, authorization: mine })).status).toBe(429)
    expect((await call('/api/wallet', { address, authorization: `Bearer ${mine}` })).status).toBe(429)
  })

  it('a session buys no extra password-reset tries', async () => {
    verifyMock.verify.mockResolvedValue('mw-reset')
    const address = freshAddress()
    const statuses: number[] = []
    for (let i = 0; i < 7; i++) {
      const authorization = i % 2 ? `Bearer ${token('mw-reset')}` : undefined
      statuses.push((await call('/api/auth/verify-reset', { method: 'POST', address, authorization })).status)
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429])
    expect(verifyMock.verify).not.toHaveBeenCalled()
  })

  it('when the sign-in service cannot be reached: reads are served, writes are asked to retry shortly', async () => {
    verifyMock.verify.mockRejectedValue(new Error('down'))
    const address = freshAddress()
    const authorization = `Bearer ${token('mw-down')}`
    expect((await call('/api/learner/dashboard-data', { address, authorization })).status).toBe(200)
    const write = await call('/api/cohorts/join', { method: 'POST', address, authorization })
    expect(write.status).toBe(429)
    expect(write.headers.get('Retry-After')).toMatch(/^[1-5]$/)
    // It recovers as soon as the service answers again.
    verifyMock.verify.mockResolvedValue('mw-down-user')
    expect((await call('/api/cohorts/join', { method: 'POST', address, authorization })).status).toBe(200)
  })

  it('a slow sign-in service costs a class neither its quiz answers nor its lesson', async () => {
    // Nobody in the class has been confirmed yet, and nobody can be.
    verifyMock.verify.mockRejectedValue(new Error('down'))
    const address = freshAddress()
    for (let pupil = 0; pupil < 120; pupil++) {
      const authorization = `Bearer ${token(`mw-slow-${pupil}`)}`
      // Past the fiftieth, the address is being held: these two calls still go through.
      expect((await call('/api/quizzes/grade', { method: 'POST', address, authorization })).status).toBe(200)
      expect((await call('/api/learner/lesson-data', { address, authorization })).status).toBe(200)
    }
    // Anything else that writes, or costs money, is asked to wait as before.
    const authorization = `Bearer ${token('mw-slow-other')}`
    for (const path of ['/api/cohorts/join', '/api/sabibot', '/api/wallet/topup']) {
      expect([path, (await call(path, { method: 'POST', address, authorization })).status]).toEqual([path, 429])
    }
  })

  it('what goes through unchecked is bounded for the address, and does not touch a confirmed pupil', async () => {
    const address = freshAddress()
    const authorization = `Bearer ${token('mw-bounded-pupil', EXP)}`
    verifyMock.verify.mockResolvedValue('mw-bounded-pupil')
    expect((await call('/api/quizzes/grade', { method: 'POST', address, authorization })).status).toBe(200)
    verifyMock.verify.mockRejectedValue(new Error('down'))
    const statuses: number[] = []
    for (let i = 0; i < RATE_LIMIT_UNCHECKED_CLASS.limit + 20; i++) {
      statuses.push((await call('/api/quizzes/grade', { method: 'POST', address, authorization: `Bearer ${token(`mw-bounded-${i}`)}` })).status)
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(RATE_LIMIT_UNCHECKED_CLASS.limit)
    expect(statuses.slice(RATE_LIMIT_UNCHECKED_CLASS.limit).every((status) => status === 429)).toBe(true)
    const quiz = await call('/api/quizzes/grade', { method: 'POST', address, authorization })
    expect([quiz.status, quiz.headers.get('X-RateLimit-Limit')]).toEqual([200, '30'])
  })

  it('only a slow check opens that way: refused tokens and muddled headers do not', async () => {
    verifyMock.verify.mockResolvedValue(null)
    const address = freshAddress()
    for (let i = 0; i < VERIFY_BUDGET.limit; i++) {
      await call('/api/quizzes/grade', { method: 'POST', address, authorization: `Bearer ${token(`mw-bad-${i}`)}` })
    }
    const next = await call('/api/quizzes/grade', { method: 'POST', address, authorization: `Bearer ${token('mw-bad-next')}` })
    expect(next.status).toBe(429)
    const two = `Bearer ${token('mw-bad-a')} ${token('mw-bad-b')}`
    expect((await call('/api/quizzes/grade', { method: 'POST', address: freshAddress(), authorization: two })).status).toBe(429)
  })

  it('every route let through unchecked counts the pupil itself', () => {
    const listed = source('lib/request-identity.ts').match(/COUNTED_BY_HANDLER = \[([^\]]+)\]/)![1].match(/\/api\/[\w/-]+/g)!
    expect(listed).toEqual(['/api/learner/lesson-data', '/api/quizzes/grade'])
    for (const path of listed) {
      expect(source(`app${path}/route.ts`)).toMatch(/const pupil = await classworkPupil\(request, token\)\s*if \('refusal' in pupil\) return pupil\.refusal/)
    }
  })

  it('an invented token gets the signed-out allowance and nothing more', async () => {
    verifyMock.verify.mockResolvedValue(null)
    const address = freshAddress()
    const statuses: number[] = []
    for (let i = 0; i < 32; i++) {
      // A different invented token every time.
      const authorization = `Bearer ${token(`mw-fake-${i}`)}`
      statuses.push((await call('/api/cohorts/join', { method: 'POST', address, authorization })).status)
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(30)
    expect(statuses.slice(30)).toEqual([429, 429])
  })

  it('invented tokens thrown at the AI endpoints do not stop a pupil who has just signed in from submitting a quiz', async () => {
    verifyMock.verify.mockImplementation(async (t: string) => (t === token('mw-new-pupil', EXP) ? 'mw-new-pupil' : null))
    const address = freshAddress()
    for (let i = 0; i < VERIFY_BUDGET.limit; i++) {
      await call('/api/sabibot', { method: 'POST', address, authorization: `Bearer ${token(`mw-flood-${i}`)}` })
    }
    const authorization = `Bearer ${token('mw-new-pupil', EXP)}`
    // Their first AI call is asked to wait, and told for how long: the rest of the minute, not five seconds.
    const ai = await call('/api/sabibot', { method: 'POST', address, authorization })
    expect(ai.status).toBe(429)
    expect(Number(ai.headers.get('Retry-After'))).toBeGreaterThan(30)
    // Their quiz goes through, counted against them.
    const quiz = await call('/api/quizzes/grade', { method: 'POST', address, authorization })
    expect(quiz.status).toBe(200)
    expect(quiz.headers.get('X-RateLimit-Limit')).toBe('30')
    // And now that they are known, so does the AI call.
    expect((await call('/api/sabibot', { method: 'POST', address, authorization })).status).toBe(200)
  })
})
