import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { endReset } from '@/lib/leave'
import { fromPasswordEmail } from '@/lib/recovery-session'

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
      if (body.type !== 'recovery' && body.type !== 'signup') throw new Error(`Not asked for as a password link: ${body.type}`)
      const session = links[body.token_hash]
      delete links[body.token_hash]
      return session ? sessionOf(session) : no(403, 'otp_expired')
    }
    if (url.pathname === '/auth/v1/logout') {
      if (url.searchParams.get('scope') !== 'local') throw new Error('Only this one session')
      ended.add(headers.get('authorization')!.slice(7))
      return new Response(null, { status: 204 })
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

/** One browser: it keeps the cookies it is given and sends them back to the reset page. */
function browser(...signedIn: string[]) {
  const jar = new Map<string, string>([['sb-made-up-auth-token-code-verifier', `base64-${part('half/recovery')}`]])
  for (const who of signedIn) jar.set('sb-made-up-auth-token', `base64-${part({ access_token: token(who, 'password'), refresh_token: 'r' })}`)
  return {
    jar,
    async ask(method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown, meanwhile = () => {}) {
      // The page does this before it sends a link (beginReset in lib/leave.ts).
      if (method === 'POST' && !jar.has('sabitek-reset-open')) jar.set('sabitek-reset-open', crypto.randomUUID())
      const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
      const handler = (await import('@/app/auth/reset-password/link/route'))[method]
      const answer = await handler(new NextRequest(`${PAGE}/link`, { method, headers: { cookie }, ...(body !== undefined && { body: JSON.stringify(body) }) }))
      meanwhile()
      for (const set of answer.headers.getSetCookie()) {
        const [name, value] = set.split(';')[0].split('=')
        if (/Max-Age=0/.test(set)) jar.delete(name)
        else jar.set(name, value)
      }
      return { status: answer.status, body: await answer.json().catch(() => null), set: answer.headers.getSetCookie() }
    },
    /** What a script on the page can reach. */
    document: {
      get cookie() { return [...jar].filter(([name]) => name !== 'sabitek-reset').map(([k, v]) => `${k}=${v}`).join('; ') },
      set cookie(text: string) { const [name, value] = text.split(';')[0].split('='); if (text.includes('Max-Age=0')) jar.delete(name); else jar.set(name, value) },
    },
  }
}
const letterFor = (who: string, how = 'recovery') => {
  const hash = `hash-${who}`
  links[hash] = token(who, 'otp')
  codes[`code-${who}`] = { verifier: 'half', session: token(who, how) }
  return { tokenHash: hash, code: `code-${who}` }
}

describe('which exchanged sessions came from a password email', () => {
  it('one that says so, within the hour', () => {
    expect(fromPasswordEmail(token(ADA, 'recovery', 60))).toBe(true)
  })
  it('none begun another way, an hour ago, or that does not say', () => {
    expect(['otp', 'magiclink', 'email/signup', 'password', 'oauth'].some((how) => fromPasswordEmail(token(ADA, how)))).toBe(false)
    expect(fromPasswordEmail(token(ADA, 'recovery', 3601))).toBe(false)
    for (const odd of ['', 'x', 'a.b.c', `a.${part({})}.c`, `a.${part({ amr: [] })}.c`, `a.${part({ amr: ['recovery'] })}.c`, `a.${part({ amr: [null] })}.c`]) {
      expect(fromPasswordEmail(odd)).toBe(false)
    }
  })
})

describe('choosing a new password', () => {
  it('signing out while the link is still being checked: the late answer is worth nothing', async () => {
    const pc = browser(ADA)
    const answer = await pc.ask('POST', { tokenHash: letterFor(ADA).tokenHash }, () => endReset(pc))
    expect(answer.status).toBe(200)
    expect(pc.jar.has('sabitek-reset')).toBe(true)
    expect((await pc.ask('GET')).status).toBe(400)
    expect((await pc.ask('PUT', { password: 'mine-now', id: answer.body.id })).status).toBe(400)
  })
  it('a page that made no mark does not spend the link', async () => {
    const { POST } = await import('@/app/auth/reset-password/link/route')
    const { tokenHash } = letterFor(ADA)
    expect((await POST(new NextRequest(`${PAGE}/link`, { method: 'POST', body: JSON.stringify({ tokenHash }) }))).status).toBe(503)
    expect((await browser().ask('POST', { tokenHash })).status).toBe(200)
  })
  it('being signed in, or having any session to hand, is not enough', async () => {
    const pc = browser(BOLA)
    expect((await pc.ask('GET')).status).toBe(400)
    expect((await pc.ask('PUT', { password: 'changed-it' })).status).toBe(400)
    for (const how of ['password', 'otp', 'magiclink', 'recovery']) {
      // Handed in, or put where the proof would be: this server made neither.
      expect((await pc.ask('POST', { accessToken: token(BOLA, how) })).status).toBe(400)
      pc.jar.set('sabitek-reset', token(BOLA, how)).set('sabitek-reset-open', 'x')
      expect((await pc.ask('PUT', { password: 'changed-it', id: 'x' })).status).toBe(400)
    }
    expect(accounts[BOLA].password).toBe('old')
  })

  it.each(['tokenHash', 'code'] as const)("Ada's link (%s), opened while Bola is signed in, is about Ada and leaves Bola's session alone", async (kind) => {
    const pc = browser(BOLA)
    const before = pc.jar.get('sb-made-up-auth-token')
    const opened = await pc.ask('POST', { [kind]: letterFor(ADA)[kind] })
    expect(opened.body).toEqual({ email: 'ada@school.test', id: expect.any(String) })
    const proof = opened.set.find((c) => c.startsWith('sabitek-reset='))!
    expect(proof).toMatch(/HttpOnly/i)
    expect(proof).toMatch(/SameSite=strict/i)
    expect(proof).toContain('Path=/auth/reset-password')
    // Nothing of the session can be read out of it.
    expect(Buffer.from(pc.jar.get('sabitek-reset')!, 'base64url').toString('latin1')).not.toContain('signed')

    expect((await pc.ask('GET')).body).toEqual(opened.body)
    expect((await pc.ask('PUT', { password: 'new-one', id: opened.body.id })).status).toBe(200)
    expect([accounts[ADA].password, accounts[BOLA].password]).toEqual(['new-one', 'old'])
    expect(pc.jar.get('sb-made-up-auth-token')).toBe(before)
    expect([pc.jar.has('sabitek-reset'), pc.jar.has('sabitek-reset-open')]).toEqual([false, false])
  })

  it('two links in two tabs: each form changes the account it shows, or nothing', async () => {
    const pc = browser()
    const ada = (await pc.ask('POST', { tokenHash: letterFor(ADA).tokenHash })).body
    const bola = (await pc.ask('POST', { tokenHash: letterFor(BOLA).tokenHash })).body
    const first = await pc.ask('PUT', { password: 'for-ada', id: ada.id })
    expect([first.status, first.body]).toEqual([409, { error: 'other_link' }])
    expect((await pc.ask('PUT', { password: 'for-ada' })).status).toBe(409)
    expect([accounts[ADA].password, accounts[BOLA].password]).toEqual(['old', 'old'])
    // The second one is still good.
    expect((await pc.ask('PUT', { password: 'for-bola', id: bola.id })).status).toBe(200)
    expect([accounts[ADA].password, accounts[BOLA].password]).toEqual(['old', 'for-bola'])
  })

  it('a link that fails does not end a good one in another tab', async () => {
    const pc = browser()
    const ada = (await pc.ask('POST', { tokenHash: letterFor(ADA).tokenHash })).body
    expect((await pc.ask('POST', { tokenHash: 'used-long-ago' })).body).toEqual({ error: 'expired' })
    expect((await pc.ask('PUT', { password: 'for-ada', id: ada.id })).status).toBe(200)
  })

  it('a link works once, and not after the password was changed', async () => {
    const pc = browser()
    const letter = letterFor(ADA)
    everySession[ADA] = [links[letter.tokenHash]]
    const { id } = (await pc.ask('POST', { tokenHash: letter.tokenHash })).body
    const kept = new Map(pc.jar)
    await pc.ask('PUT', { password: 'new-one', id })
    for (const [name, value] of kept) pc.jar.set(name, value)
    expect((await pc.ask('PUT', { password: 'again-me', id })).status).toBe(400)
    expect((await pc.ask('POST', { tokenHash: letter.tokenHash })).status).toBe(400)
    expect(accounts[ADA].password).toBe('new-one')
  })

  it('loaded again before the answer came: the same link finds what it gave, whoever asks elsewhere does not', async () => {
    const pc = browser()
    const letter = letterFor(ADA)
    const first = await pc.ask('POST', { code: letter.code })
    expect((await pc.ask('POST', { code: letter.code })).body).toEqual(first.body)
    expect((await browser().ask('POST', { code: letter.code })).body).toEqual({ error: 'expired' })
  })

  it('a code opened in another browser says so', async () => {
    const pc = browser()
    pc.jar.clear()
    expect((await pc.ask('POST', { code: letterFor(ADA).code })).body).toEqual({ error: 'other_browser' })
  })

  it("a code from a new account's confirmation email does not open it", async () => {
    expect((await browser().ask('POST', { code: letterFor(ADA, 'email/signup').code })).status).toBe(400)
  })

  it('while the sign-in service is down, the link and the proof are kept for the next try', async () => {
    const pc = browser()
    const letter = letterFor(ADA)
    down = true
    expect((await pc.ask('POST', { tokenHash: letter.tokenHash })).status).toBe(503)
    down = false
    const { id } = (await pc.ask('POST', { tokenHash: letter.tokenHash })).body
    down = true
    expect((await pc.ask('GET')).status).toBe(503)
    expect((await pc.ask('PUT', { password: 'new-one', id })).status).toBe(503)
    down = false
    expect((await pc.ask('PUT', { password: 'new-one', id })).status).toBe(200)
  })

  it('a weak password is refused and can be tried again; the proof lasts a quarter of an hour', async () => {
    const pc = browser()
    const { id } = (await pc.ask('POST', { tokenHash: letterFor(ADA).tokenHash })).body
    for (const password of ['short', 'password', 7]) expect((await pc.ask('PUT', { password, id })).status).toBe(422)
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000)
    expect((await pc.ask('PUT', { password: 'new-one', id })).status).toBe(400)
    later.mockRestore()
  })
})

