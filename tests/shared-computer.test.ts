import { createElement } from 'react'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderPage } from './render-page'

/**
 * One computer, one pupil after another. Nobody starts in the last one's
 * account, and nothing they wrote is left behind.
 */
const RETURN = 'sabitek:return-to'

function store(): Storage {
  const kept = new Map<string, string>()
  return {
    get length() { return kept.size },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
  }
}
function computer(cookies: string[] = []) {
  const jar = new Map(cookies.map((c) => c.split('=') as [string, string]))
  const closing: (() => void)[] = []
  return {
    localStorage: store(),
    sessionStorage: store(),
    addEventListener: (_: 'pagehide', listener: () => void) => void closing.push(listener),
    close: () => closing.forEach((listener) => listener()),
    document: {
      get cookie() { return [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
      set cookie(text: string) {
        const [pair, ...rules] = text.split('; ')
        const [name, value] = pair.split('=')
        if (rules.includes('Max-Age=0')) jar.delete(name)
        else jar.set(name, value)
      },
    },
  }
}
const load = async () => {
  vi.resetModules()
  return import('@/lib/leave')
}

describe('signing out', () => {
  it('takes everything the site kept, whatever it is called', async () => {
    const { leave, hasLeft } = await load()
    const pc = computer()
    pc.localStorage.setItem('sabitek-lesson-draft-bio-1', 'my draft')
    pc.localStorage.setItem('something-a-later-page-keeps', 'my answers')
    pc.sessionStorage.setItem('sabitek-home:ada', '{}')
    expect(hasLeft()).toBe(false)
    await leave(async () => {}, pc)
    expect(hasLeft()).toBe(true)
    expect(pc.localStorage.getItem('sabitek-lesson-draft-bio-1')).toBeNull()
    expect(pc.localStorage.getItem('something-a-later-page-keeps')).toBeNull()
    expect(pc.sessionStorage.length).toBe(0)
    // Saved by a timer while the page was closing.
    pc.localStorage.setItem('sabitek-lesson-draft-bio-1', 'last words')
    pc.close()
    expect(pc.localStorage.getItem('sabitek-lesson-draft-bio-1')).toBeNull()
  })

  it.each([
    ['the connection is down', async () => ({ error: { message: 'Failed to fetch' } })],
    ['the library throws', async () => { throw new Error('no') }],
    ['nothing ever answers', () => new Promise(() => {})],
  ])('the session is gone from this computer even when %s', async (_, endSession) => {
    const { leave } = await load()
    const pc = computer(['sb-abc-auth-token.0=x', 'sb-abc-auth-token.1=y', 'theme=dark'])
    await leave(endSession, pc, 10)
    expect(pc.document.cookie).toBe('theme=dark')
  })

  it('storage that is blocked does not stop it', async () => {
    const { leave } = await load()
    const pc = computer(['sb-abc-auth-token=x'])
    const blocked = { ...pc, document: pc.document, get localStorage(): Storage { throw new Error('blocked') }, get sessionStorage(): Storage { throw new Error('blocked') } }
    await leave(async () => {}, blocked)
    expect(pc.document.cookie).toBe('')
  })
})

describe('the next one signing in', () => {
  it('after somebody who never signed out: starts clean, and still gets to where they were going', async () => {
    const { arrive } = await load()
    const pc = computer()
    arrive('ada', RETURN, pc)
    pc.localStorage.setItem('sabitek-lesson-draft-bio-1', 'hers')
    pc.sessionStorage.setItem('x', 'hers')
    pc.localStorage.setItem(RETURN, '/join/abc')
    arrive('bola', RETURN, pc)
    expect(pc.localStorage.getItem('sabitek-lesson-draft-bio-1')).toBeNull()
    expect(pc.sessionStorage.length).toBe(0)
    expect(pc.localStorage.getItem(RETURN)).toBe('/join/abc')
  })

  it('the same person again, session run out: their draft is still there', async () => {
    const { arrive } = await load()
    const pc = computer()
    arrive('ada', RETURN, pc)
    pc.localStorage.setItem('sabitek-lesson-draft-bio-1', 'hers')
    arrive('ada', RETURN, pc)
    expect(pc.localStorage.getItem('sabitek-lesson-draft-bio-1')).toBe('hers')
  })

  it('what another tab wrote after the sign-out goes too', async () => {
    const { arrive, leave } = await load()
    const pc = computer()
    arrive('ada', RETURN, pc)
    await leave(async () => {}, pc)
    pc.localStorage.setItem('late', 'hers')
    arrive('bola', RETURN, pc)
    expect(pc.localStorage.getItem('late')).toBeNull()
  })
})

/* ── What they see ── */

const auth = vi.hoisted(() => ({
  user: null as null | { id: string; email: string },
  userProfile: null as null | { full_name: string; role: string },
  homeRoute: '/dashboard',
  loading: false,
  signOut: vi.fn(async () => {}),
  refresh: vi.fn(),
}))
const session = vi.hoisted(() => ({ id: 'ada' }))
const went = vi.hoisted(() => [] as string[])
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => auth }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 't', user: { id: session.id } } } }) } } }))
vi.mock('@/lib/enter', () => ({ enter: (path: string) => void went.push(path) }))
vi.mock('next/navigation', () => ({
  useParams: () => ({ token: 'abc' }),
  useRouter: () => ({ push: (path: string) => void went.push(path) }),
  usePathname: () => '/dashboard',
}))
vi.mock('next/link', () => ({ default: ({ children, href, ...rest }: { children: unknown; href: string }) => createElement('a', { href, ...rest } as never, children as never) }))
vi.mock('@/components/layout/NotificationBell', () => ({ default: () => null }))

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
beforeEach(() => {
  went.length = 0
  session.id = 'ada'
  auth.signOut.mockClear()
  Object.assign(auth, { user: { id: 'ada', email: 'ada@school.test' }, userProfile: { full_name: 'Ada Obi', role: 'learner' }, homeRoute: '/dashboard' })
  vi.stubGlobal('window', { location: { pathname: '/join/abc' }, addEventListener: () => {}, removeEventListener: () => {} })
})
afterAll(() => vi.unstubAllGlobals())

