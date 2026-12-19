import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isRateLimited,
  rateLimit,
  RATE_LIMIT_AI,
  RATE_LIMIT_AUTH,
  RATE_LIMIT_PERSON_READ,
  RATE_LIMIT_SHARED_READ,
  RATE_LIMIT_STANDARD,
  RATE_LIMIT_STRICT,
} from '@/lib/rate-limit'
import {
  VERIFY_BUDGET,
  VERIFY_WAIT_MS,
  addressOf,
  createCallerResolver,
  decideRequest,
  isAddressOnly,
  pathGroup,
  rateLimitFor,
  recordWrongGuess,
  sessionTokenOf,
  tokenExpiry,
  tooManyWrongGuesses,
  userIdFromAuthResult,
  type Caller,
} from '@/lib/request-identity'

const ROOT = join(__dirname, '..')
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600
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
      expect(await callers.resolve(signedIn(address, forged))).toEqual({ kind: 'address', key: `ip:${address}` })
    }
    expect(verifyToken).toHaveBeenCalledTimes(1)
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
    expect(await callers.resolve(signedIn(address, mine))).toEqual({ kind: 'unverified', key: `ip:${address}` })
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
    expect(caller.kind).toBe('unverified')
    expect(verifyToken).not.toHaveBeenCalled()
  })

  it('gives one address a budget of token checks, so invented tokens cannot flood the sign-in service', async () => {
    const verifyToken = vi.fn(async () => null)
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    const kinds = new Set<string>()
    for (let i = 0; i < VERIFY_BUDGET.limit + 25; i++) {
      const caller = await callers.resolve(signedIn(address, token(`invented-${i}`)))
      if (i >= VERIFY_BUDGET.limit) kinds.add(caller.kind)
    }
    expect(verifyToken).toHaveBeenCalledTimes(VERIFY_BUDGET.limit)
    // Past the budget a token is unverified, not signed out.
    expect([...kinds]).toEqual(['unverified'])
    // Another address is not affected.
    await callers.resolve(signedIn(freshAddress(), token('elsewhere')))
    expect(verifyToken).toHaveBeenCalledTimes(VERIFY_BUDGET.limit + 1)
  })

  it('1,000 pupils arriving from one address in one burst are 1,000 separate callers', async () => {
    const verifyToken = vi.fn(async (t: string) => `id-${t.slice(-12)}`)
    const callers = createCallerResolver({ verifyToken })
    const address = freshAddress()
    const pupils = Array.from({ length: 1000 }, (_, i) => token(`pupil-${i}`))
    // Each pupil's page sends three requests at once.
    const results = await Promise.all(pupils.flatMap((t) => [1, 2, 3].map(() => callers.resolve(signedIn(address, t)))))
    expect(results.every((c) => c.kind === 'person')).toBe(true)
    expect(new Set(results.map((c) => c.key)).size).toBe(1000)
    expect(verifyToken).toHaveBeenCalledTimes(1000)
  })

  it('keeps its memory bounded', async () => {
    const callers = createCallerResolver({ verifyToken: async (t) => `id-${t.slice(-10)}` })
    for (let batch = 0; batch < 5; batch++) {
      const address = freshAddress()
      await Promise.all(
        Array.from({ length: 2500 }, (_, i) => callers.resolve(signedIn(address, token(`mem-${batch}-${i}`))))
      )
    }
    expect(callers.remembered()).toBeLessThanOrEqual(10_000)
    expect(callers.remembered()).toBeGreaterThan(9_000)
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
      expect(rateLimitFor('/api/advisor/pricing', 'GET', kind)?.config).toBe(RATE_LIMIT_AI)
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
    expect(VERIFY_BUDGET.limit).toBeGreaterThanOrEqual(3000)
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
    ]) {
      expect(isAddressOnly(path, method), `${method} ${path}`).toBe(true)
    }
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
    ]) {
      expect(isAddressOnly(path, method), `${method} ${path}`).toBe(false)
    }
  })

  it('includes every API route that never looks at who is signed in', () => {
    // A route with no signed-in check takes its permission from somewhere else,
    // so a session attached to the request must not buy it a second allowance.
    const checksCaller = /authorization|requireUser|getRequestUser|requireInstitutionAdmin|requireSuperAdmin|requireAdmin/i
    const missing: string[] = []
    for (const file of routeFiles()) {
      if (checksCaller.test(source(file))) continue
      const path = '/' + file.replace(/\/route\.ts$/, '').replace(/^app\//, '').replace(/\[[^\]]+\]/g, 'x')
      for (const method of ['GET', 'POST']) {
        if (new RegExp(`export async function ${method}\\b`).test(source(file)) && !isAddressOnly(path, method)) {
          missing.push(`${method} ${path}`)
        }
      }
    }
    expect(missing).toEqual([])
  })
})

