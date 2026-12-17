import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MEMBERSHIP_HANDOVER_MS, fetchMyMembership, forgetMyMembership } from '@/lib/my-membership'

const ROOT = process.cwd()
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const posix = (p: string) => p.split(sep).join('/')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name)
    if (statSync(join(ROOT, rel)).isDirectory()) out.push(...sourceFiles(rel))
    else if (/\.tsx?$/.test(name)) out.push(posix(relative(ROOT, join(ROOT, rel))))
  }
  return out
}

/**
 * Measured on production on 2026-12-17 with a signed-in organisation admin:
 * every organisation page asked for the same membership twice, one request
 * after the other, before fetching its own data. Content appeared after 3.1
 * to 4.3 seconds, most of it spent waiting on that chain.
 */
describe('the organisation membership is asked for once', () => {
  type Answer = { status: number; body: unknown }
  let pending: Array<{ url: string; token: string; settle: (a: Answer) => void; fail: () => void }>

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    forgetMyMembership()
    pending = []
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init: { headers: { Authorization: string } }) => {
        return new Promise((resolve, reject) => {
          pending.push({
            url,
            token: init.headers.Authorization,
            settle: ({ status, body }) =>
              resolve({
                ok: status >= 200 && status < 300,
                status,
                text: async () => JSON.stringify(body),
              }),
            fail: () => reject(new TypeError('Failed to fetch')),
          })
        })
      })
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  const member = { id: 'm1', role: 'institution_admin', institution_id: 'i1', institution: { name: 'School' } }

  it('the guard and the page behind it share one request', async () => {
    const guard = fetchMyMembership('token-a')
    const page = fetchMyMembership('token-a')
    expect(pending).toHaveLength(1)
    expect(pending[0].url).toBe('/api/institutions/my-membership')
    expect(pending[0].token).toBe('Bearer token-a')

    pending[0].settle({ status: 200, body: member })
    const [a, b] = await Promise.all([guard, page])
    expect(a.ok).toBe(true)
    expect(a.status).toBe(200)
    expect(await b.json()).toEqual(member)
  })

  it('each caller gets its own copy of the answer', async () => {
    const first = fetchMyMembership('token-a')
    pending[0].settle({ status: 200, body: member })
    const one = await (await first).json()
    one.institution.name = 'changed by one page'

    const two = await (await fetchMyMembership('token-a')).json()
    expect(two.institution.name).toBe('School')
  })

  it('a page that mounts just after the answer arrived is handed that answer', async () => {
    const guard = fetchMyMembership('token-a')
    pending[0].settle({ status: 200, body: member })
    await guard

    vi.advanceTimersByTime(MEMBERSHIP_HANDOVER_MS - 1)
    await fetchMyMembership('token-a')
    expect(pending).toHaveLength(1)
  })

  it('the hand-over is timed from when the answer arrived, not from when it was asked', async () => {
    const guard = fetchMyMembership('token-a')
    vi.advanceTimersByTime(20_000) // a slow connection
    pending[0].settle({ status: 200, body: member })
    await guard

    vi.advanceTimersByTime(1_000)
    await fetchMyMembership('token-a')
    expect(pending).toHaveLength(1)
  })

  it('a page opened later asks the server again, so it never shows an old organisation', async () => {
    const first = fetchMyMembership('token-a')
    pending[0].settle({ status: 200, body: member })
    await first

    vi.advanceTimersByTime(MEMBERSHIP_HANDOVER_MS)
    void fetchMyMembership('token-a')
    expect(pending).toHaveLength(2)
  })

  it('after the organisation is edited the kept answer is dropped', async () => {
    const first = fetchMyMembership('token-a')
    pending[0].settle({ status: 200, body: member })
    await first

    forgetMyMembership()
    void fetchMyMembership('token-a')
    expect(pending).toHaveLength(2)
  })

  it('a "not a member" answer is passed on but never kept', async () => {
    const first = fetchMyMembership('token-a')
    pending[0].settle({ status: 404, body: { error: 'No institution membership found' } })
    const answer = await first
    expect(answer.ok).toBe(false)
    expect(answer.status).toBe(404)

    // They accept an invite a moment later: the next page must ask again.
    void fetchMyMembership('token-a')
    expect(pending).toHaveLength(2)
  })

  it('a failed request rejects like fetch does and is not kept', async () => {
    const first = fetchMyMembership('token-a')
    pending[0].fail()
    await expect(first).rejects.toThrow('Failed to fetch')

    void fetchMyMembership('token-a')
    expect(pending).toHaveLength(2)
  })

  it('one person is never handed the previous person\'s membership', async () => {
    const a = fetchMyMembership('token-a')
    pending[0].settle({ status: 200, body: member })
    await a

    const b = fetchMyMembership('token-b')
    expect(pending).toHaveLength(2)
    expect(pending[1].token).toBe('Bearer token-b')
    pending[1].settle({ status: 404, body: {} })
    expect((await b).ok).toBe(false)
  })

  it('an older answer that arrives late does not replace a newer question', async () => {
    const a = fetchMyMembership('token-a')
    const b = fetchMyMembership('token-b')
    pending[0].settle({ status: 200, body: member })
    await a

    // token-b is still in flight and still the current question.
    void fetchMyMembership('token-b')
    expect(pending).toHaveLength(2)
    pending[1].settle({ status: 200, body: { ...member, id: 'm2' } })
    expect((await (await b).json()).id).toBe('m2')
  })

  it('no organisation page or guard asks with its own fetch any more', () => {
    const askers = [...sourceFiles('app/institution'), 'components/auth/RouteGuard.tsx'].filter((file) =>
      /fetch\(\s*['"`]\/api\/institutions\/my-membership/.test(read(file))
    )
    expect(askers).toEqual([])
  })

  it('the guard starts the lookup alongside the sign-in check, once per visit', () => {
    const guard = read('components/auth/RouteGuard.tsx')
    const headStart = guard.slice(guard.indexOf('const headStart = useRef(false)'), guard.indexOf('const [stayFor'))
    expect(headStart).toContain("require !== 'institution'")
    expect(headStart).toContain('headStart.current = true')
    expect(headStart).toContain('fetchMyMembership(session.access_token)')
    // It must not wait for the profile or the home route.
    expect(headStart).not.toMatch(/userProfile|homeRoute|loading/)
  })

  it('editing the organisation drops the kept answer', () => {
    const settings = read('app/institution/settings/page.tsx')
    expect(settings.match(/forgetMyMembership\(\)/g)).toHaveLength(2) // details and logo
  })
})

