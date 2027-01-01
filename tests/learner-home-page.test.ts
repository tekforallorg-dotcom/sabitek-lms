/** The learner's home in the browser: which page opens, for whom, and what its buttons do. */
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderPage } from './render-page'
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
  answers: {} as Record<string, () => unknown>,
  reply: null as unknown as () => Response | Promise<Response>,
}))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => here.auth }))
vi.mock('next/navigation', () => ({ usePathname: () => here.path, useRouter: () => ({ push: (to: string) => void here.went.push(to) }) }))
vi.mock('next/link', () => ({ default: 'a' }))
vi.mock('next/image', () => ({ default: 'img' }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: here.session ? { access_token: here.session, user: { id: here.session } } : null }, error: null }) } } }))
vi.mock('@/components/dashboard/OldDashboard', () => ({ default: () => 'THE OLD PAGE' }))
vi.mock('@/components/ui/SabiLoader', () => ({ SabiPageLoader: () => 'LOADING' }))

import HomeHeadStart from '@/adaptive/head-start'
import LearnerHome from '@/adaptive/screens/LearnerHome'

const MENU = [{ label: 'Home', href: '/dashboard' }]
const TODAY = { cohort_id: 'c1', cohort_name: 'Morning group', course_id: 'k1', lesson_id: 'l1', lesson_title: 'Everyday AI', course_title: 'AI', state: 'open' as const, href: '/courses/ai/lessons/everyday' }
const lesson = { lesson: 'Everyday AI', course: 'AI', done: 2, lessons: 13, minutes: 18, cover: null, quiz: false }
const page = (step: LearnerStep, more: Partial<LearnerNext> = {}, title = ''): NewHome => ({
  look: 'new', organisation: { id: 'o1', name: title || 'Skills Centre' }, role: 'learner', words: wordsOf('training_center'), changed: false, choices: [],
  plan: { v: 1, screen: 'home', text: 'normal', blocks: [{ id: 'next_step', size: 'full' }] },
  figures: { next_step: { for: 'learner', step, also: [], today: [], unsure: false, ...more } },
})
const ok = (data: unknown) => Response.json({ data })
/** Twice: what was drawn after an answer asks for the next one. */
const settle = async () => {
  for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(50)
}
const person = (id: string, full_name: string, more = {}) => ({ user: { id, email: `${id}@example.com` }, userProfile: { full_name, role: 'learner' }, menu: MENU, confirmedMenu: MENU, signOut: vi.fn(), ...more })
const open = async (auth: object) => {
  here.auth = auth
  const drawn = renderPage(createElement(LearnerHome))
  await settle()
  return drawn
}
let listeners: (() => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  listeners = []
  vi.stubGlobal('window', { innerWidth: 1200, scrollTo: () => {}, addEventListener: () => {}, removeEventListener: () => {} })
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: (_: string, tell: () => void) => void listeners.push(tell), removeEventListener: (_: string, tell: () => void) => void (listeners = listeners.filter((one) => one !== tell)) })
  Object.assign(here, { session: 'ada', path: '/dashboard', asked: [], sent: [], went: [] })
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (init.method === 'POST') here.sent.push([path, JSON.parse(String(init.body))])
    else here.asked.push(`${path} as ${new Headers(init.headers).get('Authorization')?.slice(7)}`)
    return here.reply()
  })
})
afterEach(() => {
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
    await begin(person('ada', 'Ada Obi', { confirmedMenu: undefined }))
    expect(here.asked).toHaveLength(1)
    expect((await open(person('ada', 'Ada Obi'))).text()).toContain('Find your first course')
    expect(here.asked).toHaveLength(1)
  })
  it('asks nothing where the new page is off or not known of, nor on another page', async () => {
    for (const menu of [null, undefined]) await begin(person('ada', 'Ada Obi', { menu, confirmedMenu: undefined }))
    here.path = '/institution/cohorts'
    await begin(person('ada', 'Ada Obi'))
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
  it('is not drawn when the switch was turned off meanwhile, and is asked again when it was lost or is old', async () => {
    here.reply = () => ok(page({ kind: 'browse' }))
    await begin(person('ada', 'Ada Obi'))
    expect((await open(person('ada', 'Ada Obi', { confirmedMenu: null }))).text()).toBe('THE OLD PAGE')
    await vi.advanceTimersByTimeAsync(20_000)
    await open(person('ada', 'Ada Obi'))
    expect(here.asked).toHaveLength(2)
    here.reply = () => { throw new TypeError('Failed to fetch') }
    await begin(person('ada', 'Ada Obi'))
    here.reply = () => ok(page({ kind: 'browse' }))
    expect((await open(person('ada', 'Ada Obi'))).text()).toContain('Find your first course')
  })
})
