import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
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
  addressOf,
  bearerOf,
  createCallerResolver,
  pathGroup,
  rateLimitFor,
  tokenExpiry,
  userIdFromAuthResult,
} from '@/lib/request-identity'

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8')

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
/** A token shaped like a session token. `name` makes each one different. */
const token = (name: string, exp = Math.floor(Date.now() / 1000) + 3600) =>
  `${b64({ alg: 'HS256' })}.${b64({ sub: name, exp })}.${Buffer.from(`sig-${name}`).toString('base64url')}`

let addressCounter = 0
/** A fresh address per test, because the counters are shared by the whole test run. */
const freshAddress = () => `203.0.113.${++addressCounter}`
const request = (address: string, bearer?: string) =>
  new Headers({ 'x-forwarded-for': `${address}, 10.0.0.1`, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) })

describe('who a request is counted against', () => {
  it('reads the address and the token from the headers', () => {
    expect(addressOf(request('198.51.100.7'))).toBe('198.51.100.7')
    expect(addressOf(new Headers({ 'x-real-ip': '198.51.100.8' }))).toBe('198.51.100.8')
    expect(addressOf(new Headers())).toBe('anonymous')
    expect(bearerOf(request('198.51.100.7', 'abc.def.ghi'))).toBe('abc.def.ghi')
    expect(bearerOf(new Headers({ authorization: 'bearer abc' }))).toBe('abc')
    expect(bearerOf(new Headers({ authorization: 'Basic abc' }))).toBeNull()
    expect(bearerOf(new Headers({ authorization: `Bearer ${'a'.repeat(9000)}` }))).toBeNull()
    expect(bearerOf(new Headers())).toBeNull()
  })

  it('reads when a token expires, and refuses text that is not a token', () => {
    expect(tokenExpiry(token('a', 2_000_000_000))).toBe(2_000_000_000_000)
    expect(tokenExpiry('not-a-token')).toBeNull()
    expect(tokenExpiry('a.b')).toBeNull()
    expect(tokenExpiry('a.b.c.d')).toBeNull()
    expect(tokenExpiry(`${b64({})}.${b64({ sub: 'x' })}.sig`)).toBeNull()
    expect(tokenExpiry(`${b64({})}.${b64({ exp: 'soon' })}.sig`)).toBeNull()
    expect(tokenExpiry(`${b64({})}.!!!.sig`)).toBeNull()
    expect(tokenExpiry(`${b64({})}.${Buffer.from('not json').toString('base64url')}.sig`)).toBeNull()
  })

  it('tells "not a valid session" from "could not check"', () => {
    expect(userIdFromAuthResult({ id: 'u1' }, null)).toBe('u1')
    expect(userIdFromAuthResult(null, { status: 401 })).toBeNull()
    expect(userIdFromAuthResult(null, { status: 403 })).toBeNull()
    expect(() => userIdFromAuthResult(null, { status: 429 })).toThrow()
    expect(() => userIdFromAuthResult(null, { status: 500 })).toThrow()
    expect(() => userIdFromAuthResult(null, {})).toThrow()
    expect(() => userIdFromAuthResult(null, null)).toThrow()
  })

  it('counts a signed-out visitor by address', async () => {
    const calls: string[] = []
    const callers = createCallerResolver({ verifyToken: async (t) => (calls.push(t), 'u1') })
    const address = freshAddress()
    expect(await callers.resolve(request(address))).toEqual({ kind: 'address', key: `ip:${address}` })
    expect(calls).toHaveLength(0)
  })

  it('counts a signed-in person by user id, and checks their token only once', async () => {
    const calls: string[] = []
    const callers = createCallerResolver({ verifyToken: async (t) => (calls.push(t), 'user-1') })
    const address = freshAddress()
    const mine = token('one')
    for (let i = 0; i < 5; i++) {
      expect(await callers.resolve(request(address, mine))).toEqual({ kind: 'person', key: 'user:user-1' })
    }
    expect(calls).toEqual([mine])
  })

  it('checks once when a page sends several requests at the same moment', async () => {
    let calls = 0
    let release: (id: string) => void = () => {}
    const callers = createCallerResolver({
      verifyToken: () => {
        calls++
        return new Promise<string>((resolve) => (release = resolve))
      },
    })
    const address = freshAddress()
    const mine = token('burst')
    const all = Promise.all([1, 2, 3, 4, 5].map(() => callers.resolve(request(address, mine))))
    await new Promise((r) => setTimeout(r, 10))
    release('user-2')
    expect((await all).map((c) => c.key)).toEqual(Array(5).fill('user:user-2'))
    expect(calls).toBe(1)
  })

  it('two pupils behind one address are two different callers', async () => {
    const callers = createCallerResolver({ verifyToken: async (t) => (t === token('amina', 4_000_000_000) ? 'amina' : 'bello') })
    const address = freshAddress()
    const a = await callers.resolve(request(address, token('amina', 4_000_000_000)))
    const b = await callers.resolve(request(address, token('bello', 4_000_000_000)))
    expect(a.key).toBe('user:amina')
    expect(b.key).toBe('user:bello')
  })

  it('never trusts a token the sign-in service refused, and does not keep asking about it', async () => {
    let calls = 0
    const callers = createCallerResolver({ verifyToken: async () => (calls++, null) })
    const address = freshAddress()
    const forged = token('forged')
    for (let i = 0; i < 4; i++) {
      expect(await callers.resolve(request(address, forged))).toEqual({ kind: 'address', key: `ip:${address}` })
    }
    expect(calls).toBe(1)
  })

  it('asks again about a refused token after a minute', async () => {
    let time = 1_000_000
    let calls = 0
    const callers = createCallerResolver({ verifyToken: async () => (calls++, null), now: () => time })
    const address = freshAddress()
    const forged = token('later', 4_000_000_000)
    await callers.resolve(request(address, forged))
    time += 59_000
    await callers.resolve(request(address, forged))
    expect(calls).toBe(1)
    time += 2_000
    await callers.resolve(request(address, forged))
    expect(calls).toBe(2)
  })

  it('does not check text that is not a token, or a token that has already expired', async () => {
    let calls = 0
    const callers = createCallerResolver({ verifyToken: async () => (calls++, 'u') })
    const address = freshAddress()
    expect((await callers.resolve(request(address, 'garbage'))).kind).toBe('address')
    expect((await callers.resolve(request(address, token('old', 1_000)))).kind).toBe('address')
    expect(calls).toBe(0)
  })

  it('stops remembering a person when their token expires', async () => {
    let time = 1_700_000_000_000
    let calls = 0
    const callers = createCallerResolver({ verifyToken: async () => (calls++, 'u9'), now: () => time })
    const address = freshAddress()
    const mine = token('short', time / 1000 + 600)
    expect((await callers.resolve(request(address, mine))).kind).toBe('person')
    time += 599_000
    expect((await callers.resolve(request(address, mine))).kind).toBe('person')
    expect(calls).toBe(1)
    time += 2_000
    // Expired: counted by address again, and not worth asking about.
    expect((await callers.resolve(request(address, mine))).kind).toBe('address')
    expect(calls).toBe(1)
  })

  it('falls back to the address when the check fails, without remembering the failure', async () => {
    let fail = true
    let calls = 0
    const callers = createCallerResolver({
      verifyToken: async () => {
        calls++
        if (fail) throw new Error('sign-in service is down')
        return 'u5'
      },
    })
    const address = freshAddress()
    const mine = token('flaky')
    expect((await callers.resolve(request(address, mine))).kind).toBe('address')
    fail = false
    expect(await callers.resolve(request(address, mine))).toEqual({ kind: 'person', key: 'user:u5' })
    expect(calls).toBe(2)
    expect(callers.remembered()).toBe(1)
  })

  it('gives one address a budget of token checks, so invented tokens cannot flood the sign-in service', async () => {
    let calls = 0
    const callers = createCallerResolver({ verifyToken: async () => (calls++, null) })
    const address = freshAddress()
    for (let i = 0; i < VERIFY_BUDGET.limit + 25; i++) {
      await callers.resolve(request(address, token(`invented-${i}`)))
    }
    expect(calls).toBe(VERIFY_BUDGET.limit)
    // Another address is not affected.
    await callers.resolve(request(freshAddress(), token('elsewhere')))
    expect(calls).toBe(VERIFY_BUDGET.limit + 1)
  })

  it('fits a whole school arriving in the same minute', () => {
    expect(VERIFY_BUDGET.limit).toBeGreaterThanOrEqual(1000)
  })
})

