import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openedFromEmail } from '@/lib/recovery-session'

/**
 * A new password is for whoever opened the email, never for whoever is signed
 * in on the computer. The sign-in service is made up here; the routes are real.
 */
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://made-up.test')
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service')

const PAGE = 'http://sabitek.test/auth/reset-password'
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const seconds = (ago = 0) => Math.floor(Date.now() / 1000) - ago
/** A session for somebody, begun in this way, this many seconds ago. */
const token = (who: string, method: string, ago = 0) =>
  `${part({ alg: 'HS256' })}.${part({ sub: who, exp: seconds(-3600), amr: [{ method, timestamp: seconds(ago) }] })}.signed`

const [ADA, BOLA] = ['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b']
const accounts: Record<string, { email: string; password: string }> = {}
let ended = new Set<string>()
let down = false
/** What the emailed code is worth: a session, if the browser brings its half. */
let codes: Record<string, { verifier: string; session: string }> = {}
let links: Record<string, string> = {}

beforeAll(() => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const headers = new Headers(init?.headers)
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const no = (status: number, code: string) => Response.json({ code: status, error_code: code, msg: code }, { status })
    const sessionOf = (access_token: string) => {
      const id = JSON.parse(Buffer.from(access_token.split('.')[1], 'base64url').toString()).sub as string
      return Response.json({ access_token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, user: { id, email: accounts[id].email } })
    }
    if (down) return no(503, 'unavailable')
    if (url.pathname === '/auth/v1/user') {
      const bearer = headers.get('authorization')!.slice(7)
      if (!bearer.endsWith('.signed')) return no(403, 'bad_jwt')
      if (ended.has(bearer)) return no(403, 'session_not_found')
      const id = JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url').toString()).sub as string
      return Response.json({ id, email: accounts[id].email })
    }
    if (url.pathname === '/auth/v1/token') {
      const known = codes[body.auth_code]
      delete codes[body.auth_code]
      return known && known.verifier === body.code_verifier ? sessionOf(known.session) : no(404, 'flow_state_not_found')
    }
    if (url.pathname === '/auth/v1/verify') {
      const session = links[body.token_hash]
      delete links[body.token_hash]
      return session ? sessionOf(session) : no(403, 'otp_expired')
    }
    const id = url.pathname.match(/^\/auth\/v1\/admin\/users\/(.+)$/)?.[1]
    if (id && init?.method === 'PUT') {
      if (body.password === 'password') return no(422, 'weak_password')
      accounts[id].password = body.password
      // As the real one does, in the same step.
      for (const session of everySession[id] ?? []) ended.add(session)
      return Response.json({ id, email: accounts[id].email })
    }
    throw new Error(`Not expected: ${url.pathname}`)
  })
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const everySession: Record<string, string[]> = {}
beforeEach(() => {
  accounts[ADA] = { email: 'ada@school.test', password: 'old' }
  accounts[BOLA] = { email: 'bola@school.test', password: 'old' }
  ended = new Set()
  down = false
  codes = {}
  links = {}
})

const SIGNED_IN = `sb-made-up-auth-token=base64-${part({ access_token: token(BOLA, 'password'), refresh_token: 'r' })}`
const ask = (method: string, { body, cookie = '' }: { body?: unknown; cookie?: string } = {}) =>
  new NextRequest(`${PAGE}/link`, { method, headers: { cookie }, ...(body !== undefined && { body: JSON.stringify(body) }) })
const route = () => import('@/app/auth/reset-password/link/route')
const kept = (response: Response) => response.headers.getSetCookie().find((c) => c.startsWith('sabitek-reset=')) ?? ''
const cookieOf = (response: Response) => kept(response).split(';')[0]

describe('which sessions may choose a new password', () => {
  it('one begun by an email, within the hour', () => {
    expect(['recovery', 'otp', 'magiclink'].map((how) => openedFromEmail(token(ADA, how, 60)))).toEqual([true, true, true])
  })
  it('not one begun with a password, by another site, an hour ago, or that does not say', () => {
    expect(['password', 'oauth', 'anonymous'].some((how) => openedFromEmail(token(ADA, how)))).toBe(false)
    expect(openedFromEmail(token(ADA, 'recovery', 3601))).toBe(false)
    for (const odd of ['', 'x', 'a.b.c', `a.${part({})}.c`, `a.${part({ amr: [] })}.c`, `a.${part({ amr: ['otp'] })}.c`, `a.${part({ amr: [null] })}.c`]) {
      expect(openedFromEmail(odd)).toBe(false)
    }
  })
})