describe('the organisation dashboard loads its lists together', () => {
  it('asks for the team and the pending invites at the same time', () => {
    const page = read('app/institution/dashboard/page.tsx')
    expect(page).toContain('await Promise.all([loadMembers(), loadInvites()])')
  })
})

/**
 * Measured on production: the lesson page asked for the same lesson three
 * times and the catalogue for the same list twice, because both reloaded
 * whenever the sign-in state was announced again.
 */
describe('a page loads its data once per person', () => {
  it('the second sign-in provider keeps the same user object for the same person', () => {
    const provider = read('components/providers/auth-provider.tsx')
    expect(provider).toContain('current && next && current.id === next.id ? current : next')
    expect(provider).not.toMatch(/\bsetUserState\(session/)
  })

  it('the catalogue reloads when the person changes, not when anything about sign-in changes', () => {
    const page = read('app/courses/page.tsx')
    expect(page).toMatch(/useEffect\(\(\) => \{\s*if \(userId\) fetchCourses\(\)\s*\}, \[userId\]\)/)
  })
})

/**
 * Seen on production on 2026-12-17: 10 of 14 course covers on the catalogue
 * were broken because Vercel's image resizer answered 402 (allowance used up).
 */
describe('course covers do not depend on the image resizing allowance', () => {
  it('serves images as stored', () => {
    expect(read('next.config.ts')).toMatch(/images: \{[\s\S]*?unoptimized: true,/)
  })
})