describe('signing out ends a reset in progress', () => {
  it('with no connection: what scripts cannot reach stays behind, and is worth nothing', async () => {
    const pc = browser()
    const { id } = (await pc.ask('POST', { tokenHash: letterFor(ADA).tokenHash })).body
    // The request to the server goes nowhere here.
    endReset(pc)
    expect(pc.jar.has('sabitek-reset')).toBe(true)
    expect((await pc.ask('PUT', { password: 'by-next-pupil', id })).status).toBe(400)
    expect((await pc.ask('GET')).status).toBe(400)
    expect(accounts[ADA].password).toBe('old')
  })

  it('with one: the proof itself is ended, even if the number has already gone', async () => {
    const pc = browser()
    const letter = letterFor(ADA)
    const session = links[letter.tokenHash]
    await pc.ask('POST', { tokenHash: letter.tokenHash })
    pc.jar.delete('sabitek-reset-open')
    expect((await pc.ask('DELETE')).status).toBe(204)
    expect(ended.has(session)).toBe(true)
    expect(pc.jar.has('sabitek-reset')).toBe(false)
  })
})

describe('the link in the email', () => {
  const open = async (query: string) => (await import('@/app/auth/confirm/route')).GET(new NextRequest(`http://sabitek.test/auth/confirm?${query}`))

  it('is handed to the reset page and not used up by being opened', async () => {
    const { tokenHash } = letterFor(ADA)
    const answer = await open(`token_hash=${tokenHash}&type=recovery`)
    expect(answer.headers.get('location')).toBe(`${PAGE}?token_hash=${tokenHash}`)
    expect(answer.headers.getSetCookie()).toEqual([])
    expect(links[tokenHash]).toBeDefined()
    expect((await open('type=recovery')).headers.get('location')).toBe(`${PAGE}?error=link`)
  })

  it('a new account is confirmed as before', async () => {
    links.hash = token(ADA, 'otp')
    expect((await open('token_hash=hash&type=signup')).headers.get('location')).toMatch(/\/auth\/confirmed#access_token=/)
  })
})

describe('the address of the reset page', () => {
  const keeps = () => {
    const kept = new Map<string, string>()
    return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k), clear: () => kept.clear() }
  }
  const load = async () => {
    vi.resetModules()
    return import('@/lib/recovery-link')
  }
  const tab = (path: string, stores = { localStorage: keeps(), sessionStorage: keeps() }) => {
    const shown: string[] = []
    return { ...stores, shown, location: new URL(path, 'http://sabitek.test') as unknown as Location, history: { state: null, replaceState: (_s: unknown, _t: string, url?: string | URL | null) => void shown.push(String(url)) } }
  }

  it.each([
    ['?code=abc', { code: 'abc' }, null],
    ['?token_hash=abc', { tokenHash: 'abc' }, null],
    ['#access_token=t&refresh_token=r&type=recovery', null, 'unsupported'],
    ['?error=access_denied&code=abc#error_code=otp_expired', null, 'expired'],
  ])('%s is taken out before the sign-in library can use it', async (query, link, problem) => {
    const { holdRecoveryLink, recoveryLink } = await load()
    const page = tab(`/auth/reset-password${query}`)
    holdRecoveryLink(page)
    expect(page.shown).toEqual(['/auth/reset-password'])
    expect(recoveryLink(page)).toMatchObject({ link, problem })
  })

  it('loaded again, the link is still there; answered, or signed out in any tab, it is not', async () => {
    const first = await load()
    const page = tab('/auth/reset-password?token_hash=abc')
    first.holdRecoveryLink(page)
    expect(first.recoveryLink(page).fresh).toBe(true)

    const again = await load()
    const reloaded = tab('/auth/reset-password', page)
    again.holdRecoveryLink(reloaded)
    expect(again.recoveryLink(reloaded)).toEqual({ link: { tokenHash: 'abc' }, problem: null, fresh: false })
    // Another tab signs out: it can empty only what the tabs share.
    page.localStorage.clear()
    expect(again.recoveryLink(reloaded).link).toBeNull()

    const answered = tab('/auth/reset-password?code=x')
    again.holdRecoveryLink(answered)
    again.forgetRecoveryLink(answered)
    expect(again.recoveryLink(answered).link).toBeNull()
  })

  it('a browser that keeps nothing still opens the link', async () => {
    const { holdRecoveryLink, recoveryLink } = await load()
    const blocked = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') }, removeItem: () => { throw new Error('blocked') }, clear: () => {} }
    const page = tab('/auth/reset-password?code=abc', { localStorage: blocked, sessionStorage: blocked })
    holdRecoveryLink(page)
    expect(recoveryLink(page).link).toEqual({ code: 'abc' })
  })

  it('other pages keep theirs: a new account is still signed in by its link', async () => {
    const { holdRecoveryLink, recoveryLink } = await load()
    for (const path of ['/auth/callback?code=abc', '/auth/confirmed#access_token=t']) {
      const page = tab(path)
      holdRecoveryLink(page)
      expect([page.shown, recoveryLink(page).link]).toEqual([[], null])
    }
  })
})
