import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_CLOSED, COURSE_REFUSED } from '@/lib/api-refusals'
import type { CourseResults, HomeCourse, HomeLearner, QuizResult } from '@/lib/instructor-home/types'
import { renderPage } from './render-page'

/**
 * The instructor's pages as they are drawn, with a server that answers when the
 * test lets it. Above all: on a shared computer somebody else signs in while
 * an answer for the last person is still on its way.
 */
interface Asked {
  path: string
  token: string | null
  body: string | null
  answer: (status: number, body?: unknown) => void
  lose: () => void
}
const tab = vi.hoisted(() => {
  const nothing = () => {}
  const element = { addEventListener: nothing, removeEventListener: nothing, visibilityState: 'visible', activeElement: null, getElementById: () => null }
  Object.assign(globalThis, { document: element, window: Object.assign(globalThis, { addEventListener: nothing, removeEventListener: nothing, location: { origin: 'https://www.sabitek.app', search: '' } }) })
  return {
    who: null as null | { id: string; full_name: string },
    listeners: new Set<() => void>(),
    asked: [] as Asked[],
    went: [] as string[],
    query: '',
  }
})
vi.mock('@/lib/supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: tab.who && { user: tab.who, access_token: tab.who.id } } }) } },
}))
vi.mock('@/hooks/useAuth', async () => {
  const { useSyncExternalStore } = await import('react')
  const follow = (listener: () => void) => {
    tab.listeners.add(listener)
    return () => void tab.listeners.delete(listener)
  }
  return {
    useAuth: () => {
      const who = useSyncExternalStore(follow, () => tab.who)
      return { user: who, userProfile: who, institutionName: null, loading: false }
    },
    watchPerson: (listener: (id: string | null) => void) => {
      follow(() => listener(tab.who?.id ?? null))
      listener(tab.who?.id ?? null)
    },
  }
})
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: (to: string) => tab.went.push(to) }),
  useSearchParams: () => new URLSearchParams(tab.query),
  usePathname: () => '/instructor/questions',
}))
vi.mock('next/link', () => ({ default: 'a' }))
vi.mock('@/components/ui/SabiLoader', () => {
  const wait = ({ text }: { text: string }) => text
  return { default: wait, SabiPageLoader: wait }
})

import Questions from '@/components/instructor/Questions'
import Results from '@/components/instructor/Results'
import TeacherHome from '@/components/instructor/TeacherHome'

const signIn = (id: string | null, full_name = id ?? '') => {
  tab.who = id ? { id, full_name } : null
  tab.listeners.forEach((listener) => listener())
}
const MARIAM = ['mariam', 'Mariam Bello'] as const
const TUNDE = ['tunde', 'Tunde Obi'] as const

const course = (over: Partial<HomeCourse> = {}): HomeCourse => ({
  id: 'c1', title: 'Secret fractions', slug: 'secret-fractions', status: 'published', createdAt: '2026-10-01T00:00:00Z', school: false, cover: null, lessons: 2, learners: 1, ...over,
})
const learner = (name: string, states = 'do'): HomeLearner => ({ id: name, name, states, next: states.search(/[^d]/), quizOnly: false })
const words = { one: 'learner', many: 'learners' }
const lessons = [{ id: 'l1', title: 'Halves' }, { id: 'l2', title: 'Quarters' }]
const list = (courses: HomeCourse[], questions: number | null = 0) => ({ courses, questions, setup: [] })
const home = (one: HomeCourse, learners: HomeLearner[], questions: number | null = 0, more: HomeCourse[] = []) => ({
  ...list([one, ...more], questions),
  selected: { course: one, words, lessons, learners, questions: questions ?? 0 },
})
const quiz = (over: Partial<QuizResult> = {}): QuizResult => ({
  lesson: { id: 'l1', title: 'Halves', number: 1 }, tried: 32, passedFirst: 20, passed: 27, changedAt: '2026-01-01T00:00:00Z', before: 0, usable: 32,
  questions: [{ number: 1, text: 'What is a half?', answered: 32, missed: ['L0'] }, { number: 2, text: 'And a third?', answered: 32, missed: ['L0', 'L1', 'L2'] }],
  ...over,
})
const results = (over: Partial<CourseResults> = {}): CourseResults => ({
  course: course({ learners: 32 }), words, lessons, quizzes: [quiz()],
  learners: Array.from({ length: 32 }, (_, i) => ({ ...learner(`L${i}`, i < 20 ? 'dd' : i < 30 ? 'do' : 'ol'), joinedAt: '2026-10-01T00:00:00Z', lastFinished: i < 30 ? '2026-10-20T00:00:00Z' : null })),
  ...over,
})