describe('the invite page', () => {
  const invite = {
    invite: { is_usable: true }, cohort: { name: 'JSS2', enrollment_mode: 'invite_only' },
    program: { name: 'AI' }, institution: { name: 'FGC', type: 'school' },
  }
  const open = async (answer: () => Promise<Response>) => {
    vi.stubGlobal('fetch', vi.fn(answer))
    const { default: Page } = await import('@/app/join/[token]/page')
    const page = renderPage(createElement(Page))
    await settle()
    return page
  }

  it('says who is joining before the button, and lets them be somebody else', async () => {
    const page = await open(async () => Response.json({ data: invite }))
    const text = page.text()
    expect(text).toContain('You are signed in as Ada Obi (ada@school.test)')
    expect(text.indexOf('You are signed in as')).toBeLessThan(text.indexOf('Join Cohort'))
    page.press('Not you? Switch account')
    expect(auth.signOut).toHaveBeenCalledWith('/join/abc')
    page.close()
  })

  it('signed out: the way in comes back to this invite', async () => {
    Object.assign(auth, { user: null, userProfile: null })
    const page = await open(async () => Response.json({ data: invite }))
    expect(page.text()).not.toContain('signed in as')
    expect(page.all().map((n) => n.props.href).filter(Boolean)).toEqual([
      '/auth/login?redirect=%2Fjoin%2Fabc',
      '/auth/register?invite=abc&redirect=%2Fjoin%2Fabc',
    ])
    page.close()
  })

  it('somebody else signed in in another tab: nobody is joined, the page is shown again', async () => {
    const page = await open(async () => Response.json({ data: invite }))
    session.id = 'bola'
    page.press('Join Cohort')
    await settle()
    expect(went).toEqual(['/join/abc'])
    expect(fetch).toHaveBeenCalledTimes(1)
    page.close()
  })

  it('a passing fault can be tried again; a link that is gone cannot', async () => {
    let status = 500
    const page = await open(async () => (status === 200 ? Response.json({ data: invite }) : Response.json({}, { status })))
    expect(page.text()).toContain('Your link is still good')
    status = 200
    page.press('Try again')
    await settle()
    expect(page.text()).toContain('JSS2')
    page.close()
    status = 404
    const gone = await open(async () => Response.json({}, { status }))
    expect(gone.text()).toContain('invalid or has been removed')
    expect(() => gone.button('Try again')).toThrow()
    gone.close()
  })
})

describe('the menu at the top', () => {
  const open = async () => {
    const { default: Header } = await import('@/components/layout/header')
    return renderPage(createElement(Header))
  }
  const byLabel = (page: Awaited<ReturnType<typeof open>>, label: string) =>
    page.all().find((n) => String(n.props['aria-label'] ?? '').startsWith(label))!

  it('a pupil ends the period: who is signed in, then out to the sign-in page', async () => {
    const page = await open()
    const trigger = byLabel(page, 'Account menu')
    expect(trigger.props['aria-expanded']).toBe(false)
    trigger.props.onClick!()
    await settle()
    expect(byLabel(page, 'Account menu').props['aria-expanded']).toBe(true)
    page.press('End of period')
    await settle()
    expect(auth.signOut).not.toHaveBeenCalled()
    expect(page.text()).toContain('You are signed in as Ada Obi.')
    page.press('Yes, sign me out')
    expect(auth.signOut).toHaveBeenCalledWith('/auth/login')
    page.close()
  })

  it('"Sign out" is in the phone menu too', async () => {
    const page = await open()
    byLabel(page, 'Open menu').props.onClick!()
    await settle()
    page.press('Sign out')
    expect(auth.signOut).toHaveBeenCalledTimes(1)
    page.close()
  })

  it('staff have no "End of period"', async () => {
    for (const homeRoute of ['/instructor', '/institution/dashboard', '/institution/cohorts', '/institution/reports']) {
      Object.assign(auth, { homeRoute })
      const page = await open()
      byLabel(page, 'Account menu').props.onClick!()
      await settle()
      expect(page.text()).toContain('Sign out')
      expect(page.text()).not.toContain('End of period')
      page.close()
    }
  })
})
