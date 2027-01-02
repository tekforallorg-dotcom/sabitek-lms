/**
 * One record of who this is, in which role and in which organisation: with the
 * real guard, the real shared sign-in state and the real pages. Only the
 * server, the router and the sign-in library are made up.
 */
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderPage } from './render-page'

type Role = 'institution_admin' | 'program_manager' | 'facilitator' | 'learner'
const MENU = [{ label: 'Home', href: '/' }]
const ROUTE: Record<Role, string> = { institution_admin: '/institution/dashboard', program_manager: '/institution/dashboard', facilitator: '/institution/cohorts', learner: '/dashboard' }

const world = vi.hoisted(() => ({
  path: '/institution/dashboard',
  /** What each route answers next, by its name: a function of nothing, read when it is asked. */
  server: {} as Record<string, () => unknown>,
  asked: [] as string[],
  sentTo: [] as string[],
  boss: false,
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: () => {}, push: () => {} }), usePathname: () => world.path }))
vi.mock('next/link', () => ({ default: 'a' }))
vi.mock('next/image', () => ({ default: 'img' }))
vi.mock('@/lib/enter', () => ({ CLOSED_PAGE: '/auth/login?closed=1', enter: () => {}, arrived: () => {}, sendHome: (to: string) => (world.sentTo.push(to), true) }))
vi.mock('@/lib/leave', () => ({ arrive: () => {}, leave: async () => {}, hasLeft: () => false }))
vi.mock('@/lib/supabase', () => {
  const session = { access_token: 'ada', user: { id: 'ada', email: 'ada@example.com' } }
  const one = { select: () => one, eq: () => one, single: async () => ({ data: { id: 'ada', full_name: 'Ada Obi', role: 'learner', status: 'active', is_super_admin: world.boss }, error: null }) }
  return { supabase: { auth: { getSession: async () => ({ data: { session }, error: null }), onAuthStateChange: () => {} }, from: () => one } }
})
vi.mock('@/components/institution/OldDashboard', () => ({ default: () => 'THE OLD PAGE' }))
vi.mock('@/components/dashboard/OldDashboard', () => ({ default: () => 'THE OLD PAGE' }))
vi.mock('@/components/ui/SabiLoader', () => ({ SabiPageLoader: () => 'LOADING' }))

const resolved = (role: Role, organisation = 'o1') => ({ route: ROUTE[role], display_role: null, institution_name: null, menu: role === 'facilitator' ? null : MENU, place: { role, organisation } })
const member = (role: Role, organisation = 'o1') => ({ role, institution_id: organisation })
const figures = (role: Role, organisation = 'o1') =>
  role === 'facilitator' ? { look: 'old' } : {
    look: 'new', role, organisation: { id: organisation, name: `Centre ${organisation}` }, changed: false,
    words: { lesson: 'lesson', lessons: 'lessons', learner: 'learner', learners: 'learners', course: 'course', courses: 'courses', instructor: 'instructor' },
    plan: { v: 1, screen: 'home', text: 'normal', blocks: [{ id: 'next_step', size: 'full' }] },
    choices: [],
    figures: { next_step: role === 'learner' ? { for: 'learner', step: { kind: 'browse' }, also: [], today: null, unsure: false } : { kind: 'good', learners: role === 'institution_admin' ? 99 : 7, learned: 1 } },
  }

const settle = async () => { for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(20) }
let back: (() => void)[] = []
let drawn: ReturnType<typeof renderPage> | null = null
/** What was ever on the page, and not only at the end. */
let seen = ''

