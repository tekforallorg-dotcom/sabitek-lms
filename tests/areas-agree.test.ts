import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildWorld } from '../scripts/preview/fixtures.mjs'
import { answer } from '../scripts/preview/postgrest.mjs'
import { decideAreaAccess, getProtectedArea, isPlatformAdmin, type AreaFacts } from '@/lib/route-access'

/**
 * Three parts of the site say where a person belongs: the home route, the
 * server's page rules and the guards in the browser. Where two of them differ,
 * the person is sent to and fro for ever. Everybody in the made-up world is
 * asked about here, against a made-up database; nothing leaves this process.
 */
const { db, people } = buildWorld() as unknown as {
  db: Record<string, Record<string, unknown>[]>
  people: Record<string, { id: string; role: string; is_super_admin: boolean; status: string }>
}
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://made-up.test')
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'made-up')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'made-up')

let homeOf: (id: string) => Promise<string>
let factsOf: (id: string) => Promise<AreaFacts | null>

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const reply = answer(db, { method: init?.method ?? 'GET', url, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: undefined })
    return Response.json(reply.body, { status: reply.status })
  })
  const { GET } = await import('@/app/api/auth/resolve-route/route')
  factsOf = (await import('@/lib/route-access.server')).loadAreaFacts
  homeOf = async (id) => {
    const token = `x.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.x`
    const res = await GET(new NextRequest('http://made-up.test/', { headers: { authorization: `Bearer ${token}` } }))
    expect(res.status).toBe(200)
    return (await res.json()).route
  }
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('where somebody belongs', () => {
  it.each(Object.keys(people))('%s is let into the area they are sent to', async (who) => {
    const person = people[who]
    const home = await homeOf(person.id)
    const facts = (await factsOf(person.id))!
    const area = getProtectedArea(home)
    if (area) expect(decideAreaAccess(area, home, facts)).toBe(true)
    // The admin guard in the browser goes by the same rule, from the same record.
    expect(home === '/admin').toBe(isPlatformAdmin(person))
    expect(facts.isSuperAdmin).toBe(isPlatformAdmin(person))
  })

  it('a suspended admin is not one, anywhere', async () => {
    expect(await homeOf(people.boss.id)).toBe('/admin')
    expect(await homeOf(people.bosssuspended.id)).toBe('/dashboard')
    expect(await homeOf(people.bossteacher.id)).toBe('/instructor')
  })

  it('no record, or half of one, is no admin', () => {
    for (const account of [null, undefined, {}, { is_super_admin: true }, { is_super_admin: null, status: 'active' }]) {
      expect(isPlatformAdmin(account)).toBe(false)
    }
  })
})

describe('sending somebody on', () => {
  let kept: Map<string, string>
  let went: string[]
  const tab = () => ({
    location: { assign: (to: string | URL) => void went.push(`${to}`), replace: (to: string | URL) => void went.push(`${to}`) },
    sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
  })
  /** A page load: the module starts afresh, and the tab's storage stays. */
  const load = async () => {
    vi.resetModules()
    return import('@/lib/enter')
  }
  beforeEach(() => {
    kept = new Map()
    went = []
  })

  it('twice, and not again when they keep coming back', async () => {
    const tries = []
    for (const at of [1_000, 30_000, 60_000, 90_000]) tries.push((await load()).sendHome('/instructor', tab(), at))
    expect(tries).toEqual([true, true, false, false])
    expect(went).toEqual(['/instructor', '/instructor'])
  })

  it('nor when they come back by way of another page', async () => {
    const tries = []
    for (const [i, to] of ['/institution/reports', '/dashboard', '/institution/reports', '/dashboard', '/institution/reports'].entries()) {
      tries.push((await load()).sendHome(to, tab(), 1_000 * (i + 1)))
    }
    expect(tries).toEqual([true, true, true, true, false])
  })

  it('again when they had arrived, or much later, or somewhere else', async () => {
    for (const at of [1_000, 1_500]) (await load()).sendHome('/instructor', tab(), at)
    ;(await load()).arrived(tab())
    expect((await load()).sendHome('/instructor', tab(), 2_000)).toBe(true)
    for (const at of [3_000, 3_500]) expect((await load()).sendHome('/admin', tab(), at)).toBe(true)
    expect((await load()).sendHome('/admin', tab(), 130_000)).toBe(true)
  })

  it('asked twice while the page is still leaving, it goes once and nothing is wrong', async () => {
    const { sendHome } = await load()
    expect([sendHome('/admin', tab(), 1_000), sendHome('/admin', tab(), 1_050)]).toEqual([true, true])
    expect(went).toEqual(['/admin'])
  })

  it('not at all when going round in circles could not be noticed', async () => {
    const closed = { ...tab(), sessionStorage: { getItem: () => { throw new Error('blocked') }, setItem: () => {}, removeItem: () => {} } }
    expect((await load()).sendHome('/admin', closed)).toBe(false)
    expect(went).toEqual([])
  })
})

it('whoever signs in or out gets a fresh page, not what the tab remembers', () => {
  const read = (path: string) => readFileSync(path, 'utf8')
  for (const file of ['hooks/useAuth.ts', 'components/providers/auth-provider.tsx']) {
    expect(read(file)).not.toMatch(/router\.|useRouter/)
  }
  // Only the way back to the sign-in form, where nobody is signed in.
  expect(read('app/auth/callback/page.tsx').match(/router\.\w+\('?[^)]*\)/g)?.every((go) => go.includes('/auth/login'))).toBe(true)
  for (const file of ['components/auth/RouteGuard.tsx', 'hooks/useAdminAuth.ts']) {
    expect(read(file).match(/router\.\w+\([^)]*\)/g)?.every((go) => go.includes('/auth/login'))).toBe(true)
  }
})