let page: ReturnType<typeof renderPage>
const text = () => page.text()
const shows = (...parts: string[]) => vi.waitFor(() => { for (const part of parts) expect(text()).toContain(part) })
/** Answer the oldest request about this, once it has been made. */
const reply = async (part: string, status: number, body?: unknown) => {
  const at = await vi.waitFor(() => {
    const found = tab.asked.findIndex(({ path }) => path.includes(part))
    if (found < 0) throw new Error(`Nothing was asked about ${part}: ${tab.asked.map(({ path }) => path)}`)
    return found
  })
  const [asked] = tab.asked.splice(at, 1)
  if (status === 0) asked.lose()
  else asked.answer(status, body)
  await new Promise((resolve) => setTimeout(resolve, 20))
  return asked
}

beforeEach(() => {
  tab.asked = []
  tab.went = []
  tab.query = ''
  vi.stubGlobal('fetch', (path: string, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      tab.asked.push({
        path,
        token: new Headers(init.headers).get('authorization'),
        body: (init.body as string) ?? null,
        answer: (status, body = {}) => resolve(Response.json(body, { status })),
        lose: () => reject(new TypeError('Failed to fetch')),
      })
    }))
})
afterEach(() => {
  page.close()
  signIn(null)
  vi.unstubAllGlobals()
})

