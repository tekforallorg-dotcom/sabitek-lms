/** The learner's home in the browser: which page opens, for whom, and what its buttons do. */
import { createElement, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderPage as draw } from './render-page'
import { wordsOf } from '@/adaptive/packs/words'
import type { LearnerNext, LearnerStep } from '@/adaptive/blocks/next_step/learner.server'
import type { NewHome } from '@/adaptive/home'

const here = vi.hoisted(() => ({
  auth: {} as Record<string, any>,
  session: 'ada' as string | null,
  path: '/dashboard',
  asked: [] as string[],
  sent: [] as [string, unknown][],
  went: [] as string[],
  sentTo: [] as string[],
  /** What resolve-route said last, and what it says when it is asked again. */
  confirmed: {} as { route: string; place: unknown },
  before: {} as { route: string; place: unknown },
  next: null as null | { route: string; place: unknown } | 'down',
  reply: null as unknown as () => Response | Promise<Response>,
}))
const record = vi.hoisted(() => ({ tell: new Set<() => void>() }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ ...here.auth, confirmedPlace: useSyncExternalStore((tell) => (record.tell.add(tell), () => void record.tell.delete(tell)), () => here.confirmed).place }),
  confirmedNow: () => ({ userId: here.auth.user?.id ?? null, newPage: here.confirmed.place !== null, ...here.confirmed }),
  reconfirmHomeRoute: async () => {
    here.asked.push('who')
    if (here.next === 'down') return null
    here.confirmed = here.next ?? (here.confirmed.place === undefined ? here.before : here.confirmed)
    record.tell.forEach((tell) => tell())
    return here.confirmed.route
  },
  revalidateHomeRoute: () => {},
  confirmPlace: (_: string, place: unknown) => {
    if (JSON.stringify(place) === JSON.stringify(here.confirmed.place)) return
    here.before = here.confirmed
    here.confirmed = { ...here.confirmed, place: undefined }
    record.tell.forEach((tell) => tell())
  },
}))
vi.mock('@/lib/enter', () => ({ enter: () => {}, sendHome: (to: string) => (here.sentTo.push(to), true) }))
vi.mock('@/components/institution/OldDashboard', () => ({ default: () => 'THE OLD ORGANISATION PAGE' }))
vi.mock('next/navigation', () => ({ usePathname: () => here.path, useRouter: () => ({ push: (to: string) => void here.went.push(to) }) }))
vi.mock('next/link', () => ({ default: 'a' }))
vi.mock('next/image', () => ({ default: 'img' }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: here.session ? { access_token: here.session, user: { id: here.session } } : null }, error: null }) } } }))
/** A dialog needs a browser; what it asks for does not. */
vi.mock('@/adaptive/screens/ChangePage', () => ({ default: ({ ask }: { ask: (body: object) => void }) => createElement('button', { onClick: () => ask({ changes: [{ do: 'less' }] }) }, 'Show less') }))
vi.mock('@/components/dashboard/OldDashboard', () => ({ default: () => 'THE OLD PAGE' }))
vi.mock('@/components/ui/SabiLoader', () => ({ SabiPageLoader: () => 'LOADING' }))

import HomeHeadStart, { BELIEVED_FOR_MS } from '@/adaptive/head-start'
import LearnerHome from '@/adaptive/screens/LearnerHome'
import OrganisationHome from '@/adaptive/screens/OrganisationHome'