describe('how much a caller may do', () => {
  it('only limits API paths', () => {
    expect(rateLimitFor('/dashboard', 'GET', 'person')).toBeNull()
    expect(rateLimitFor('/apiary', 'GET', 'address')).toBeNull()
  })

  it('keeps money, AI and password reset tight for everyone', () => {
    for (const kind of ['person', 'address'] as const) {
      expect(rateLimitFor('/api/billing/verify', 'POST', kind)?.config).toBe(RATE_LIMIT_STRICT)
      expect(rateLimitFor('/api/wallet', 'GET', kind)?.config).toBe(RATE_LIMIT_STRICT)
      expect(rateLimitFor('/api/sabibot', 'POST', kind)?.config).toBe(RATE_LIMIT_AI)
      expect(rateLimitFor('/api/ai/qa', 'POST', kind)?.config).toBe(RATE_LIMIT_AI)
      expect(rateLimitFor('/api/sabiquiz/generate', 'POST', kind)?.config).toBe(RATE_LIMIT_AI)
      expect(rateLimitFor('/api/advisor/pricing', 'GET', kind)?.config).toBe(RATE_LIMIT_AI)
      expect(rateLimitFor('/api/auth/verify-reset', 'POST', kind)?.config).toBe(RATE_LIMIT_AUTH)
    }
  })

  it('keeps writes at the old allowance, so guessing a class code is no easier', () => {
    for (const kind of ['person', 'address'] as const) {
      expect(rateLimitFor('/api/cohorts/join', 'POST', kind)?.config).toBe(RATE_LIMIT_STANDARD)
      expect(rateLimitFor('/api/cohorts/join-by-slug', 'POST', kind)?.config).toBe(RATE_LIMIT_STANDARD)
      expect(rateLimitFor('/api/learner/progress', 'PATCH', kind)?.config).toBe(RATE_LIMIT_STANDARD)
      expect(rateLimitFor('/api/contact', 'DELETE', kind)?.config).toBe(RATE_LIMIT_STANDARD)
    }
    expect(RATE_LIMIT_STANDARD.limit).toBe(30)
  })

  it('gives a signed-in person their own reading allowance, and a shared address a large one', () => {
    expect(rateLimitFor('/api/learner/dashboard-data', 'GET', 'person')?.config).toBe(RATE_LIMIT_PERSON_READ)
    expect(rateLimitFor('/api/auth/resolve-route', 'GET', 'person')?.config).toBe(RATE_LIMIT_PERSON_READ)
    expect(rateLimitFor('/api/catalog', 'GET', 'address')?.config).toBe(RATE_LIMIT_SHARED_READ)
    // The sign-in page asks this on load. It is a question, sent as POST.
    expect(rateLimitFor('/api/auth/signup-check', 'POST', 'address')?.config).toBe(RATE_LIMIT_SHARED_READ)
    expect(RATE_LIMIT_PERSON_READ.limit).toBeGreaterThanOrEqual(120)
    expect(RATE_LIMIT_SHARED_READ.limit).toBeGreaterThanOrEqual(600)
  })

  it('counts reads and writes apart', () => {
    expect(rateLimitFor('/api/learner/x', 'GET', 'person')?.bucket).toBe('read')
    expect(rateLimitFor('/api/learner/x', 'POST', 'person')?.bucket).toBe('write')
    expect(pathGroup('/api/learner/dashboard-data')).toBe('/api/learner/dashboard-data')
    expect(pathGroup('/api/institutions/abc/reports')).toBe('/api/institutions/abc')
    expect(pathGroup('/api/catalog')).toBe('/api/catalog')
  })

  it('a class of 40 behind one address all get their dashboard; one pupil hammering is stopped alone', () => {
    const group = pathGroup('/api/learner/dashboard-data')
    const allowance = rateLimitFor('/api/learner/dashboard-data', 'GET', 'person')!
    const run = `class-${Date.now()}`
    for (let pupil = 0; pupil < 40; pupil++) {
      for (let call = 0; call < 20; call++) {
        expect(rateLimit(`user:${run}-${pupil}:${group}:${allowance.bucket}`, allowance.config).success).toBe(true)
      }
    }
    const noisy = `user:${run}-noisy:${group}:${allowance.bucket}`
    const results = Array.from({ length: allowance.config.limit + 5 }, () => rateLimit(noisy, allowance.config).success)
    expect(results.filter(Boolean)).toHaveLength(allowance.config.limit)
    // The others are untouched by the noisy one.
    expect(rateLimit(`user:${run}-0:${group}:${allowance.bucket}`, allowance.config).success).toBe(true)
  })
})

