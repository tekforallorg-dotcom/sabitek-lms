import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MEMBERSHIP_HANDOVER_MS,
  MEMBERSHIP_JOIN_MS,
  fetchMyMembership,
  forgetMyMembership,
} from '@/lib/my-membership'
import { makeSmallCover, smallSize } from '@/lib/course-covers'
import imageLoader, { BLANK_IMAGE, IMAGE_HOSTS, isAllowedImage } from '@/lib/image-loader'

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
  let pending: Array<{
    url: string
    token: string
    settle: (a: Answer) => void
    fail: () => void
    cutOff: () => void
  }>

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
            // The answer starts arriving, then the connection drops.
            cutOff: () =>
              resolve({ ok: true, status: 200, text: async () => Promise.reject(new TypeError('network error')) }),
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

  it('nobody waits behind a lookup that looks stuck', async () => {
    void fetchMyMembership('token-a').catch(() => {})
    vi.advanceTimersByTime(MEMBERSHIP_JOIN_MS - 1)
    void fetchMyMembership('token-a').catch(() => {})
    expect(pending).toHaveLength(1) // still joined

    vi.advanceTimersByTime(1)
    const fresh = fetchMyMembership('token-a')
    expect(pending).toHaveLength(2) // asks afresh

    // The stuck one finally fails: it must not disturb the fresh question.
    pending[0].fail()
    pending[1].settle({ status: 200, body: member })
    expect((await fresh).ok).toBe(true)
    await fetchMyMembership('token-a')
    expect(pending).toHaveLength(2)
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

  it('an answer whose body could not be read fails and is not kept', async () => {
    const first = fetchMyMembership('token-a')
    pending[0].cutOff()
    await expect(first).rejects.toThrow('network error')

    void fetchMyMembership('token-a')
    expect(pending).toHaveLength(2)
  })

  it('a form that is saved back is filled from its own request, never one on hand', async () => {
    const dashboard = fetchMyMembership('token-a')
    pending[0].settle({ status: 200, body: member })
    await dashboard

    // Someone else edits the organisation; the settings page opens a moment later.
    const settings = fetchMyMembership('token-a', { fresh: true })
    expect(pending).toHaveLength(2)
    pending[1].settle({ status: 200, body: { ...member, institution: { name: 'Renamed' } } })
    expect((await (await settings).json()).institution.name).toBe('Renamed')

    // And it does not join a lookup that is still in flight either.
    void fetchMyMembership('token-a', { fresh: true })
    void fetchMyMembership('token-a', { fresh: true })
    expect(pending).toHaveLength(4)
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

  it('the settings form always asks afresh', () => {
    const settings = read('app/institution/settings/page.tsx')
    expect(settings).toContain('fetchMyMembership(session.access_token, { fresh: true })')
    expect(settings.match(/fetchMyMembership\(/g)).toHaveLength(1)
  })

  it('editing the organisation drops the kept answer', () => {
    const settings = read('app/institution/settings/page.tsx')
    expect(settings.match(/forgetMyMembership\(\)/g)).toHaveLength(2) // details and logo
  })
})

describe('the organisation dashboard loads its lists together', () => {
  it('asks for the team and the pending invites at the same time, and does not wait for the invites', () => {
    const page = read('components/institution/OldDashboard.tsx')
    expect(page).toMatch(/\s{4}loadInvites\(\)\s+await loadMembers\(\)/)
  })
})

/**
 * Measured on production: the catalogue asked for the same list twice,
 * because it reloaded whenever anything about the sign-in state changed.
 */
describe('a page loads its data once per person', () => {
  it('the admin area still sees every session announcement (a suspended admin is re-checked)', () => {
    // An earlier draft kept one user object per person inside the provider.
    // The admin check re-runs when that object changes, so the provider must
    // keep passing on what Supabase announces.
    const provider = read('components/providers/auth-provider.tsx')
    expect(provider.match(/setUser\(session\?\.user \?\? null\)/g)).toHaveLength(2)
    expect(read('hooks/useAdminAuth.ts')).toMatch(/\}, \[[^\]]*\buser\b[^\]]*\]\)/)
  })

  it('the lesson page still listens for the sign-in and for the tab being looked at again', () => {
    // The reload on focus is what picks up notes saved in another tab, so it
    // stays. What it may not do is tested in tests/lesson-page.test.ts: blank
    // the lesson, replace what is being typed, or mix up two people.
    const page = read('app/courses/[slug]/lessons/[lessonSlug]/page.tsx')
    expect(page).toContain('}, [user, authLoading, params.slug, params.lessonSlug])')
  })

  it('the catalogue reloads when the person changes, not when anything about sign-in changes', () => {
    const page = read('app/courses/page.tsx')
    expect(page).toMatch(
      /useEffect\(\(\) => \{\s*const ticket = \{ live: true \}\s*if \(userId\) fetchCourses\(userId, ticket\)[\s\S]{0,200}\}, \[userId\]\)/
    )
  })

  it('a catalogue request that fails gets one more try before the page gives up', () => {
    const page = read('app/courses/page.tsx')
    expect(page).toMatch(
      /if \(!loaded && attempt === 0\) \{\s*setTimeout\(\(\) => fetchCourses\(forUser, ticket, 1\), 2000\)\s*return\s*\}\s*setFailed\(!loaded\)\s*setCoursesLoading\(false\)/
    )
  })

  it('an answer or retry for an earlier person is never drawn over the current catalogue', () => {
    const page = read('app/courses/page.tsx')
    const loader = page.slice(page.indexOf('const fetchCourses = async'), page.indexOf('let filtered = courses'))
    // Checked on entry (the retry), after reading the session, after the
    // request, after reading the body, and before the retry is scheduled.
    expect(loader.match(/if \(stale\(\)\) return/g)).toHaveLength(5)
    expect(loader.indexOf('if (stale()) return')).toBeLessThan(loader.indexOf('getSession'))
    // The body is only drawn after the last check.
    expect(loader).toMatch(/await res\.json\(\)\s*if \(stale\(\)\) return\s*const list/)
    // Only this person's session is used to ask.
    expect(loader).toContain('if (session && session.user.id === forUser) {')
    // Staleness is per load, not per person: coming back as the same person
    // does not make an old answer valid again.
    expect(loader).toContain('const stale = () => !ticket.live')
    // Leaving, or the person changing, marks everything in flight as stale.
    expect(loader).toMatch(/return \(\) => \{[\s\S]{0,120}ticket\.live = false\s*\}/)
  })

  it('the previous person\'s catalogue is cleared before the next one loads', () => {
    const page = read('app/courses/page.tsx')
    const loader = page.slice(page.indexOf('const fetchCourses = async'), page.indexOf('let loaded = false'))
    expect(loader).toMatch(/if \(attempt === 0\) \{[\s\S]*setCourses\(\(shown\) => \(shown\.length \? \[\] : shown\)\)[\s\S]*setCoursesLoading\(true\)\s*\}/)
    // Before anything is awaited.
    expect(loader).not.toContain('await')
  })
})