describe('deciding a request', () => {
  const person = (id: string) => async (): Promise<Caller> => ({ kind: 'person', key: `user:${id}` })
  const asAddress = (address: string) => async (): Promise<Caller> => ({ kind: 'address', key: `ip:${address}` })
  const asUnverified = (address: string) => async (): Promise<Caller> => ({ kind: 'unverified', key: `ip:${address}` })
  const run = (path: string, method: string, address: string, resolve: (h: Headers) => Promise<Caller>, auth?: string) =>
    decideRequest(path, method, headersFor(address, auth), resolve)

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
    for (const [path, method] of [
      ['/api/cohorts/join', 'POST'],
      ['/api/sabibot', 'POST'],
      ['/api/wallet/topup', 'POST'],
    ]) {
      const verdict = await run(path, method, address, asUnverified(address))
      expect(verdict?.allowed, path).toBe(false)
      // Nothing was drawn from the address's allowance: that would be a second allowance for this person.
      expect(isRateLimited(`ip:${address}:${pathGroup(path)}:write`, { limit: 1, windowSeconds: 60 })).toBe(false)
    }
    // The address's own signed-out allowance is intact.
    const signedOut = await Promise.all(
      Array.from({ length: 30 }, () => run('/api/cohorts/join', 'POST', address, asAddress(address)))
    )
    expect(signedOut.every((v) => v?.allowed)).toBe(true)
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
    expect((await run('/api/catalog', 'GET', address, broken, mine))?.allowed).toBe(true)
    expect((await run('/api/cohorts/join', 'POST', address, broken, mine))?.allowed).toBe(false)
    // No token at all: a plain signed-out write, counted by address.
    expect((await run('/api/cohorts/join', 'POST', address, broken))?.allowed).toBe(true)
    quiet.mockRestore()
  })
})

describe('wrong guesses', () => {
  it('thirty wrong class codes from one address, whoever sends them, then no more tries', () => {
    const headers = headersFor(freshAddress())
    for (let i = 0; i < 30; i++) {
      expect(tooManyWrongGuesses('class_code', headers)).toBe(false)
      recordWrongGuess('class_code', headers)
    }
    expect(tooManyWrongGuesses('class_code', headers)).toBe(true)
    // Invites are counted on their own.
    expect(tooManyWrongGuesses('invite', headers)).toBe(false)
  })

  it('a right answer costs nothing: asking is free', () => {
    const headers = headersFor(freshAddress())
    for (let i = 0; i < 500; i++) expect(tooManyWrongGuesses('class_code', headers)).toBe(false)
  })

  it('every route that checks a class code counts wrong ones on the same counter', () => {
    for (const path of [
      'app/api/cohorts/join/route.ts',
      'app/api/cohorts/join-by-slug/route.ts',
      'app/api/cohorts/[id]/join/route.ts',
    ]) {
      const text = source(path)
      const check = text.indexOf("tooManyWrongGuesses('class_code', request.headers)")
      const record = text.indexOf("recordWrongGuess('class_code', request.headers)")
      expect(check, path).toBeGreaterThan(-1)
      // The check comes before the comparison, the count after it fails.
      expect(record, path).toBeGreaterThan(check)
    }
  })

  it('every route that looks up an invite counts unknown ones on the same counter', () => {
    for (const path of [
      'app/api/join/[token]/preview/route.ts',
      'app/api/join/team/[token]/preview/route.ts',
      'app/api/join/team/[token]/register/route.ts',
      'app/api/auth/signup-check/route.ts',
      'app/api/cohorts/[id]/join/route.ts',
    ]) {
      const text = source(path)
      const check = text.indexOf("tooManyWrongGuesses('invite', request.headers)")
      const record = text.indexOf("recordWrongGuess('invite', request.headers)")
      expect(check, path).toBeGreaterThan(-1)
      expect(record, path).toBeGreaterThan(check)
    }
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

// ── The middleware itself, with the sign-in service replaced ──

const verifyMock = vi.hoisted(() => ({ verify: vi.fn<(token: string) => Promise<string | null>>() }))

vi.mock('@/lib/request-identity.server', async () => {
  const identity = await vi.importActual<typeof import('@/lib/request-identity')>('@/lib/request-identity')
  return { callers: identity.createCallerResolver({ verifyToken: (t: string) => verifyMock.verify(t) }) }
})
vi.mock('@/lib/route-access.server', () => ({ loadAreaFacts: vi.fn(async () => null) }))

describe('the middleware', () => {
  beforeEach(() => {
    verifyMock.verify.mockReset()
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
    const write = await call('/api/quizzes/grade', { method: 'POST', address, authorization })
    expect(write.status).toBe(429)
    expect(Number(write.headers.get('Retry-After'))).toBeLessThanOrEqual(5)
    // It recovers as soon as the service answers again.
    verifyMock.verify.mockResolvedValue('mw-down-user')
    expect((await call('/api/quizzes/grade', { method: 'POST', address, authorization })).status).toBe(200)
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
})