async function open(layout: () => Promise<{ default: (props: { children: ReactNode }) => ReactNode }>, page: () => Promise<{ default: () => ReactNode }>) {
  const [{ default: Layout }, { default: Page }] = [await layout(), await page()]
  drawn = renderPage(createElement(Layout, null, createElement(Page)))
  const look = setInterval(() => { seen += `${drawn?.text()}\n` }, 1)
  await settle()
  return () => clearInterval(look)
}
const organisation = () => open(() => import('@/app/institution/layout'), () => import('@/app/institution/dashboard/page'))
const learner = () => open(() => import('@/app/dashboard/layout'), () => import('@/app/dashboard/page'))

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  back = []
  seen = ''
  Object.assign(world, { path: '/institution/dashboard', asked: [], sentTo: [], boss: false })
  const kept = new Map([['sabitek-home:ada', JSON.stringify({ route: '/institution/dashboard', displayRole: null, institutionName: null, menu: MENU, at: Date.now() })]])
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) }
  vi.stubGlobal('window', { get location() { return { pathname: world.path } }, innerWidth: 1200, scrollTo: () => {}, addEventListener: () => {}, removeEventListener: () => {}, sessionStorage: storage, localStorage: storage })
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: (_: string, tell: () => void) => void back.push(tell), removeEventListener: (_: string, tell: () => void) => void (back = back.filter((one) => one !== tell)) })
  vi.stubGlobal('fetch', async (path: string) => {
    const name = path.split('?')[0].split('/').pop()!
    world.asked.push(name)
    const answer = await world.server[name]()
    return answer === null ? Response.json({ error: 'No' }, { status: 404 }) : Response.json(answer)
  })
})
afterEach(async () => {
  drawn?.close()
  await settle()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const all = (role: Role, organisation = 'o1') => ({ 'resolve-route': () => resolved(role, organisation), 'my-membership': () => member(role, organisation), home: () => figures(role, organisation) })

describe('who this is', () => {
  it('everybody agrees: each is asked once, and the page is there', async () => {
    world.server = all('institution_admin')
    const stop = await organisation()
    stop()
    expect(drawn!.text()).toContain('1 of 99 learners')
    expect([...world.asked].sort()).toEqual(['home', 'my-membership', 'resolve-route'])
  })

  it('both early answers say administrator and the guard then says manager: the administrator’s page is never shown', async () => {
    let asks = 0
    world.server = {
      // The early figures and the first word are from before; whatever is asked from then on is not.
      'resolve-route': () => resolved(asks++ === 0 ? 'institution_admin' : 'program_manager'),
      'my-membership': () => member('program_manager'),
      home: () => figures(world.asked.filter((one) => one === 'home').length === 1 ? 'institution_admin' : 'program_manager'),
    }
    const stop = await organisation()
    stop()
    expect(seen).not.toMatch(/of 99|Settings/)
    expect(drawn!.text()).toContain('1 of 7 learners')
    expect([...world.asked].sort()).toEqual(['home', 'home', 'my-membership', 'resolve-route', 'resolve-route'])
  })

  it('the guard is heard first and resolve-route brings the older word: not believed either', async () => {
    let asks = 0
    const late = resolved('institution_admin')
    world.server = {
      'resolve-route': () => (asks++ === 0 ? late : resolved('program_manager')),
      'my-membership': () => member('program_manager'),
      home: () => figures(world.asked.filter((one) => one === 'home').length === 1 ? 'institution_admin' : 'program_manager'),
    }
    const real = fetch
    vi.stubGlobal('fetch', async (path: string) => {
      const answer = await real(path)
      if (path.includes('resolve-route') && asks === 1) await new Promise((go) => setTimeout(go, 30))
      return answer
    })
    const stop = await organisation()
    stop()
    expect(seen).not.toMatch(/of 99|Settings/)
    expect(drawn!.text()).toContain('1 of 7 learners')
  })

  it.each([
    ['another role', 'program_manager', 'o1', '1 of 7 learners'],
    ['another organisation', 'institution_admin', 'o2', 'Centre o2'],
  ] as const)('changes while the page is open and idle (%s): the figures go at once, and those of now are asked for', async (_, role, where, now) => {
    world.server = all('institution_admin')
    const stop = await organisation()
    expect(drawn!.text()).toContain('Centre o1')
    world.server = all(role, where)
    let figuresCame: () => void = () => {}
    const real = fetch
    vi.stubGlobal('fetch', async (path: string) => {
      if (path.includes('/api/home')) await new Promise<void>((go) => { figuresCame = go })
      return real(path)
    })
    world.asked.length = 0
    // Nothing is pressed: the answer comes by way of coming back to the tab.
    await vi.advanceTimersByTimeAsync(60_000)
    back.forEach((tell) => tell())
    await settle()
    expect(drawn!.text()).toBe('LOADING')
    figuresCame()
    await settle()
    stop()
    expect(drawn!.text()).toContain(now)
    expect(world.asked).toEqual(['resolve-route', 'home'])
  })

  it('a learner put on a team leaves the learner’s page, and its figures with it', async () => {
    world.path = '/dashboard'
    world.server = all('learner')
    const stop = await learner()
    expect(drawn!.text()).toContain('Find your first course')
    world.server = all('institution_admin')
    await vi.advanceTimersByTimeAsync(60_000)
    back.forEach((tell) => tell())
    await settle()
    stop()
    expect(world.sentTo).toContain('/institution/dashboard')
    expect(drawn!.text()).toBe('LOADING')
    expect(seen).not.toContain('of 99')
  })

  it('a manager made facilitator goes to where a facilitator’s work starts', async () => {
    world.server = all('program_manager')
    const stop = await organisation()
    world.server = all('facilitator')
    await vi.advanceTimersByTimeAsync(60_000)
    back.forEach((tell) => tell())
    await settle()
    stop()
    expect(world.sentTo).toEqual(['/institution/cohorts'])
    expect(drawn!.text()).toBe('LOADING')
  })

  it('the same confirmed again changes nothing on the screen, and no figures are asked for', async () => {
    world.server = all('institution_admin')
    const stop = await organisation()
    const before = drawn!.all().length
    const { confirmPlace } = await import('@/hooks/useAuth')
    seen = ''
    world.asked.length = 0
    confirmPlace('ada', { role: 'institution_admin', organisation: 'o1' })
    await settle()
    expect(world.asked).toEqual([])
    await vi.advanceTimersByTimeAsync(60_000)
    back.forEach((tell) => tell())
    await settle()
    stop()
    expect(world.asked).toEqual(['resolve-route'])
    expect(seen).not.toContain('LOADING')
    expect(drawn!.all().length).toBe(before)
  })
})

/** The tab is come back to, a minute later: the only thing that asks on an idle page. */
const comeBack = async () => {
  await vi.advanceTimersByTimeAsync(60_000)
  back.forEach((tell) => tell())
  await settle()
}
const never = () => new Promise(() => {})
const LIMIT = 30_000
const pages = [
  ['the organisation’s home', '/institution/dashboard', organisation, 'institution_admin', 'Centre o1'],
  ['the learner’s home', '/dashboard', learner, 'learner', 'Find your first course'],
] as const

describe('nothing waits without end', () => {
  it.each(pages)('%s: who this is, asked again and never answered, ends in "Try again", and that asks anew', async (_, path, openIt, role, theirs) => {
    world.path = path
    world.server = all(role)
    const stop = await openIt()
    expect(drawn!.text()).toContain(theirs)
    // Somebody else who asked the server heard something different; what it says when it is asked for hangs.
    const { confirmPlace } = await import('@/hooks/useAuth')
    let late: (answer: unknown) => void = () => {}
    world.server['resolve-route'] = () => new Promise((answer) => { late = answer })
    confirmPlace('ada', { role: 'viewer', organisation: 'o9' })
    await settle()
    expect(drawn!.text()).toBe('LOADING')
    await vi.advanceTimersByTimeAsync(LIMIT)
    expect(drawn!.text()).toContain('We could not open your page.')
    // Not behind the one that hangs.
    world.server = all(role, 'o2')
    drawn!.press('Try again')
    await settle()
    expect(drawn!.text()).toContain(role === 'learner' ? theirs : 'Centre o2')
    // And that one, when it comes at last, is overtaken.
    world.asked.length = 0
    late(resolved(role, 'o1'))
    await settle()
    stop()
    const { confirmedNow } = await import('@/hooks/useAuth')
    expect(confirmedNow()).toMatchObject({ place: { role, organisation: 'o2' } })
    expect(drawn!.text()).toContain('Centre o2')
    expect(world.asked).toEqual([])
  })

  it.each(pages)('%s: the same when the page opens, and the figures are what hangs', async (_, path, openIt, role) => {
    world.path = path
    world.server = { ...all(role), home: never }
    const stop = await openIt()
    await vi.advanceTimersByTimeAsync(LIMIT)
    await settle()
    stop()
    expect(drawn!.text()).toContain('We could not open your page.')
  })

  /** Something on the open page that reads its figures again, and nothing else. */
  const lookAgain: Record<string, () => void> = {
    '/institution/dashboard': () => drawn!.press('Try again'),
    '/dashboard': () => drawn!.press('Check for courses'),
  }
  /** As they open: with a part that can be read again by hand. */
  const withAPart = (role: Role, organisation = 'o1') => {
    const home = figures(role, organisation) as Record<string, any>
    return role === 'learner'
      ? { ...home, figures: { next_step: { for: 'learner', step: { kind: 'no_courses', cohort: 'Spring group' }, also: [], today: null, unsure: false } } }
      : { ...home, plan: { ...home.plan, blocks: [...home.plan.blocks, { id: 'team', size: 'full' }] }, figures: { ...home.figures, team: null } }
  }

  it.each(pages)('%s: the figures read again are of another role, and the route answer never comes: the old ones go at once, and do not come back', async (_, path, openIt, role) => {
    world.path = path
    world.server = { ...all(role), home: () => withAPart(role) }
    const stop = await openIt()
    expect(drawn!.text()).toContain('Centre o1')
    world.server = { ...world.server, 'resolve-route': never, home: () => withAPart(role === 'learner' ? 'learner' : 'program_manager', role === 'learner' ? 'o2' : 'o1') }
    world.asked.length = 0
    lookAgain[path]()
    await settle()
    expect(drawn!.text()).toBe('LOADING')
    await vi.advanceTimersByTimeAsync(LIMIT - 1_000)
    expect(drawn!.text()).toBe('LOADING')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(drawn!.text()).toContain('We could not open your page.')
    // The page and the screen around it do not both set about it.
    expect(world.asked).toEqual(['home', 'resolve-route'])
    await vi.advanceTimersByTimeAsync(120_000)
    expect(drawn!.text()).toContain('We could not open your page.')
    world.server = all(role, 'o2')
    drawn!.press('Try again')
    await settle()
    stop()
    expect(drawn!.text()).toContain('Centre o2')
  })

  it.each(pages)('%s: read again and simply not answered: the page stays as it is', async (_, path, openIt, role) => {
    world.path = path
    world.server = { ...all(role), home: () => withAPart(role) }
    const stop = await openIt()
    const before = drawn!.all().length
    seen = ''
    for (const home of [() => { throw new TypeError('Failed to fetch') }, () => null, never]) {
      world.server.home = home
      world.asked.length = 0
      lookAgain[path]()
      await vi.advanceTimersByTimeAsync(LIMIT + 1_000)
      await settle()
      expect(drawn!.text()).toContain('Centre o1')
      expect(world.asked).toEqual(['home'])
    }
    stop()
    expect(seen).not.toMatch(/LOADING|We could not open your page/)
    expect(drawn!.all().length).toBeGreaterThanOrEqual(before)
  })

  it('the limit is one for all of it, not one for each question', async () => {
    world.server = all('institution_admin')
    const stop = await organisation()
    const slow = <T,>(value: T) => new Promise<T>((go) => setTimeout(() => go(value), 20_000))
    let turn = 0
    // Each answer comes in time, and none agrees with the one before.
    world.server = { ...world.server, 'resolve-route': () => slow(resolved('program_manager')), home: () => slow(figures('institution_admin', `o${++turn}`)) }
    await comeBack()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(drawn!.text()).toBe('LOADING')
    world.asked.length = 0
    await vi.advanceTimersByTimeAsync(LIMIT)
    stop()
    expect(drawn!.text()).toContain('We could not open your page.')
    const asked = world.asked.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(world.asked.length).toBe(asked)
  })
})

describe('only the page that is on the screen sends anybody anywhere', () => {
  it.each(pages)('%s: the word that they belong elsewhere comes after they opened another page, and they stay there', async (_, path, openIt, role) => {
    world.path = path
    world.server = all(role)
    const stop = await openIt()
    const { onlyTheirs, whatNow } = await import('@/adaptive/belongs')
    const { confirmPlace } = await import('@/hooks/useAuth')
    let come: (answer: unknown) => void = () => {}
    world.server['resolve-route'] = () => new Promise((answer) => { come = answer })
    confirmPlace('ada', { role: 'viewer', organisation: 'o9' })
    await settle()
    // They open a lesson, or the course builder, and the home is gone.
    world.path = role === 'learner' ? '/courses/ai/lessons/one' : '/instructor/courses/create'
    drawn!.close()
    drawn = null
    const other = role === 'learner' ? 'institution_admin' : 'facilitator'
    come(resolved(other))
    await settle()
    stop()
    expect(world.sentTo).toEqual([])
    // The rule itself moves nobody, and says where they belong.
    world.server = all(other)
    expect(await onlyTheirs('ada', path, async () => ({ kind: 'ok', data: figures(role) as never }))).toEqual({ kind: 'elsewhere', route: ROUTE[other] })
    expect(world.sentTo).toEqual([])
    // Asked of a page that is still drawn while the address is another one already, or the person is: nothing either.
    whatNow({ kind: 'elsewhere', route: ROUTE[other] }, 'ada', path)
    world.path = path
    whatNow({ kind: 'elsewhere', route: ROUTE[other] }, 'bola', path)
    expect(world.sentTo).toEqual([])
    whatNow({ kind: 'elsewhere', route: ROUTE[other] }, 'ada', path)
    expect(world.sentTo).toEqual([ROUTE[other]])
  })
})

describe('an account closed while the page is open', () => {
  const closed = (role: Role) => ({ ...resolved(role), menu: null, place: null, closed: true })
  it.each(pages)('%s: the figures go, and they end where closed accounts end', async (_, path, openIt, role, theirs) => {
    world.path = path
    world.server = all(role)
    const stop = await openIt()
    expect(drawn!.text()).toContain(theirs)
    world.server['resolve-route'] = () => closed(role)
    await comeBack()
    stop()
    expect(drawn!.text()).toBe('LOADING')
    expect(new Set(world.sentTo)).toEqual(new Set(['/auth/login?closed=1']))
    const { confirmedNow } = await import('@/hooks/useAuth')
    expect(confirmedNow()).toMatchObject({ place: null, closed: true })
  })

  it('heard first from the figures, which are refused: the same', async () => {
    world.path = '/dashboard'
    world.server = all('learner')
    const real = fetch
    vi.stubGlobal('fetch', async (path: string) => (path.includes('/api/home') ? (world.asked.push('home'), Response.json({ error: 'This account is not active', code: 'account_closed' }, { status: 403 })) : real(path)))
    let asks = 0
    world.server['resolve-route'] = () => (asks++ === 0 ? resolved('learner') : closed('learner'))
    const stop = await learner()
    stop()
    expect(world.sentTo).toContain('/auth/login?closed=1')
    expect(drawn!.text()).toBe('LOADING')
  })

  it('a platform admin: the same, from a page of the admin area', async () => {
    Object.assign(world, { path: '/admin', boss: true })
    const boss = { route: '/admin', menu: null, place: null }
    world.server = { 'resolve-route': () => boss }
    const stop = await open(async () => ({ default: (await import('@/components/admin/AdminGuard')).default }), async () => ({ default: () => 'ALL THE FIGURES' }))
    expect(drawn!.text()).toBe('ALL THE FIGURES')
    await comeBack()
    expect([drawn!.text(), world.sentTo]).toEqual(['ALL THE FIGURES', []])
    world.server = { 'resolve-route': () => ({ route: '/dashboard', menu: null, place: null, closed: true }) }
    await comeBack()
    stop()
    expect(drawn!.text()).toBe('LOADING')
    expect(new Set(world.sentTo)).toEqual(new Set(['/auth/login?closed=1']))
  })
})