/**
 * Seen on production on 2026-12-17: 10 of 14 course covers on the catalogue
 * were broken because Vercel's image resizer answered 402 (allowance used up).
 */
describe('course covers do not depend on the image resizing allowance', () => {
  const cover =
    'https://jlylhwytecmhpaekffws.supabase.co/storage/v1/object/public/course-materials/course-covers/a.jpg'

  it('next/image uses the site loader, not the resizer', () => {
    const config = read('next.config.ts')
    expect(config).toMatch(/loader: 'custom',\s*loaderFile: '\.\/lib\/image-loader\.ts',/)
    expect(config).not.toContain('unoptimized')
  })

  it('a stored cover is loaded from where it is stored, whatever the width', () => {
    expect(imageLoader({ src: cover, width: 640 })).toBe(cover)
    expect(imageLoader({ src: cover, width: 1920, quality: 75 })).toBe(cover)
    expect(imageLoader({ src: '/logo.png', width: 64 })).toBe('/logo.png')
    expect(imageLoader({ src: 'https://lh3.googleusercontent.com/a/photo', width: 40 })).toBe(
      'https://lh3.googleusercontent.com/a/photo'
    )
  })

  it('a cover stored with a small copy is loaded small, except where it is shown wide', () => {
    const sized = cover.replace('course-covers/', 'course-covers/sized/')
    expect(imageLoader({ src: sized, width: 128 })).toBe(`${sized}.small.webp`)
    // A card on a phone with three pixels to the point.
    expect(imageLoader({ src: sized, width: 1200 })).toBe(`${sized}.small.webp`)
    expect(imageLoader({ src: sized, width: 1920 })).toBe(sized)
    // Only the folder that promises a copy, and never a copy of a copy.
    for (const other of [`${sized}.small.webp`, `${sized}?v=1`, '/course-covers/sized/a.jpg', sized.replace('course-materials', 'avatars')]) {
      expect(imageLoader({ src: other, width: 128 }), other).toBe(other)
    }
    const outside = 'https://evil.example/course-materials/course-covers/sized/a.jpg'
    expect(imageLoader({ src: outside, width: 128 })).toBe(BLANK_IMAGE)
  })

  it('the small copy fits 960 by 960, keeps its shape and is never enlarged', async () => {
    expect([smallSize(4000, 3000), smallSize(3000, 4000), smallSize(300, 200), smallSize(5000, 1)]).toEqual([
      { width: 960, height: 720 }, { width: 720, height: 960 }, { width: 300, height: 200 }, { width: 960, height: 1 },
    ])
    // A browser that cannot make one: the original is used.
    expect(await makeSmallCover(new Blob(['x']))).toBeNull()
  })

  it('an address outside the allowed hosts never reaches the browser', () => {
    const hostile = [
      'https://evil.example/track.gif',
      '//evil.example/track.gif',
      '/\\evil.example/track.gif',
      'http://jlylhwytecmhpaekffws.supabase.co/storage/v1/object/public/a.jpg',
      'https://jlylhwytecmhpaekffws.supabase.co.evil.example/storage/v1/object/public/a.jpg',
      'https://jlylhwytecmhpaekffws.supabase.co@evil.example/storage/v1/object/public/a.jpg',
      'https://jlylhwytecmhpaekffws.supabase.co/rest/v1/users',
      'https://jlylhwytecmhpaekffws.supabase.co:8443/storage/v1/object/public/a.jpg',
      'javascript:alert(1)',
      'not a url',
      '',
      // Browsers drop tabs and line breaks and read a backslash as a slash.
      '/\t/evil.example/track.gif',
      '/\n/evil.example/track.gif',
      '/\r/evil.example/track.gif',
      '\t//evil.example/track.gif',
      ' //evil.example/track.gif',
      '/ok/..\\evil.example',
      'https://jlylhwytecmhpaekffws.supabase.co\\@evil.example/storage/v1/object/public/a.jpg',
      // A space would start a second srcset entry.
      `${cover} 1w, https://evil.example/track.gif`,
      `${cover} https://evil.example/track.gif`,
      `${cover} https://evil.example/track.gif`,
      '/logo.png 1w, https://evil.example/track.gif',
      // A comma at the end closes the srcset entry, leaving the width as a second one.
      '/a,',
      '/a,,',
      `${cover},`,
      `${cover}?x=1,`,
      `${cover}#,`,
    ]
    for (const src of hostile) {
      expect(isAllowedImage(src), src).toBe(false)
      expect(imageLoader({ src, width: 40 }), src).toBe(BLANK_IMAGE)
    }
  })

  it('what the loader returns can never add a second srcset entry or leave the allowed hosts', () => {
    const tricky = [
      `${cover},https://evil.example/track.gif`,
      `${cover}?next=https://evil.example/`,
      `${cover}#https://evil.example/`,
      'https://JLYLHWYTECMHPAEKFFWS.supabase.co/storage/v1/object/public/a.jpg',
      'https://jlylhwytecmhpaekffws.supabase.co/storage/v1/object/../../../rest/v1/users',
      '/logo,https://evil.example/x.png',
    ]
    for (const src of tricky) {
      const out = imageLoader({ src, width: 40 })
      expect(out, src).not.toMatch(/\s/)
      expect(out.endsWith(','), src).toBe(false)
      if (out === BLANK_IMAGE) continue
      if (out.startsWith('/')) {
        expect(out, src).toMatch(/^\/[^/\\]/)
        continue
      }
      const url = new URL(out)
      expect(url.hostname, src).toBe('jlylhwytecmhpaekffws.supabase.co')
      expect(url.pathname.startsWith('/storage/v1/object/'), src).toBe(true)
    }
  })

  it('the loader and next.config.ts allow the same hosts', () => {
    const config = read('next.config.ts')
    const configured = [...config.matchAll(/hostname: '([^']+)'/g)].map((m) => m[1]).sort()
    expect(configured).toEqual(IMAGE_HOSTS.map((h) => h.hostname).sort())
  })
})