describe('choosing a new password', () => {
  it('somebody signed in here who opens the page without a link is not let in', async () => {
    const { GET, PUT } = await route()
    expect((await GET(ask('GET', { cookie: SIGNED_IN }))).status).toBe(400)
    expect((await PUT(ask('PUT', { cookie: SIGNED_IN, body: { password: 'changed-it' } }))).status).toBe(400)
    // Nor with their ordinary session put where the link's would be.
    const cookie = `sabitek-reset=${token(BOLA, 'password')}`
    expect((await PUT(ask('PUT', { cookie, body: { password: 'changed-it' } }))).status).toBe(400)
    const { POST } = await route()
    expect((await POST(ask('POST', { body: { accessToken: token(BOLA, 'password') } }))).status).toBe(400)
    expect(accounts[BOLA].password).toBe('old')
  })

  it("Ada's link, opened while Bola is signed in, is about Ada and leaves Bola's session alone", async () => {
    const { POST, GET, PUT } = await route()
    codes.letter = { verifier: 'half', session: token(ADA, 'recovery') }
    const cookie = `${SIGNED_IN}; sb-made-up-auth-token-code-verifier=base64-${part('half/recovery')}`
    const opened = await POST(ask('POST', { body: { code: 'letter' }, cookie }))
    expect(await opened.json()).toEqual({ email: 'ada@school.test' })
    expect(opened.headers.getSetCookie()).toHaveLength(1)
    expect(kept(opened)).toMatch(/HttpOnly/i)
    expect(kept(opened)).toMatch(/SameSite=strict/i)
    expect(kept(opened)).toContain('Path=/auth/reset-password')

    // Loaded again half-way.
    expect(await (await GET(ask('GET', { cookie: cookieOf(opened) }))).json()).toEqual({ email: 'ada@school.test' })

    const saved = await PUT(ask('PUT', { cookie: cookieOf(opened), body: { password: 'new-one' } }))
    expect(saved.status).toBe(200)
    expect(kept(saved)).toMatch(/Max-Age=0/)
    expect([accounts[ADA].password, accounts[BOLA].password]).toEqual(['new-one', 'old'])
  })

  it('a link works once, and not after the password was changed', async () => {
    const { POST, PUT } = await route()
    const session = token(ADA, 'otp')
    everySession[ADA] = [session]
    const opened = await POST(ask('POST', { body: { accessToken: session } }))
    await PUT(ask('PUT', { cookie: cookieOf(opened), body: { password: 'new-one' } }))
    expect((await PUT(ask('PUT', { cookie: cookieOf(opened), body: { password: 'again-me' } }))).status).toBe(400)
    expect((await POST(ask('POST', { body: { accessToken: session } }))).status).toBe(400)
    expect(accounts[ADA].password).toBe('new-one')
  })

  it('a code opened in another browser says so; a used one is too old', async () => {
    const { POST } = await route()
    codes.letter = { verifier: 'half', session: token(ADA, 'recovery') }
    expect(await (await POST(ask('POST', { body: { code: 'letter' } }))).json()).toEqual({ error: 'other_browser' })
    const cookie = `sb-made-up-auth-token-code-verifier=base64-${part('half/recovery')}`
    await POST(ask('POST', { body: { code: 'letter' }, cookie }))
    expect(await (await POST(ask('POST', { body: { code: 'letter' }, cookie }))).json()).toEqual({ error: 'expired' })
  })

  it('a code from a new account’s confirmation email does not open it', async () => {
    const { POST } = await route()
    codes.letter = { verifier: 'half', session: token(ADA, 'email/signup') }
    const cookie = `sb-made-up-auth-token-code-verifier=base64-${part('half')}`
    expect((await POST(ask('POST', { body: { code: 'letter' }, cookie }))).status).toBe(400)
  })

  it('while the sign-in service is down, the link is kept for the next try', async () => {
    const { POST, GET } = await route()
    const opened = await POST(ask('POST', { body: { accessToken: token(ADA, 'otp') } }))
    down = true
    const answer = await GET(ask('GET', { cookie: cookieOf(opened) }))
    expect([answer.status, kept(answer)]).toEqual([503, ''])
  })

  it('a weak password is refused and can be tried again', async () => {
    const { POST, PUT } = await route()
    const cookie = cookieOf(await POST(ask('POST', { body: { accessToken: token(ADA, 'otp') } })))
    for (const password of ['short', 'password', 7]) {
      const answer = await PUT(ask('PUT', { cookie, body: { password } }))
      expect([answer.status, kept(answer)]).toEqual([422, ''])
    }
  })
})

describe('the link checked by its hash', () => {
  const open = async (query: string) => (await import('@/app/auth/confirm/route')).GET(new NextRequest(`http://sabitek.test/auth/confirm?${query}`))

  it('goes to the reset page with no session in the address', async () => {
    links.hash = token(ADA, 'otp')
    const answer = await open('token_hash=hash&type=recovery')
    expect(answer.headers.get('location')).toBe(PAGE)
    expect(cookieOf(answer)).toBe(`sabitek-reset=${token(ADA, 'otp')}`)
  })

  it('used or too old: the reset page says so, and an earlier link is over too', async () => {
    const answer = await open('token_hash=hash&type=recovery')
    expect(answer.headers.get('location')).toBe(`${PAGE}?error=link`)
    expect(kept(answer)).toMatch(/Max-Age=0/)
  })

  it('a new account is confirmed as before', async () => {
    links.hash = token(ADA, 'otp')
    expect((await open('token_hash=hash&type=signup')).headers.get('location')).toMatch(/\/auth\/confirmed#access_token=/)
  })
})

describe('the address of the reset page', () => {
  const visit = async (path: string) => {
    vi.resetModules()
    const { holdRecoveryLink, heldRecoveryLink } = await import('@/lib/recovery-link')
    const at = new URL(path, 'http://sabitek.test')
    const shown: string[] = []
    holdRecoveryLink({ location: at as unknown as Location, history: { state: null, replaceState: (_s, _t, url) => void shown.push(String(url)) } })
    return { link: heldRecoveryLink(), shown }
  }

  it('the key is taken out before the sign-in library can use it', async () => {
    expect(await visit('/auth/reset-password?code=abc')).toEqual({ link: { code: 'abc' }, shown: ['/auth/reset-password'] })
    expect(await visit('/auth/reset-password#access_token=t&refresh_token=r&type=recovery')).toEqual({ link: { accessToken: 't' }, shown: ['/auth/reset-password'] })
    expect((await visit('/auth/reset-password?error=access_denied&code=abc#error_code=otp_expired')).link).toEqual({ failed: true })
    expect(await visit('/auth/reset-password')).toEqual({ link: null, shown: [] })
  })

  it('other pages keep theirs: a new account is still signed in by its link', async () => {
    expect(await visit('/auth/callback?code=abc')).toEqual({ link: null, shown: [] })
    expect(await visit('/auth/confirmed#access_token=t')).toEqual({ link: null, shown: [] })
  })
})