/** Each page is closed after its test: one left open would go on asking. */
const drawnHere: ReturnType<typeof draw>[] = []
const renderPage = (page: Parameters<typeof draw>[0]) => {
  const drawn = draw(page)
  drawnHere.push(drawn)
  return drawn
}
const MENU = [{ label: 'Home', href: '/dashboard' }]
const TODAY = { cohort_id: 'c1', cohort_name: 'Morning group', course_id: 'k1', lesson_id: 'l1', lesson_title: 'Everyday AI', course_title: 'AI', state: 'open' as const, href: '/courses/ai/lessons/everyday' }
const lesson = { lesson: 'Everyday AI', course: 'AI', done: 2, lessons: 13, minutes: 18, cover: null, quiz: false }
const page = (step: LearnerStep, more: Partial<LearnerNext> = {}, title = ''): NewHome => ({
  look: 'new', organisation: { id: 'o1', name: title || 'Skills Centre' }, role: 'learner', words: wordsOf('training_center'), changed: false, choices: [],
  plan: { v: 1, screen: 'home', text: 'normal', blocks: [{ id: 'next_step', size: 'full' }] },
  figures: { next_step: { for: 'learner', step, also: [], today: [], unsure: false, ...more } },
})
const LEARNER = { role: 'learner', organisation: 'o1' }
const ok = (data: unknown) => Response.json({ data })
/** Twice: what was drawn after an answer asks for the next one. */
const settle = async () => {
  for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(50)
}
const person = (id: string, full_name: string, more = {}) => ({ user: { id, email: `${id}@example.com` }, userProfile: { full_name, role: 'learner' }, menu: MENU, confirmedMenu: MENU, menuHeardAt: null, signOut: vi.fn(), ...more })
const open = async (auth: object, Page: () => React.ReactNode = LearnerHome) => {
  here.auth = auth
  const drawn = renderPage(createElement(Page))
  await settle()
  return drawn
}
let listeners: (() => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  listeners = []
  vi.stubGlobal('window', { get location() { return { pathname: here.path } }, innerWidth: 1200, scrollTo: () => {}, addEventListener: () => {}, removeEventListener: () => {} })
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: (_: string, tell: () => void) => void listeners.push(tell), removeEventListener: (_: string, tell: () => void) => void (listeners = listeners.filter((one) => one !== tell)) })
  Object.assign(here, { session: 'ada', path: '/dashboard', asked: [], sent: [], went: [], sentTo: [], confirmed: { route: '/dashboard', place: LEARNER }, next: null })
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (init.method === 'POST') here.sent.push([path, JSON.parse(String(init.body))])
    else here.asked.push(`${path} as ${new Headers(init.headers).get('Authorization')?.slice(7)}`)
    return here.reply()
  })
})
afterEach(async () => {
  drawnHere.splice(0).forEach((drawn) => drawn.close())
  await settle()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('which page', () => {
  it('switched off: the one they know at once, and no request more', async () => {
    here.auth = person('ada', 'Ada Obi', { menu: null, confirmedMenu: null })
    const drawn = renderPage(createElement(LearnerHome))
    expect(drawn.text()).toBe('THE OLD PAGE')
    await settle()
    // The server was not heard: the guard waited for it already.
    expect((await open(person('ada', 'Ada Obi', { menu: undefined, confirmedMenu: undefined }))).text()).toBe('THE OLD PAGE')
    expect(here.asked).toEqual([])
  })
  it('switched on: theirs, by their first name', async () => {
    here.reply = () => ok(page({ kind: 'browse' }))
    const drawn = await open(person('ada', 'Ada Obi'))
    expect(here.asked).toEqual(['/api/home?device=computer as ada'])
    expect(drawn.text()).toMatch(/Good \w+, AdaFind your first course/)
    expect(drawn.text()).not.toContain('Not you?')
  })
  it('an error opens the old page; no connection says so, and can be tried again', async () => {
    here.reply = () => Response.json({ error: 'x' }, { status: 500 })
    expect((await open(person('ada', 'Ada Obi'))).text()).toBe('THE OLD PAGE')
    here.reply = () => { throw new TypeError('Failed to fetch') }
    const drawn = await open(person('ada', 'Ada Obi'))
    expect(drawn.text()).toContain('We could not open your page.')
    here.reply = () => ok(page({ kind: 'browse' }))
    drawn.press('Try again')
    await settle()
    expect(drawn.text()).toContain('Find your first course')
  })
})

describe('a computer others use', () => {
  it('who signs in without an email is named in full, and the next one can say "not me"', async () => {
    here.reply = () => ok(page({ kind: 'browse' }))
    const auth = person('ada', 'Ada  Obi', { user: { id: 'ada', email: 'ada.obi@centre.class.sabitek.app' } })
    const drawn = await open(auth)
    expect(drawn.text()).toMatch(/Good \w+, Ada ObiNot you\?Sign out/)
    drawn.press('Sign out')
    expect(auth.signOut).toHaveBeenCalledWith('/auth/login')
  })

  it('one after the other in one tab: nobody sees the page of the one before', async () => {
    // Ada's answer is slow, and comes after Bola is there.
    let late: (answer: Response) => void = () => {}
    here.reply = () => new Promise<Response>((resolve) => { late = resolve })
    const drawn = await open(person('ada', 'Ada Obi'))
    expect(drawn.text()).toBe('LOADING')
    here.session = 'bola'
    here.auth = person('bola', 'Bola Ade')
    here.reply = () => ok(page({ kind: 'browse' }, {}, 'Bola’s centre'))
    drawn.close()
    const next = await open(here.auth)
    late(ok(page({ kind: 'continue', ...lesson, go: { to: '/ada' } }, {}, 'Ada’s centre')))
    await settle()
    expect(next.text()).toContain('Bola’s centre')
    expect(drawn.text() + next.text()).not.toMatch(/Ada/)
    expect(here.asked.map((one) => one.split(' as ')[1])).toEqual(['ada', 'bola'])
  })

  it('somebody else signed in in another tab: nothing is asked or sent as them from this page', async () => {
    here.reply = () => ok(page({ kind: 'today', cohort: 'Morning group', over: false, then: null, ...lesson, go: { today: 'c1' } }, { today: [TODAY] }))
    const drawn = await open(person('ada', 'Ada Obi'))
    here.session = 'bola'
    here.asked.length = 0
    drawn.press('Start lesson')
    await settle()
    listeners.forEach((tell) => tell())
    await vi.advanceTimersByTimeAsync(130_000)
    expect([here.asked, here.sent, here.went]).toEqual([[], [], []])
    expect(drawn.text()).toContain('The lesson did not open.')
  })
})

describe('today’s lesson', () => {
  const step: LearnerStep = { kind: 'today', cohort: 'Morning group', over: false, then: null, ...lesson, go: { today: 'c1' } }
  it('starts through the server, and shows its refusal with the page as it is now', async () => {
    here.reply = () => ok(page(step, { today: [TODAY] }))
    const drawn = await open(person('ada', 'Ada Obi'))
    const replies = [() => Response.json({ error: 'Your teacher has changed the lesson. Look again.' }, { status: 409 }), () => ok(page({ ...step, lesson: 'Another one' }, { today: [TODAY] }))]
    here.reply = () => replies.shift()!()
    drawn.press('Start lesson')
    await settle()
    expect(here.sent).toEqual([['/api/learner/today', { cohort_id: 'c1' }]])
    expect(drawn.text()).toContain('Another one')
    expect(drawn.text()).toContain('Your teacher has changed the lesson.')
    here.reply = () => ok({ href: TODAY.href })
    drawn.press('Start lesson')
    await settle()
    expect(here.went).toEqual([TODAY.href])
  })

  it('is looked for every two minutes and on coming back, and read again only when it is another', async () => {
    here.reply = () => ok(page(step, { today: [TODAY] }))
    const drawn = await open(person('ada', 'Ada Obi'))
    here.asked.length = 0
    here.reply = () => ok({ lessons: [TODAY] })
    await vi.advanceTimersByTimeAsync(120_000)
    listeners.forEach((tell) => tell())
    await settle()
    expect(here.asked).toEqual(Array(2).fill('/api/learner/today as ada'))
    const replies = [() => ok({ lessons: [{ ...TODAY, lesson_id: 'l2' }] }), () => ok(page({ ...step, lesson: 'The new one' }, { today: [] }))]
    here.reply = () => replies.shift()!()
    await vi.advanceTimersByTimeAsync(120_000)
    await settle()
    expect(drawn.text()).toContain('The new one')
    drawn.close()
    expect(listeners).toHaveLength(0)
  })

  it('is not asked about for somebody in no cohort', async () => {
    here.reply = () => ok(page({ kind: 'browse' }, { today: null }))
    await open(person('ada', 'Ada Obi'))
    await vi.advanceTimersByTimeAsync(600_000)
    expect(here.asked).toHaveLength(1)
  })
})

describe('looking again', () => {
  it('for courses: says when there is nothing new, and shows them when there are', async () => {
    here.reply = () => ok(page({ kind: 'no_courses', cohort: 'Spring group' }))
    const drawn = await open(person('ada', 'Ada Obi'))
    drawn.press('Check for courses')
    await settle()
    expect(drawn.text()).toContain('Nothing new yet.')
    here.reply = () => { throw new TypeError('Failed to fetch') }
    drawn.press('Check for courses')
    await settle()
    expect(drawn.text()).toContain('We could not look just now.')
    here.reply = () => ok(page({ kind: 'start', ...lesson, go: { start: 'k1' } }))
    drawn.press('Check for courses')
    await settle()
    expect(drawn.text()).toContain('Start first lesson')
    expect(drawn.text()).not.toContain('Nothing new yet.')
  })
})

describe('the head start', () => {
  const begin = async (auth: object) => {
    here.auth = auth
    renderPage(createElement(HomeHeadStart))
    await settle()
  }
  it('asks once for both, before the guard has let them in', async () => {
    here.reply = () => ok(page({ kind: 'browse' }))
    await begin(person('ada', 'Ada Obi', { confirmedMenu: undefined, menuHeardAt: Date.now() - 2_000 }))
    expect(here.asked).toHaveLength(1)
    expect((await open(person('ada', 'Ada Obi'))).text()).toContain('Find your first course')
    expect(here.asked).toHaveLength(1)
  })
  it('asks nothing where the new page is off or not known of, nor on another page', async () => {
    for (const menu of [null, undefined]) await begin(person('ada', 'Ada Obi', { menu, confirmedMenu: undefined, menuHeardAt: Date.now() }))
    here.path = '/institution/cohorts'
    await begin(person('ada', 'Ada Obi'))
    expect(here.asked).toEqual([])
  })
  it('does not go by a menu from before the switch could have been turned off', async () => {
    for (const menuHeardAt of [null, Date.now() - BELIEVED_FOR_MS]) await begin(person('ada', 'Ada Obi', { confirmedMenu: undefined, menuHeardAt }))
    expect(here.asked).toEqual([])
    // Off since: the server says so, and still nothing is asked.
    await begin(person('ada', 'Ada Obi', { menu: null, confirmedMenu: null }))
    expect((await open(person('ada', 'Ada Obi', { menu: null, confirmedMenu: null }))).text()).toBe('THE OLD PAGE')
    expect(here.asked).toEqual([])
  })
  it('is for the one it was asked for: the next person gets their own', async () => {
    here.reply = () => ok(page({ kind: 'browse' }, {}, 'Ada’s centre'))
    await begin(person('ada', 'Ada Obi'))
    here.session = 'bola'
    here.reply = () => ok(page({ kind: 'browse' }, {}, 'Bola’s centre'))
    const drawn = await open(person('bola', 'Bola Ade'))
    expect(drawn.text()).toContain('Bola’s centre')
    expect(here.asked.map((one) => one.split(' as ')[1])).toEqual(['ada', 'bola'])
  })
  it('is asked again when it was lost or is old', async () => {
    here.reply = () => ok(page({ kind: 'browse' }))
    await begin(person('ada', 'Ada Obi'))
    await vi.advanceTimersByTimeAsync(20_000)
    await open(person('ada', 'Ada Obi'))
    expect(here.asked).toHaveLength(2)
    here.reply = () => { throw new TypeError('Failed to fetch') }
    await begin(person('ada', 'Ada Obi'))
    here.reply = () => ok(page({ kind: 'browse' }))
    expect((await open(person('ada', 'Ada Obi'))).text()).toContain('Find your first course')
  })
})

describe('an answer belongs to one person, one role and one organisation', () => {
  /** An organisation's home. */
  const staff = (role: 'institution_admin' | 'program_manager', organisation = 'o1'): NewHome => ({
    ...page({ kind: 'browse' }), role, organisation: { id: organisation, name: `Centre ${organisation}` },
    plan: { v: 1, screen: 'home', text: 'normal', blocks: [{ id: 'next_step', size: 'full' }, ...(role === 'institution_admin' ? [{ id: 'team', size: 'full' as const }] : [])] },
    choices: role === 'institution_admin' ? [{ id: 'team', title: 'Your team', says: '', shown: true }] : [],
    figures: { next_step: { kind: 'good', learners: 2, learned: 1 }, ...(role === 'institution_admin' ? { team: { people: [{ name: 'Secret Colleague', role: 'viewer' }], more: 0, invited: 0 } } : {}) },
  })
  const at = (role: string, organisation = 'o1', route = '/institution/dashboard') => ({ route, place: { role, organisation } })
  /** Everything that was ever on the page, and not only what is there at the end. */
  const watch = async (auth: object, Page: () => React.ReactNode, until: () => Promise<unknown> = settle) => {
    here.auth = auth
    const drawn = renderPage(createElement(Page))
    const seen: string[] = []
    const look = setInterval(() => seen.push(drawn.text()), 1)
    await until()
    await settle()
    clearInterval(look)
    return { drawn, seen: seen.join('\n') }
  }

  it('an admin made programme manager between the early request and the confirmation: the admin’s page is never shown', async () => {
    here.path = '/institution/dashboard'
    here.reply = () => ok(staff('institution_admin'))
    here.auth = person('ada', 'Ada Obi')
    renderPage(createElement(HomeHeadStart))
    await settle()
    here.confirmed = at('program_manager')
    here.reply = () => ok(staff('program_manager'))
    const { drawn, seen } = await watch(person('ada', 'Ada Obi'), OrganisationHome)
    expect(seen).not.toMatch(/Secret Colleague|Settings|Your team/)
    expect(drawn.text()).toContain('Nothing needs you right now.')
    expect(here.asked.map((one) => one.split('?')[0])).toEqual(['/api/home', 'who', '/api/home'])
  })

  it('the same with the page open: the next look brings the page of what they are now', async () => {
    here.confirmed = at('institution_admin')
    here.reply = () => ok(staff('institution_admin'))
    const drawn = await open(person('ada', 'Ada Obi'), OrganisationHome)
    expect(drawn.text()).toMatch(/Secret Colleague.*Settings/)
    here.next = at('program_manager')
    drawn.press('Change this page')
    await settle()
    const replies = [() => ok({ understood: true, told: 'Done', before: null, home: staff('program_manager') }), () => ok(staff('program_manager'))]
    here.reply = () => replies.shift()!()
    drawn.press('Show less')
    await settle()
    expect(here.sent).toHaveLength(1)
    expect(drawn.text()).not.toMatch(/Secret Colleague|Settings/)
  })

  it('a learner who becomes staff while the page is open goes to their own area, and sees none of it here', async () => {
    const step: LearnerStep = { kind: 'no_courses', cohort: 'Spring group' }
    here.reply = () => ok(page(step))
    here.auth = person('ada', 'Ada Obi')
    const { drawn, seen } = await watch(here.auth, LearnerHome, async () => {
      await settle()
      here.next = at('institution_admin')
      here.reply = () => ok(staff('institution_admin'))
      listeners.forEach((tell) => tell())
      await settle()
    })
    expect(here.sentTo).toEqual(['/institution/dashboard'])
    expect(seen).not.toMatch(/Secret Colleague|Nothing needs you/)
    expect(drawn.text()).toBe('LOADING')
  })

  it('staff taken off the team while the page is open leave it as well', async () => {
    here.path = '/institution/dashboard'
    here.confirmed = at('institution_admin')
    here.reply = () => ok({ ...staff('institution_admin'), figures: { next_step: null } })
    const drawn = await open(person('ada', 'Ada Obi'), OrganisationHome)
    here.next = { route: '/dashboard', place: null }
    here.reply = () => ok({ look: 'old' })
    drawn.press('Try again')
    await settle()
    expect([here.sentTo, drawn.text()]).toEqual([['/dashboard'], 'LOADING'])
  })

  it('somebody moved to another organisation sees the new one’s page, and not the old one’s again', async () => {
    here.reply = () => ok({ ...page({ kind: 'browse' }, {}, 'The old centre'), organisation: { id: 'o1', name: 'The old centre' } })
    await (async () => { here.auth = person('ada', 'Ada Obi'); renderPage(createElement(HomeHeadStart)); await settle() })()
    here.confirmed = at('learner', 'o2', '/dashboard')
    here.reply = () => ok({ ...page({ kind: 'browse' }), organisation: { id: 'o2', name: 'The new centre' } })
    const { drawn, seen } = await watch(person('ada', 'Ada Obi'), LearnerHome)
    expect(seen).not.toContain('The old centre')
    expect(drawn.text()).toContain('The new centre')
  })

  it('answers that never agree are not shown, and a switch turned off while the page is open brings the old one', async () => {
    here.confirmed = at('learner', 'o2', '/dashboard')
    here.reply = () => ok(page({ kind: 'browse' }))
    expect((await open(person('ada', 'Ada Obi'))).text()).toContain('We could not open your page.')
    expect(here.asked.map((one) => one.split('?')[0])).toEqual(['/api/home', 'who', '/api/home', '/api/home'])
    here.next = 'down'
    expect((await open(person('ada', 'Ada Obi'))).text()).toContain('We could not open your page.')
    here.confirmed = { route: '/dashboard', place: LEARNER }
    here.reply = () => ok(page({ kind: 'no_courses', cohort: 'Spring group' }))
    const drawn = await open(person('ada', 'Ada Obi'))
    here.next = { route: '/dashboard', place: null }
    here.reply = () => ok({ look: 'old' })
    drawn.press('Check for courses')
    await settle()
    expect(drawn.text()).toBe('THE OLD PAGE')
  })
})