describe('the limiter is wired in', () => {
  const middleware = source('middleware.ts')

  it('the middleware counts by the resolved caller, not by address alone', () => {
    expect(middleware).toContain('caller = await callers.resolve(request.headers)')
    expect(middleware).toContain('const key = `${caller.key}:${pathGroup(pathname)}:${allowance.bucket}`')
    expect(middleware).not.toContain('getClientIdentifier')
  })

  it('a failure while working out the caller never blocks the request', () => {
    expect(middleware).toMatch(/try \{\s*caller = await callers\.resolve[\s\S]*?\} catch \(error\) \{/)
  })

  it('checks tokens with the sign-in service, the same way the API routes do', () => {
    const server = source('lib/request-identity.server.ts')
    expect(server).toContain('supabaseAdmin.auth.getUser(token)')
    expect(server).toContain('userIdFromAuthResult(data?.user, error)')
  })

  it('signed-out questions a whole class asks at once use the shared allowance', () => {
    for (const path of [
      'app/api/auth/signup-check/route.ts',
      'app/api/join/[token]/preview/route.ts',
      'app/api/platform/flags/route.ts',
    ]) {
      expect(source(path)).toMatch(/rateLimit\(`[a-z_]+:\$\{ip\}`, RATE_LIMIT_SHARED_READ\)/)
    }
  })
})