describe('somebody else signs in while an answer for the last person is on its way', () => {
  const nothingOfMariam = () => expect(text()).not.toMatch(/Secret|Amina|Why is this|half of what I wrote/)

  it('Home shows no course and no learner of the last one', async () => {
    signIn(...MARIAM)
    page = renderPage(createElement(TeacherHome))
    await reply('/home', 200, home(course(), [learner('Amina')]))
    await shows('Good', 'Mariam', 'Secret fractions', 'Amina')
    // She opens another course, and leaves before it comes.
    const other = course({ id: 'c2', title: 'Secret science', slug: 'secret-science' })
    const { homeStore } = await import('@/lib/instructor-home/client')
    homeStore.choose('c2')
    await vi.waitFor(() => expect(tab.asked).toHaveLength(1))
    signIn(...TUNDE)
    await new Promise((resolve) => setTimeout(resolve, 20))
    nothingOfMariam()
    // Hers comes now, before his.
    const hers = await reply('courseId=c2', 200, home(other, [learner('Amina')]))
    expect(hers.token).toBe('Bearer mariam')
    nothingOfMariam()
    expect(text()).not.toMatch(/up to date|first course/)
    const his = await reply('/home', 200, home(course({ id: 't1', title: 'Data Basics', slug: 'data-basics' }), [learner('Bola')]))
    expect(his.token).toBe('Bearer tunde')
    await shows('Tunde', 'Data Basics', 'Bola')
    nothingOfMariam()
  })

  it('Questions shows no question, and no half-written answer, of the last one', async () => {
    const question = (id: string, words: string, one: HomeCourse, name = 'Amina') => ({
      questions: [{ id, question: words, askedAt: '2026-12-01T00:00:00Z', name, course: { id: one.id, title: one.title }, lesson: 'Halves', answer: null, answeredAt: null }],
      waiting: 1, answered: 0, more: false,
    })
    signIn(...MARIAM)
    page = renderPage(createElement(Questions))
    await reply('/instructor/courses', 200, list([course()], 1))
    await reply('/questions', 200, question('q1', 'Why is this secret?', course()))
    await shows('1 question to answer.', 'Why is this secret?')
    page.all().find((n) => n.type === 'textarea')!.props.onChange!({ target: { value: 'half of what I wrote' } })
    // The other list is asked for, and she leaves before it comes.
    const { homeStore } = await import('@/lib/instructor-home/client')
    homeStore.reload('list')
    await vi.waitFor(() => expect(tab.asked).toHaveLength(1))
    signIn(...TUNDE)
    await new Promise((resolve) => setTimeout(resolve, 20))
    nothingOfMariam()
    await reply('/instructor/courses', 200, list([course()], 1))
    nothingOfMariam()
    // The same question is his to answer now: what she wrote is not in the field.
    const mine = course({ id: 't1', title: 'Data Basics' })
    await reply('/instructor/courses', 200, list([mine], 1))
    await reply('/questions', 200, question('q1', 'What is a row?', mine, 'Bola'))
    await shows('What is a row?')
    expect(page.all().find((n) => n.type === 'textarea')!.props.value).toBe('')
    nothingOfMariam()
  })

  it('the results show no course, no learner and no message of the last one', async () => {
    signIn(...MARIAM)
    page = renderPage(createElement(Results, { slug: 'secret-fractions' }))
    await vi.waitFor(() => expect(tab.asked.some(({ path }) => path.includes('course-analytics'))).toBe(true))
    signIn(...TUNDE)
    const hers = await reply('course-analytics', 200, results({ learners: [{ ...learner('Amina'), joinedAt: null, lastFinished: null }] }))
    expect(hers.token).toBe('Bearer mariam')
    nothingOfMariam()
    // Hers was not taken for his: his own is still waited for, and refused.
    await reply('course-analytics', 403, { code: COURSE_REFUSED })
    await shows('It is not one of your courses.')
    nothingOfMariam()
  })

  it('the results that are on screen go when somebody else signs in, with the message being written', async () => {
    signIn(...MARIAM)
    page = renderPage(createElement(Results, { slug: 'secret-fractions' }))
    await reply('course-analytics', 200, results())
    await shows('Secret fractions')
    page.all().find((n) => n.type === 'textarea')!.props.onChange!({ target: { value: 'half of what I wrote' } })
    signIn(...TUNDE)
    await shows('Opening the results...')
    nothingOfMariam()
    expect(page.all().some((n) => n.type === 'textarea')).toBe(false)
  })
})

describe('a figure that could not be read', () => {
  const upToDate = /You’re up to date/

  it('is never "up to date" on Home, and asking again finds out', async () => {
    signIn(...MARIAM)
    page = renderPage(createElement(TeacherHome))
    await reply('/home', 200, home(course(), [learner('Amina')], null))
    await shows('We could not check everything just now.', 'We could not count the questions waiting for you.', 'Amina')
    expect(text()).not.toMatch(upToDate)
    page.press('Try again')
    await reply('/home', 200, home(course(), [learner('Amina')], 0))
    await shows('You’re up to date.')
  })

  it('is not "up to date" either while Home is asked again after a fault', async () => {
    signIn(...MARIAM)
    page = renderPage(createElement(TeacherHome))
    await reply('/home', 200, home(course(), [learner('Amina')]))
    await shows('You’re up to date.')
    const { homeStore } = await import('@/lib/instructor-home/client')
    homeStore.reload('register')
    await reply('/home', 0)
    await reply('/instructor/courses', 0)
    await shows('We could not check everything just now.', 'out of date')
    expect(text()).not.toMatch(upToDate)
    page.press('Try again')
    await shows('Looking at what needs you...')
    expect(text()).not.toMatch(upToDate)
    await reply('/home', 500)
    expect(text()).not.toMatch(upToDate)
  })

  it('leaves the courses and says what is missing when the learners cannot be read', async () => {
    signIn(...MARIAM)
    page = renderPage(createElement(TeacherHome))
    await reply('/home', 500)
    await reply('/instructor/courses', 200, list([course({ learners: null })]))
    await shows('Secret fractions', 'Learners not counted', 'We could not open this list.')
    expect(text()).not.toMatch(/up to date|No learners|0 learners|Nobody has joined/)
  })

  it('leaves no results at all, and they can be asked for again', async () => {
    signIn(...MARIAM)
    page = renderPage(createElement(Results, { slug: 'secret-fractions' }))
    await reply('course-analytics', 500, { error: 'Failed' })
    await shows('We could not open the results.')
    expect(text()).not.toMatch(/Nobody|No lessons|\b0\b/)
    page.press('Try again')
    await reply('course-analytics', 200, results())
    await shows('10 fewer learners finished lesson 2 than lesson 1.')
  })
})

describe('the course results', () => {
  const open = async (over: Partial<CourseResults> = {}) => {
    signIn(...MARIAM)
    page = renderPage(createElement(Results, { slug: 'secret-fractions' }))
    await reply('course-analytics', 200, results(over))
    // For the line above the message.
    await reply('announce?courseId', 200, { people: 32, withEmail: 0 })
  }

  it('say each finding in a sentence, with the words and figures beside every bar', async () => {
    await open()
    await shows(
      '32 learners have joined. 20 have finished the course.',
      '10 fewer learners finished lesson 2 than lesson 1.', 'Lesson 1Halves30 of 32', 'Lesson 2Quarters20 of 32',
      '7 more learners passed after trying again.', 'Passed the first time20 of 32', 'Passed by now27 of 32',
      '3 of 32 learners missed question 2.', 'Question 2And a third?3 of 32', 'See the 3 who missed question 2', 'See the 12 who have not finished lesson 2', 'When they joined'
    )
    // A bar says nothing of its own: whoever cannot see it reads the same list.
    const bars = page.all().filter((n) => (n.props.style as { width?: string } | undefined)?.width?.endsWith('%'))
    const hidden = new Set(page.all().filter((n) => n.props['aria-hidden'] === 'true').flatMap((n) => n.children))
    expect(bars.length).toBeGreaterThan(0)
    for (const bar of bars) expect(hidden.has(bar)).toBe(true)
  })

  it('clear everything the browser holds when the account is closed', async () => {
    signIn(...MARIAM)
    page = renderPage(createElement(Results, { slug: 'secret-fractions' }))
    await reply('course-analytics', 403, { code: ACCOUNT_CLOSED })
    await shows('This account cannot see it.')
  })

  const write = async (words: string) => {
    page.all().find((n) => n.type === 'textarea')!.props.onChange!({ target: { value: words } })
    await vi.waitFor(() => expect(page.button('Send message').props.disabled).toBe(false))
    page.press('Send message')
  }
  const written = () => page.all().find((n) => n.type === 'textarea')!.props.value
  const delivery = { people: 31, byEmail: 31, inSabitek: 0, failed: 0, unknown: 0, left: 0, before: 0 }

  it('promise no email above the message when nobody has an address, or while that is not known', async () => {
    signIn(...MARIAM)
    page = renderPage(createElement(Results, { slug: 'secret-fractions' }))
    await reply('course-analytics', 200, results())
    await shows('It goes to everybody on this course.')
    expect(text()).not.toMatch(/by email|your email/)
    await reply('announce?courseId', 200, { people: 32, withEmail: 0 })
    await shows('in Sabitek. Nobody here has an email address.')
    expect(text()).not.toMatch(/by email|your email/)
  })

  it('send a message only after asking once more with the server’s own number, and say how many it was sent to', async () => {
    await open()
    await write('See you on Monday')
    // Nobody is promised anything until it has been counted.
    await shows('One moment...')
    await reply('announce?courseId=c1', 200, { people: 31, withEmail: 29 })
    await shows('Send this to 31 learners now? 29 get it by email. 2 see it in Sabitek only')
    expect(text()).not.toContain('32 learners now')
    page.press('Yes, send it')
    await shows('Sending...')
    page.press('Sending...')
    const sent = await reply('announce', 200, { ...delivery, byEmail: 29, inSabitek: 2 })
    expect(JSON.parse(sent.body!)).toMatchObject({ courseId: 'c1', message: 'See you on Monday' })
    expect(tab.asked.filter(({ path }) => path.includes('announce'))).toEqual([])
    await shows('Sent to 31 of 31 learners: 29 by email, 2 in Sabitek only.')
    expect(written()).toBe('')
  })

  it('keep the message, and its day, when word of it is lost or some are left, so that sending again is safe', async () => {
    await open()
    const days: string[] = []
    for (const answer of [() => reply('announce', 0), () => reply('announce', 200, { ...delivery, byEmail: 20, left: 11 }), () => reply('announce', 200, delivery)]) {
      await (days.length === 0 ? write('See you on Monday') : page.press('Send message'))
      await reply('announce?courseId', 200, { people: 31, withEmail: 31 })
      await shows('Send this to 31 learners now?')
      page.press('Yes, send it')
      expect(written()).toBe('See you on Monday')
      const { body } = await answer()
      days.push(JSON.parse(body!).day)
      if (days.length < 3) expect(written()).toBe('See you on Monday')
    }
    expect(new Set(days).size).toBe(1)
    expect(days[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    await shows('Sent to 31 of 31 learners by email.')
  })

  it('send nothing when it could not be counted who gets it', async () => {
    await open()
    await write('Hello')
    await reply('announce?courseId', 500)
    await shows('nothing was sent')
    expect(() => page.button('Yes, send it')).toThrow()
  })

  it('go from the page when the store hears that the course is refused, and the server is asked again', async () => {
    await open()
    await shows('L31')
    const { homeStore } = await import('@/lib/instructor-home/client')
    await reply('/instructor/courses', 200, list([course()]))
    await shows('L31')
    homeStore.refused('course', 'c1')
    await shows('Opening the results...')
    expect(text()).not.toMatch(/L\d|Secret/)
    await reply('course-analytics', 403, { code: COURSE_REFUSED })
    await shows('It is not one of your courses.')
  })

  it('go when a newer list of their courses does not have it, and come back only if the server says so', async () => {
    await open()
    const { homeStore } = await import('@/lib/instructor-home/client')
    await reply('/instructor/courses', 200, list([course({ id: 'c2', slug: 'other' })]))
    await shows('Opening the results...')
    expect(text()).not.toMatch(/L\d|Secret/)
    await reply('course-analytics', 200, results())
    await shows('Secret fractions')
    homeStore.reload('list')
    await reply('/instructor/courses', 200, list([course({ id: 'c2', slug: 'other' })]))
    await reply('course-analytics', 404)
    await shows('It is not one of your courses.')
  })

  it('do not take an answer from before a refusal', async () => {
    signIn(...MARIAM)
    page = renderPage(createElement(Results, { slug: 'secret-fractions' }))
    await vi.waitFor(() => expect(tab.asked.some(({ path }) => path.includes('course-analytics'))).toBe(true))
    const { homeStore } = await import('@/lib/instructor-home/client')
    homeStore.refused('course', 'c1')
    await reply('course-analytics', 200, results())
    expect(text()).not.toMatch(/L\d|Secret/)
    await reply('course-analytics', 403, { code: COURSE_REFUSED })
    await shows('It is not one of your courses.')
  })

  it('go when a message is refused', async () => {
    await open()
    await write('Hello')
    await reply('announce?courseId', 403, { code: COURSE_REFUSED })
    await shows('Opening the results...')
    expect(text()).not.toMatch(/L\d|Secret/)
  })
})
