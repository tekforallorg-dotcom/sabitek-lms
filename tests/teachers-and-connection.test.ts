/// <reference types="vite/client" />
import { createClient } from '@supabase/supabase-js'
import { NextRequest } from 'next/server'
import { createElement, type ComponentType } from 'react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildWorld } from '../scripts/preview/fixtures.mjs'
import { answer } from '../scripts/preview/postgrest.mjs'
import { forgetMyMembership } from '@/lib/my-membership'
import { renderPage } from './render-page'

/**
 * The pages themselves, and the routes behind them, on the made-up school of
 * scripts/preview/fixtures.mjs: what is said when the connection drops, where a
 * pupil goes on, and what a teacher may publish, save and change.
 */
type Row = Record<string, any> & { id: string }
type World = { db: Record<string, Row[]>; people: Record<string, Row> }

const here = vi.hoisted(() => ({
  who: null as null | { id: string },
  noSession: false,
  params: {} as Record<string, string>,
  query: '',
  went: [] as string[],
  said: [] as string[],
  client: null as any,
}))
const router = vi.hoisted(() => ({ push: (to: string) => here.went.push(to), replace: (to: string) => here.went.push(to) }))
const tokenOf = (person: { id: string }) => `x.${Buffer.from(JSON.stringify({ sub: person.id })).toString('base64url')}.x`

// Whole pages and their routes: slow where many tests share a machine.
vi.setConfig({ testTimeout: 30_000 })
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://made-up.test')
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'made-up')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'made-up')
vi.stubEnv('RESEND_API_KEY', 'made-up')
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: (table: string) => here.client.from(table),
    auth: {
      getSession: async () =>
        here.noSession
          ? { data: { session: null }, error: new Error('offline') }
          : { data: { session: here.who ? { user: here.who, access_token: tokenOf(here.who) } : null }, error: null },
    },
  },
}))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: here.who, userProfile: here.who, loading: false, routeResolving: false, homeRoute: null, menu: null, confirmedMenu: null }),
  watchPerson: () => {},
}))
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useParams: () => here.params,
  useSearchParams: () => new URLSearchParams(here.query),
}))
vi.mock('next/cache', () => ({ unstable_cache: (read: unknown) => read }))
vi.mock('next/link', () => ({ default: 'a' }))
vi.mock('next/image', () => ({ default: 'img' }))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/upload/file-uploader', () => ({ default: () => null }))
vi.mock('@/components/dashboard/GamificationStrip', () => ({ default: () => null }))
vi.mock('@/components/dashboard/LeaderboardCard', () => ({ default: () => null }))
vi.mock('@/components/onboarding/OnboardingChecklist', () => ({ default: () => null }))
vi.mock('@/components/ui/SabiLoader', () => ({ default: () => null, SabiPageLoader: () => null }))
vi.mock('@/components/ui/toast', () => {
  const say = (message: string) => here.said.push(message)
  return { toast: { error: say, success: say, warning: say, info: say } }
})
vi.mock('@/lib/email', () => ({ sendCourseInLibraryEmail: async () => ({ success: false }) }))

const routes = import.meta.glob<Record<string, any>>('../app/api/**/route.ts')
/** Our own API, as Next finds it: the folder whose name fits, a fixed name before a [variable] one. */
async function api(path: string, init: RequestInit = {}) {
  const url = new URL(path, 'http://app.test')
  const wanted = url.pathname.split('/').slice(2)
  const fitting = Object.keys(routes)
    .map((file) => ({ file, parts: file.split('/').slice(3, -1) }))
    .filter(({ parts }) => parts.length === wanted.length && parts.every((part, i) => part.startsWith('[') || part === wanted[i]))
    .sort((a, b) => a.parts.join('/').split('[').length - b.parts.join('/').split('[').length)[0]
  const params = Object.fromEntries(fitting.parts.flatMap((part, i) => (part.startsWith('[') ? [[part.slice(1, -1), decodeURIComponent(wanted[i])]] : [])))
  const handler = (await routes[fitting.file]())[init.method ?? 'GET']
  const { signal: _, ...rest } = init
  return handler(new NextRequest(url, rest as any), { params: Promise.resolve(params) }) as Promise<Response>
}

let db: World['db']
let people: World['people']
/** Answers in place of the usual one: for a path of ours, or a table of the database. */
let instead: (path: string, method: string) => Response | Error | undefined
let asked: string[]
let page: ReturnType<typeof renderPage> | null

beforeEach(() => {
  ;({ db, people } = buildWorld() as unknown as World)
  Object.assign(db, { certificates: [], audit_logs: [] })
  Object.assign(here, { who: null, noSession: false, params: {}, query: '', went: [], said: [] })
  instead = () => undefined
  asked = []
  page = null
  forgetMyMembership()
  here.client = createClient('http://made-up.test', 'made-up')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const device = new Map<string, string>()
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    open: (to: string) => here.went.push(to),
    localStorage: { getItem: (key: string) => device.get(key) ?? null, setItem: (key: string, value: string) => device.set(key, value), removeItem: (key: string) => device.delete(key), get length() { return device.size }, key: (i: number) => [...device.keys()][i] ?? null },
  }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const path = String(input instanceof Request ? input.url : input)
    const method = init.method ?? 'GET'
    asked.push(path)
    const other = instead(path, method)
    if (other instanceof Error) throw other
    if (other) return other
    if (path.startsWith('/')) return api(path, init)
    const reply = answer(db, {
      method, url: new URL(path), headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body ? JSON.parse(String(init.body)) : undefined,
    })
    return new Response(method === 'HEAD' || reply.status === 204 ? null : JSON.stringify(reply.body), {
      status: reply.status, headers: { 'Content-Type': 'application/json', ...reply.headers },
    })
  })
})
afterEach(() => page?.close())
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const offline = () => new TypeError('Failed to fetch')
const down = (table: string) => (path: string) =>
  new URL(path, 'http://app.test').pathname === `/rest/v1/${table}` ? Response.json({ message: 'down' }, { status: 500 }) : undefined
const open = async (load: Promise<{ default: ComponentType<any> }>, props: object = {}) => {
  page = renderPage(createElement((await load).default, props))
  return page
}
const see = (text: string) => vi.waitFor(() => expect(page!.text()).toContain(text), { timeout: 4000 })
const links = () => page!.all().filter((n) => n.type === 'a').map((n) => String(n.props.href))
const courseCalled = (title: string, status = 'published') => db.courses.find((course) => course.title === title && course.status === status)!
const lessonsOf = (course: Row) => db.lessons.filter((lesson) => lesson.course_id === course.id)
const as = (who: string) => (here.who = people[who] as unknown as { id: string })
const ask = async (path: string, init: RequestInit = {}) => {
  const res = await api(path, { ...init, headers: { authorization: `Bearer ${tokenOf(here.who!)}`, 'Content-Type': 'application/json' } })
  return { status: res.status, body: await res.json() }
}

describe('when the connection drops', () => {
  const PAGES: [string, () => Promise<unknown>, string, string][] = [
    ['the class link', () => open(import('@/app/c/[cohortSlug]/page'), { params: Promise.resolve({ cohortSlug: 'ss-1a' }) }), 'We could not open your class link.', 'SS 1A'],
    ['the learner dashboard', () => open(import('@/app/dashboard/page')), 'We could not open your dashboard.', 'Our own biology'],
    ['a course', () => open(import('@/app/courses/[slug]/page')), 'We could not open this course.', 'Our own biology'],
    ['the reports', () => open(import('@/app/institution/reports/page')), 'We could not load your reports.', 'SS 1A'],
    ['the school dashboard', () => open(import('@/app/institution/dashboard/page')), 'We could not open your dashboard.', 'Hilltop'],
    ['a programme', () => open(import('@/app/institution/programs/[id]/page')), 'We could not open this program.', 'Science'],
  ]
  const EMPTY = /not found|haven.t enrolled|No cohorts|No institution|not a member|no courses/i
  const person = (name: string) => (/class link|learner|^a course/.test(name) ? 'classmate' : 'principal')
  const ready = (name: string) => {
    as(person(name))
    here.params = name === 'a programme' ? { id: db.programs.find((one) => one.name === 'Science')!.id } : { slug: courseCalled('Our own biology').slug }
  }

  it.each(PAGES)('%s says so, and opens with Try again', async (name, openIt, message, content) => {
    ready(name)
    const answers: (Response | Error)[] = [offline(), new Response('<html>Blocked by the school filter</html>', { status: 404 }), new Response('<html>Sign in to the WiFi</html>'), Response.json({ error: 'Failed' }, { status: 500 })]
    let next: Response | Error | undefined = answers.shift()
    instead = (path) => (path.startsWith('/api/') ? (next instanceof Response ? next.clone() : next) : undefined)
    await openIt()
    await see(message)
    expect(page!.text()).not.toMatch(EMPTY)
    while (answers.length) {
      next = answers.shift()
      const before = asked.length
      page!.press('Try again')
      await vi.waitFor(() => expect(asked.length).toBeGreaterThan(before))
      // The message that is there may still be the last one.
      await new Promise((done) => setTimeout(done, 30))
      await see(message)
      expect(page!.text()).not.toMatch(EMPTY)
    }
    instead = () => undefined
    page!.press('Try again')
    await see(content)
  })

  it.each(PAGES)('%s opens by itself when the browser is back online', async (name, openIt, message, content) => {
    ready(name)
    instead = (path) => (path.startsWith('/api/') ? offline() : undefined)
    await openIt()
    await see(message)
    instead = () => undefined
    // Each computer of a class at a moment of its own: this one at once.
    const moment = vi.spyOn(Math, 'random').mockReturnValue(0)
    window.dispatchEvent(new Event('online'))
    moment.mockRestore()
    await see(content)
  })

  it('a session that could not be renewed is not taken for a stranger', async () => {
    ready('a course')
    here.noSession = true
    await open(import('@/app/courses/[slug]/page'))
    await see('We could not open this course.')
    expect(asked).toEqual([])
  })

  it('"not found" is said when our server says it', async () => {
    await open(import('@/app/c/[cohortSlug]/page'), { params: Promise.resolve({ cohortSlug: 'no-such-class' }) })
    await see('Cohort not')
    page!.close()
    as('classmate')
    here.params = { slug: 'no-such-course' }
    await open(import('@/app/courses/[slug]/page'))
    await see('Course not found')
    page!.close()
    as('newsolo')
    await open(import('@/app/dashboard/page'))
    await see('enrolled in any courses yet')
    page!.close()
    await open(import('@/app/institution/dashboard/page'))
    await see('You are not a member of any institution yet.')
  })

  it.each([
    ['cohorts', '/api/cohorts/by-slug/ss-1a'],
    ['courses', '/api/learner/course-data?courseSlug='],
    ['lessons', '/api/learner/course-data?courseSlug='],
    ['user_progress', '/api/learner/course-data?courseSlug='],
    ['course_enrollments', '/api/learner/dashboard-data'],
    ['courses', '/api/learner/dashboard-data'],
  ])('our own database being down (%s) is an error of %s, never a "no"', async (table, path) => {
    as('classmate')
    instead = down(table)
    expect((await ask(path.endsWith('=') ? path + courseCalled('Our own biology').slug : path)).status).toBe(500)
  })

  it('a dashboard with one part missing shows the rest and says so', async () => {
    as('classmate')
    instead = down('programs')
    await open(import('@/app/dashboard/page'))
    await see('We could not load everything.')
    expect(page!.text()).toContain('Our own biology')
    instead = () => undefined
    page!.press('Try again')
    await see('My Programs')
    expect(page!.text()).not.toContain('We could not load everything.')
  })
})

describe('where a pupil goes on', () => {
  const done = (course: Row, lessons: Row[], who = people.classmate.id) =>
    lessons.forEach((lesson, i) => db.user_progress.push({ id: `p${i}-${lesson.id}`, user_id: who, lesson_id: lesson.id, course_id: course.id, completed_at: `2027-01-01T0${i % 10}:00:00Z` }))
  const pass = (course: Row, lessons: Row[], who = people.classmate.id) =>
    lessons.forEach((lesson) => db.quiz_attempts.push({ id: `a-${lesson.id}`, user_id: who, lesson_id: lesson.id, course_id: course.id, passed: true }))

  it('the dashboard opens the first lesson not done, in the order of the modules', async () => {
    as('classmate')
    const course = courseCalled('Our own biology')
    const lessons = lessonsOf(course)
    done(course, lessons.slice(0, 5))
    pass(course, lessons.slice(0, 5))
    await open(import('@/app/dashboard/page'))
    await see('Continue lesson')
    expect(page!.text()).toContain(lessons[5].title)
    expect(links()).toContain(`/courses/${course.slug}/lessons/${lessons[5].slug}`)
  })

  it('one that is done but whose quiz is not passed comes before the locked ones after it', async () => {
    as('classmate')
    const course = courseCalled('Our own biology')
    const lessons = lessonsOf(course)
    done(course, lessons.slice(0, 3))
    pass(course, lessons.slice(0, 2))
    expect((await ask('/api/learner/resume')).body.resume).toMatchObject({ lesson_slug: lessons[2].slug, completed_lessons: 3, total_lessons: 8 })
  })

  it('never in a course behind another one of the programme, or after leaving the class', async () => {
    here.who = { id: db.cohort_members.find((one) => one.id.startsWith('00000015') && one.cohort_id.endsWith('000000000001'))!.user_id }
    const locked = courseCalled('Writing with care')
    db.course_enrollments = db.course_enrollments.filter((one) => one.user_id !== here.who!.id || one.course_id === locked.id)
    db.user_progress = []
    expect((await ask('/api/learner/resume')).body.resume).toBeNull()
    as('leaver')
    expect((await ask('/api/learner/resume')).body.resume).toBeNull()
  })

  it('the course page has the same lesson beside the progress, with its module open', async () => {
    as('classmate')
    const course = courseCalled('Our own biology')
    const lessons = lessonsOf(course)
    done(course, lessons.slice(0, 5))
    pass(course, lessons.slice(0, 5))
    here.params = { slug: course.slug }
    await open(import('@/app/courses/[slug]/page'))
    await see(`Next: ${lessons[5].title}`)
    // The second module is open, and the first is not.
    expect(page!.text()).toContain(lessons[6].title)
    expect(page!.text()).not.toContain(lessons[0].title)
    page!.press('Continue learning')
    expect(here.went).toEqual([`/courses/${course.slug}/lessons/${lessons[5].slug}`])
  })
})

describe('the course page says what to do next', () => {
  const showing = async (who: string, title: string) => {
    as(who)
    here.params = { slug: courseCalled(title).slug }
    await open(import('@/app/courses/[slug]/page'))
  }
  it('a visitor is asked to enroll, and sees no lesson names to open', async () => {
    await showing('newsolo', 'Working with language AI')
    await see('This course has 13 lessons.')
    page!.button('Enroll')
    expect(page!.text()).not.toContain('Finding names and places')
    page!.press('Enroll')
    await see('Start learning')
    expect(db.course_enrollments.filter((one) => one.user_id === people.newsolo.id)).toHaveLength(1)
  })
  it('part way, and a locked lesson names the one before it', async () => {
    await showing('at3', 'Working with language AI')
    await see('You’ve finished 3 of 13 lessons.')
    const row = page!.all().find((n) => n.type === 'button' && page!.textOf(n).includes('Foundations: quiz'))!
    row.props.onClick!()
    await see('Finish “Natural Language Processing (NLP) - How AI Understands Human Language” to open this lesson.')
    expect(here.went).toEqual([])
  })
  it('all done: the certificate is asked for here', async () => {
    await showing('at13', 'Working with language AI')
    await see('You’ve finished all 13 lessons.')
    page!.button('Get certificate')
  })
  it('a quiz added since comes before the certificate, and the one they have is still there', async () => {
    const course = courseCalled('Working with language AI')
    await showing('lateQuiz', course.title)
    await see('All lessons completed. One quiz remains.')
    expect(page!.text()).toContain('Next: the quiz in “Natural Language Processing')
    expect(page!.text()).not.toMatch(/Get certificate|View certificate/)
    expect(page!.text()).toContain('Quiz to pass')
    page!.close()
    db.certificates.push({ id: 'theirs', user_id: people.lateQuiz.id, course_id: course.id } as unknown as Row)
    await showing('lateQuiz', course.title)
    await see('View certificate')
    expect(page!.text()).not.toContain('Get certificate')
    page!.press('View certificate')
    expect(here.went).toEqual(['/certificates/theirs'])
  })
  it('offers nothing the server refuses: paid, and a place that has ended', async () => {
    await showing('newsolo', 'Writing with care')
    await see('This is a paid course.')
    expect(page!.text()).not.toContain('Enroll')
    expect(links()).toContain('/support')
    page!.press('See your courses')
    expect(here.went).toEqual(['/dashboard'])
    page!.close()
    await showing('ended', 'Writing with care')
    await see('This course is not open to you at the moment.')
    expect(page!.text()).not.toMatch(/Enroll|Continue learning|Start learning/)
    page!.close()
    here.who = null
    here.params = { slug: courseCalled('Writing with care').slug }
    await open(import('@/app/courses/[slug]/page'))
    await see('Sign in to see if it is open to you.')
    expect(page!.text()).not.toContain('Enroll')
  })
  it('a cohort that is over still lets its people go on, and no lesson is opened to find out', async () => {
    await showing('graduate', 'Writing with care')
    await see('Start learning')
    expect(page!.text()).not.toContain('not open to you')
    expect(asked.filter((path) => path.includes('lesson-data'))).toEqual([])
  })
  it('the course page and the lesson page agree on who may go on', async () => {
    for (const [who, title, may] of [['graduate', 'Writing with care', true], ['ended', 'Writing with care', false], ['classmate', 'Our own biology', true]] as const) {
      as(who)
      const course = courseCalled(title)
      const { body } = await ask(`/api/learner/course-data?courseSlug=${course.slug}`)
      const lesson = await ask(`/api/learner/lesson-data?courseSlug=${course.slug}&lessonSlug=${lessonsOf(course)[0].slug}`)
      const handedOut = (lesson.body.data ?? lesson.body).lessons.some((one: object) => 'content' in one)
      expect([who, (body.data ?? body).mayGoOn, handedOut]).toEqual([who, may, may])
    }
  })
  it('when it cannot be read whether they may go on, it is a connection problem and not a no', async () => {
    // Only the read behind that question: who is in which cohort, with its programme.
    instead = (path) => (path.includes('/cohort_members') && decodeURIComponent(path).includes('cohorts!inner(program_id)') ? Response.json({ message: 'down' }, { status: 500 }) : undefined)
    as('graduate')
    expect((await ask(`/api/learner/course-data?courseSlug=${courseCalled('Writing with care').slug}`)).status).toBe(500)
    await showing('graduate', 'Writing with care')
    await see('We could not open this course.')
    expect(page!.text()).not.toContain('not open to you')
  })
  it('a course for the members of a cohort says so to everybody else, without saying that it is there', async () => {
    await showing('newsolo', 'Our own biology')
    await see('the course is only for the members of a cohort')
    page!.button('See your courses')
  })
  it('behind another course: that one is named, and every lesson is locked', async () => {
    await showing('behind', 'Writing with care')
    await see('Finish “Reading with care” to open this course.')
    page!.press('Go to that course')
    expect(here.went).toEqual([`/courses/${courseCalled('Reading with care').slug}`])
  })
})

describe('preview as pupil', () => {
  const course = () => courseCalled('Biology, second term', 'draft')
  it('shows a draft as the class will see it, marked, and records nothing', async () => {
    as('writer')
    here.params = { slug: course().slug }
    here.query = 'preview=1'
    db.user_progress.push({ id: 'own', user_id: people.writer.id, lesson_id: lessonsOf(course())[0].id, course_id: course().id, completed_at: 'then' })
    const before = JSON.stringify([db.user_progress, db.quiz_attempts, db.course_enrollments, db.lesson_notes])
    await open(import('@/app/courses/[slug]/page'))
    await see('Nothing you do here is saved.')
    expect(page!.text()).toContain('This course has 8 lessons.')
    expect(page!.text()).not.toContain('Enroll')
    page!.press('Start learning')
    expect(here.went).toEqual([`/courses/${course().slug}/preview/${lessonsOf(course())[0].slug}`])
    expect(JSON.stringify([db.user_progress, db.quiz_attempts, db.course_enrollments, db.lesson_notes])).toBe(before)
  })
  it('is for the teacher of the course only', async () => {
    as('classmate')
    here.params = { slug: courseCalled('Our own biology').slug }
    here.query = 'preview=1'
    await open(import('@/app/courses/[slug]/page'))
    await see('Start learning')
    expect(page!.text()).not.toContain('Preview.')
  })
})

describe('the course builder', () => {
  const course = () => courseCalled('Biology, second term', 'draft')
  const edit = async () => {
    as('writer')
    here.params = { slug: course().slug }
    await open(import('@/app/instructor/courses/[slug]/page'))
    await see('Course outline')
  }
  const inOrder = () => lessonsOf(course()).sort((a, b) => a.lesson_order - b.lesson_order).map((one) => one.title)
  const quizLesson = (title = 'Week 1: quiz', module_id: string | null = null) =>
    db.lessons.push({ id: 'quiz-lesson', course_id: course().id, title, slug: 'week-1-quiz', content_type: 'quiz', lesson_order: 99, module_id })

  it('without lessons it asks for the first one, and offers no publishing', async () => {
    db.lessons = db.lessons.filter((lesson) => lesson.course_id !== course().id)
    await edit()
    await see('Add your first lesson.')
    expect(() => page!.button('Publish course')).toThrow()
    page!.press('Add a lesson')
    await see('Your first lesson.')
  })

  it('names what stops publishing, and the button leads there', async () => {
    quizLesson()
    db.quizzes.find((quiz) => quiz.lesson_id === lessonsOf(course())[0].id)!.questions = []
    await edit()
    await see('Also missing:')
    const first = lessonsOf(course())[0]
    expect(page!.text()).toContain(`“${first.title}” needs questions.`)
    expect(page!.all().find((n) => n.type === 'a' && page!.textOf(n) === 'Add questions')!.props.href).toBe(`/instructor/lessons/${first.id}/quiz`)
    expect(links()).toContain('/instructor/lessons/quiz-lesson/quiz')
    expect(() => page!.button('Publish course')).toThrow()
  })

  it('looks again when it is published: questions may have gone in another tab', async () => {
    await edit()
    await see('Your course is ready for learners.')
    const first = lessonsOf(course())[0]
    db.quizzes.find((quiz) => quiz.lesson_id === first.id)!.questions = []
    page!.press('Publish course')
    await see('goes to your organisation')
    confirm('Publish')
    await see(`“${first.title}” needs questions.`)
    expect(course().status).toBe('draft')
  })

  /** In the question that is asked before it happens. */
  const confirm = (label: string) =>
    page!.all().find((n) => n.type === 'button' && page!.textOf(n).trim() === label)!.props.onClick!()
  const publish = async () => {
    await edit()
    const { slug } = course()
    await see('Your course is ready for learners.')
    page!.press('Publish course')
    await see('goes to your organisation')
    confirm('Publish')
    await see('An admin of your organisation still needs to add it to a programme.')
    expect(db.courses.find((one) => one.slug === slug)!.status).toBe('published')
  }
  it('says what happens next, and that the admin was told', async () => {
    await publish()
    await see('We told your admin.')
    expect(db.notifications.filter((one) => one.user_id === people.principal.id)).toHaveLength(1)
    expect(() => page!.button('Publish course')).toThrow()
  })
  it.each([['notifications'], ['institution_members']])('says so when the admin could not be told (%s)', async (table) => {
    instead = (path, method) => (table !== 'notifications' || method === 'POST' ? down(table)(path) : undefined)
    await publish()
    await see('Please tell them yourself.')
  })
  it("puts the database's refusal in plain words", async () => {
    await edit()
    await see('Your course is ready for learners.')
    instead = (path, method) => (method === 'PATCH' && path.includes('/courses?') ? Response.json({ code: 'P0001', message: 'course_has_empty_quiz' }, { status: 400 }) : undefined)
    page!.press('Publish course')
    await see('goes to your organisation')
    confirm('Publish')
    await vi.waitFor(() => expect(here.said.join()).toContain('has no questions yet'))
  })
  it('asks before it hides a published course', async () => {
    const { id } = course()
    course().status = 'published'
    as('writer')
    here.params = { slug: db.courses.find((one) => one.id === id)!.slug }
    await open(import('@/app/instructor/courses/[slug]/page'))
    await see('in the Course Library')
    page!.press('Unpublish')
    await see('hidden from learners until you publish it again')
    expect(db.courses.find((one) => one.id === id)!.status).toBe('published')
    confirm('Keep it published')
    expect(db.courses.find((one) => one.id === id)!.status).toBe('published')
    page!.press('Unpublish')
    await see('hidden from learners until you publish it again')
    page!.all().filter((n) => n.type === 'button' && page!.textOf(n).trim() === 'Unpublish').forEach((n) => n !== page!.button('Unpublish') && n.props.onClick!())
    await see('Draft. Learners cannot see it yet.')
  })

  const LOADED = '2027-01-01T08:00:00.123456+00:00'
  const LINK = 'https://www.youtube.com/watch?v=...'
  const row = (title: string) => page!.all().find((n) => n.type === 'button' && /^\d+/.test(page!.textOf(n)) && page!.textOf(n).includes(title))!.props.onClick!()
  const openLesson = async () => {
    const lesson = lessonsOf(course())[0]
    Object.assign(lesson, { content_type: 'youtube', youtube_url: 'https://youtu.be/first', updated_at: LOADED })
    await edit()
    row(lesson.title)
    await see(`You’re editing “${lesson.title}”.`)
    page!.type(LINK, 'https://youtu.be/mine')
    await vi.waitFor(() => expect(typed()).toBe('https://youtu.be/mine'))
    return lesson
  }
  const typed = () => page!.all().find((n) => n.props.placeholder === LINK)?.props.value

  it('saves a lesson nobody else has touched, under a new version, and leaves it open', async () => {
    const lesson = await openLesson()
    const order = lesson.lesson_order
    await see('not in the course yet')
    page!.press('Save lesson')
    await see('Saved.')
    expect(lesson).toMatchObject({ youtube_url: 'https://youtu.be/mine', lesson_order: order })
    expect(lesson.updated_at).not.toBe(LOADED)
    // The next save is over the version just made.
    page!.type(LINK, 'https://youtu.be/second')
    await see('not in the course yet')
    page!.press('Save lesson')
    await vi.waitFor(() => expect(lesson.youtube_url).toBe('https://youtu.be/second'))
    await see('Saved.')
  })

  it('a late save keeps both versions: neither is lost, whichever is chosen', async () => {
    const lesson = await openLesson()
    Object.assign(lesson, { youtube_url: 'https://youtu.be/theirs', updated_at: '2027-01-01T09:00:00+00:00' })
    page!.press('Save lesson')
    await see('This lesson was changed somewhere else')
    expect(lesson.youtube_url).toBe('https://youtu.be/theirs')
    expect(typed()).toBe('https://youtu.be/mine')
    expect(page!.text()).toContain('https://youtu.be/theirs')

    page!.press('Save mine instead')
    await see('Another version of this lesson')
    expect(lesson.youtube_url).toBe('https://youtu.be/mine')

    page!.press('Bring it back')
    await vi.waitFor(() => expect(typed()).toBe('https://youtu.be/theirs'))
    await see('not in the course yet')
    page!.press('Save lesson')
    await vi.waitFor(() => expect(lesson.youtube_url).toBe('https://youtu.be/theirs'))
    await see('Another version of this lesson')
    page!.press('Bring it back')
    await vi.waitFor(() => expect(typed()).toBe('https://youtu.be/mine'))
  })

  it('taking the other version keeps the one that was typed here', async () => {
    const lesson = await openLesson()
    Object.assign(lesson, { youtube_url: 'https://youtu.be/theirs', updated_at: '2027-01-01T09:00:00+00:00' })
    page!.press('Save lesson')
    await see('This lesson was changed somewhere else')
    page!.press('Use the other version')
    await vi.waitFor(() => expect(typed()).toBe('https://youtu.be/theirs'))
    await see('A draft from today')
    page!.press('Bring it back')
    await vi.waitFor(() => expect(typed()).toBe('https://youtu.be/mine'))
  })

  it('says so when the device has no room for the version that would go', async () => {
    const lesson = await openLesson()
    Object.assign(lesson, { youtube_url: 'https://youtu.be/theirs', updated_at: '2027-01-01T09:00:00+00:00' })
    window.localStorage.setItem = () => { throw new Error('full') }
    page!.press('Save lesson')
    await see('This lesson was changed somewhere else')
    page!.press('Save mine instead')
    await see('This device has no room to keep the other version.')
    expect(lesson.youtube_url).toBe('https://youtu.be/theirs')
    page!.press('Save mine instead')
    await vi.waitFor(() => expect(lesson.youtube_url).toBe('https://youtu.be/mine'))
  })

  it('a lesson deleted in another tab can be saved as a new one', async () => {
    const lesson = await openLesson()
    db.lessons = db.lessons.filter((one) => one.id !== lesson.id)
    page!.press('Save lesson')
    await see('This lesson was deleted somewhere else')
    page!.press('Save as a new lesson')
    await see('Saved.')
    expect(lessonsOf(course()).filter((one) => one.youtube_url === 'https://youtu.be/mine')).toHaveLength(1)
  })

  it.each([['the same text', 'https://youtu.be/mine'], ['more typed since', 'https://youtu.be/mine-and-more']])('its own save, when word of it was lost, is not a conflict (%s)', async (_, then) => {
    const lesson = await openLesson()
    let lost = false
    instead = (path, method) => {
      if (lost || method !== 'PATCH' || !path.includes('/lessons?')) return
      lost = true
      // Saved, and the connection drops before the browser hears.
      Object.assign(lesson, { youtube_url: 'https://youtu.be/mine', content: '', pdf_url: null, powerpoint_url: null, duration_minutes: null, updated_at: '2027-01-01T09:00:00+00:00' })
      return offline()
    }
    page!.press('Save lesson')
    await see('What you typed is still here')
    expect(typed()).toBe('https://youtu.be/mine')
    page!.type(LINK, then)
    await vi.waitFor(() => expect(typed()).toBe(then))
    page!.press('Save lesson')
    await see('Saved.')
    expect(lesson.youtube_url).toBe(then)
  })

  it('a new lesson sent twice because the answer was lost is one lesson', async () => {
    await edit()
    const before = lessonsOf(course()).length
    page!.press('Add a lesson')
    await see('A new lesson.')
    page!.type('Lesson title', 'Cells')
    await see('not in the course yet')
    let lost = false
    instead = (path, method) => {
      if (lost || method !== 'POST' || !path.includes('/rest/v1/lessons')) return
      lost = true
      return offline()
    }
    const sending = vi.spyOn(globalThis, 'fetch')
    page!.press('Save lesson')
    await see('What you typed is still here')
    const sent = JSON.parse(String(sending.mock.calls.find(([path, init]) => String(path).includes('/rest/v1/lessons') && init?.method === 'POST')![1]!.body))
    db.lessons.push({ ...sent, updated_at: LOADED })
    page!.press('Save lesson')
    await see('Saved.')
    expect(lessonsOf(course())).toHaveLength(before + 1)
  })

  it('what is not saved is not left without asking', async () => {
    const lesson = await openLesson()
    const other = lessonsOf(course())[1]
    row(other.title)
    await see(`Save “${lesson.title}” first?`)
    page!.press('Keep editing')
    await vi.waitFor(() => expect(page!.text()).not.toContain('first?'))
    expect(typed()).toBe('https://youtu.be/mine')
    row(other.title)
    await see(`Save “${lesson.title}” first?`)
    page!.press('Save and go on')
    await see(`You’re editing “${other.title}”.`)
    expect(lesson.youtube_url).toBe('https://youtu.be/mine')
  })

  it('left with the browser’s Back, the whole form waits on the device and is offered', async () => {
    const lesson = await openLesson()
    page!.type('Lesson title', 'A better title')
    await vi.waitFor(() => expect(page!.all().some((n) => n.props.value === 'A better title')).toBe(true))
    page!.close()
    await edit()
    await see('Draft on this device')
    row(lesson.title)
    await see('A draft from today')
    expect(typed()).toBe('https://youtu.be/first')
    page!.press('Bring it back')
    await vi.waitFor(() => expect(typed()).toBe('https://youtu.be/mine'))
    expect(page!.all().some((n) => n.props.value === 'A better title')).toBe(true)
    page!.press('Save lesson')
    await see('Saved.')
    expect(lesson).toMatchObject({ title: 'A better title', youtube_url: 'https://youtu.be/mine' })
  })

  it('"Save and go on" stays when more was typed while it was being saved', async () => {
    const lesson = await openLesson()
    const other = lessonsOf(course())[1]
    row(other.title)
    await see('first?')
    let answer = () => {}
    const wait = new Promise<void>((go) => { answer = go })
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      if (init.method === 'PATCH' && String(input).includes('/lessons?')) await wait
      return real(input, init)
    })
    page!.press('Save and go on')
    await see('Saving...')
    page!.type(LINK, 'https://youtu.be/newer')
    await vi.waitFor(() => expect(typed()).toBe('https://youtu.be/newer'))
    answer()
    await see('not in the course yet')
    expect(typed()).toBe('https://youtu.be/newer')
    expect(lesson.youtube_url).toBe('https://youtu.be/mine')
    expect(here.said).toContain('Saved. You wrote more since, so this stays open.')
  })

  const sendOnce = (path: string) => {
    let lost = false
    const real = globalThis.fetch
    // It arrives, and the answer does not.
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      const answer = await real(input, init)
      if (lost || init.method !== 'POST' || !String(input).includes(path)) return answer
      lost = true
      throw offline()
    })
  }
  const modulesOf = () => db.modules.filter((one) => one.course_id === course().id)

  it('a module sent twice because the answer was lost is one module, as it was typed last', async () => {
    await edit()
    const before = modulesOf().length
    page!.press('Add a module')
    await see('A module groups lessons')
    page!.type('For example: Week 1', 'Week 3')
    await see('not in the course yet')
    sendOnce('/modules')
    page!.press('Add module')
    await see('What you typed is still here')
    page!.type('For example: Week 1', 'Week three')
    await vi.waitFor(() => expect(page!.all().some((n) => n.props.value === 'Week three')).toBe(true))
    page!.all().filter((n) => n.type === 'button' && page!.textOf(n) === 'Add module').at(-1)!.props.onClick!()
    await see('Saved.')
    expect(modulesOf()).toHaveLength(before + 1)
    expect(modulesOf().at(-1)!.title).toBe('Week three')
  })

  it('the first lesson of an empty course makes one "Main Content", however often it is sent', async () => {
    db.lessons = db.lessons.filter((lesson) => lesson.course_id !== course().id)
    db.modules = db.modules.filter((one) => one.course_id !== course().id)
    await edit()
    await see('Add your first lesson.')
    page!.press('Add a lesson')
    await see('Your first lesson.')
    page!.type('Lesson title', 'Cells')
    await see('not in the course yet')
    sendOnce('/modules')
    page!.press('Save lesson')
    await see('What you typed is still here')
    page!.press('Save lesson')
    await see('Saved.')
    expect(modulesOf().map((one) => one.title)).toEqual(['Main Content'])
    expect(lessonsOf(course())).toMatchObject([{ title: 'Cells', module_id: modulesOf()[0].id }])
  })

  it('a quiz for a module is made once, also when the answer was lost', async () => {
    await edit()
    const quizzes = () => lessonsOf(course()).filter((one) => one.content_type === 'quiz')
    sendOnce('/rest/v1/lessons')
    page!.press('Add a quiz')
    await vi.waitFor(() => expect(here.said.join()).toContain('The quiz was not added.'))
    expect(quizzes()).toHaveLength(1)
    page!.all().filter((n) => n.type === 'button' && page!.textOf(n) === 'Add a quiz').forEach((n) => n.props.onClick!())
    await vi.waitFor(() => expect(here.went.length).toBeGreaterThan(0))
    expect(quizzes().filter((one) => one.module_id === quizzes()[0].module_id)).toHaveLength(1)
  })

  it('the quiz that replaces one that was moved is the same from two tabs', async () => {
    const [first, second] = modulesOf()
    // The quiz of the first module went to the second.
    db.lessons.push({ id: first.id, course_id: course().id, title: 'Moved', slug: 'moved', content_type: 'quiz', lesson_order: 98, module_id: second.id })
    const { quizOfModule } = await import('@/components/course-builder/places')
    as('writer')
    const ids = await Promise.all([quizOfModule(course() as never, first as never), quizOfModule(course() as never, first as never)])
    expect(ids[0]).toBe(ids[1])
    expect(ids[0]).not.toBe(first.id)
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/)
    const own = () => lessonsOf(course()).filter((one) => one.content_type === 'quiz' && one.module_id === first.id)
    expect(own()).toHaveLength(1)
    // That one is moved as well, and the next is the same again wherever it is asked for.
    own()[0].module_id = second.id
    const next = await Promise.all([quizOfModule(course() as never, first as never), quizOfModule(course() as never, first as never)])
    expect(new Set([first.id, ids[0], ...next]).size).toBe(3)
    expect(own()).toHaveLength(1)
  })

  it('the quiz that closes a module has no choice of module; a lesson with a quiz keeps it', async () => {
    const [first, second] = modulesOf()
    db.lessons.push({ id: first.id, course_id: course().id, title: 'Its quiz', slug: 'its-quiz', content_type: 'quiz', lesson_order: 98, module_id: first.id })
    const choices = () => page!.all().filter((n) => n.type === 'option').map((n) => n.props.value)
    await edit()
    row('Its quiz')
    await see('You’re editing “Its quiz”.')
    expect(choices()).toEqual([])
    expect(page!.text()).toContain('Add questions')
    // This one has questions of its own, and is a lesson all the same.
    const lesson = lessonsOf(course())[0]
    expect(db.quizzes.some((quiz) => quiz.lesson_id === lesson.id)).toBe(true)
    row(lesson.title)
    await see(`You’re editing “${lesson.title}”.`)
    expect(choices()).toEqual(expect.arrayContaining([first.id, second.id]))
  })

  it('moves a lesson in front of the quiz of its new module, and refuses to move the quiz', async () => {
    const [first, second] = modulesOf()
    const quizOf = (module_id: string, id: string) => db.lessons.push({ id, course_id: course().id, title: `Quiz ${id}`, slug: `quiz-${id}`, content_type: 'quiz', lesson_order: 90, module_id, updated_at: LOADED })
    quizOf(first.id, 'qa')
    quizOf(second.id, 'qb')
    const { lessonPlace } = await import('@/components/course-builder/places')
    as('writer')
    const place = lessonPlace(course() as never, () => [], () => {})
    const quiz = db.lessons.find((one) => one.id === 'qa')!
    await expect(place.replace({ ...quiz } as never, { ...place.formOf(quiz as never), module_id: second.id })).rejects.toThrow('A quiz stays in its own module.')
    expect(quiz).toMatchObject({ module_id: first.id, updated_at: LOADED })
    // Its title can be changed.
    expect(await place.replace({ ...quiz } as never, { ...place.formOf(quiz as never), title: 'A better name' })).toMatchObject({ title: 'A better name', module_id: first.id })

    const lesson = lessonsOf(course())[0]
    Object.assign(lesson, { content_type: 'text', lesson_order: 200, updated_at: LOADED })
    expect(await place.replace({ ...lesson } as never, { ...place.formOf(lesson as never), module_id: second.id })).toMatchObject({ module_id: second.id })
    expect(db.lessons.find((one) => one.id === 'qb')!.lesson_order).toBeGreaterThan(200)
  })

  it('a deleted quiz is not brought back beside the one its module has now', async () => {
    const [first] = modulesOf()
    db.lessons.push({ id: 'qa', course_id: course().id, title: 'Quiz', slug: 'quiz', content_type: 'quiz', lesson_order: 90, module_id: first.id })
    const { lessonPlace } = await import('@/components/course-builder/places')
    as('writer')
    const place = lessonPlace(course() as never, () => [], () => {})
    await expect(place.insert('old', { ...place.formOf(db.lessons.at(-1) as never), title: 'Old quiz' })).rejects.toThrow('This module has a quiz already.')
    expect(lessonsOf(course()).filter((one) => one.content_type === 'quiz')).toHaveLength(1)
  })

  it('a course where a quiz was moved before still opens, saves and is published', async () => {
    const [first, second] = modulesOf()
    for (const [id, lesson_order] of [['qa', 90], [second.id, 91]] as const) {
      db.lessons.push({ id, course_id: course().id, title: `Quiz ${id === 'qa' ? 'moved' : 'own'}`, slug: `quiz-${id}`, content_type: 'quiz', lesson_order, module_id: second.id, updated_at: LOADED })
      db.quizzes.push({ id: `of-${id}`, lesson_id: id, title: 'Check', questions: [{ id: 'q', question: 'Why?' }], created_at: LOADED })
    }
    expect(first.id).not.toBe(second.id)
    await edit()
    row('Quiz moved')
    await see('You’re editing “Quiz moved”.')
    page!.type('Quiz title', 'Quiz that was moved')
    await see('not in the course yet')
    page!.press('Save lesson')
    await see('Saved.')
    expect(db.lessons.find((one) => one.id === 'qa')).toMatchObject({ title: 'Quiz that was moved', module_id: second.id })
    page!.press('Overview')
    await see('Your course is ready for learners.')
    page!.press('Publish course')
    await see('goes to your organisation')
    confirm('Publish')
    await see('It is in the Course Library')
  })

  it('a module saved by another tab at the same moment is not overwritten, and both texts are kept', async () => {
    const theModule = modulesOf()[0]
    Object.assign(theModule, { updated_at: LOADED, description: null })
    await edit()
    page!.all().find((n) => n.props['aria-label'] === `Edit module “${theModule.title}”`)!.props.onClick!()
    await see('A module groups lessons')
    page!.type('For example: Week 1', 'Mine')
    await see('not in the course yet')
    // The other tab's save lands when this one's is on its way already.
    const real = globalThis.fetch
    let first = true
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      if (first && init.method === 'PATCH' && String(input).includes('/rest/v1/modules')) {
        first = false
        Object.assign(theModule, { title: 'Theirs', updated_at: '2027-01-01T09:00:00+00:00' })
      }
      return real(input, init)
    })
    page!.press('Save module')
    await see('This module was changed somewhere else')
    expect(theModule.title).toBe('Theirs')
    page!.press('Save mine instead')
    await see('Another version of this module')
    expect(theModule.title).toBe('Mine')
  })

  it('a module whose place alone was changed is saved without a question', async () => {
    const theModule = modulesOf()[0]
    Object.assign(theModule, { updated_at: LOADED, description: null })
    await edit()
    page!.all().find((n) => n.props['aria-label'] === `Edit module “${theModule.title}”`)!.props.onClick!()
    await see('A module groups lessons')
    Object.assign(theModule, { order_index: 7, updated_at: '2027-01-01T09:00:00+00:00' })
    page!.type('For example: Week 1', 'Mine')
    await see('not in the course yet')
    page!.press('Save module')
    await see('Saved.')
    expect(theModule).toMatchObject({ title: 'Mine', order_index: 7 })
  })

  it('no two things on the page have the same id, also when a module and its quiz share one', async () => {
    const theModule = modulesOf()[0]
    db.lessons.push({ id: theModule.id, course_id: course().id, title: 'Its quiz', slug: 'its-quiz', content_type: 'quiz', lesson_order: 98, module_id: theModule.id })
    await edit()
    const ids = page!.all().flatMap((n) => (n.props.id ? [String(n.props.id)] : []))
    expect(ids).toEqual(expect.arrayContaining([`outline-module-${theModule.id}`, `outline-quiz-${theModule.id}`]))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('details typed while they are being saved stay open', async () => {
    await edit()
    const { id } = course()
    page!.press('Edit title and details')
    await see('More details')
    page!.type('For example: Using data at work', 'Biology 2')
    await see('not in the course yet')
    let answer = () => {}
    const wait = new Promise<void>((go) => { answer = go })
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      if (init.method === 'PATCH' && String(input).includes('/courses?')) await wait
      return real(input, init)
    })
    page!.press('Save changes')
    await see('Saving...')
    page!.type('For example: Using data at work', 'Biology two')
    await vi.waitFor(() => expect(page!.all().some((n) => n.props.value === 'Biology two')).toBe(true))
    answer()
    await see('not in the course yet')
    expect(db.courses.find((one) => one.id === id)!.title).toBe('Biology 2')
    page!.press('Save changes')
    await vi.waitFor(() => expect(db.courses.find((one) => one.id === id)!.title).toBe('Biology two'))
    await see('Edit title and details')
  })

  it('an empty lesson is named, and can be written from there; one with a quiz is not empty', async () => {
    const [first, second] = lessonsOf(course())
    Object.assign(first, { content_type: 'text', content: '<p>&nbsp;</p>' })
    Object.assign(second, { content_type: 'pdf', pdf_url: null })
    db.quizzes = db.quizzes.filter((quiz) => quiz.lesson_id !== first.id)
    await edit()
    await see(`“${first.title}” is empty.`)
    expect(page!.text()).not.toContain('No file yet')
    expect(() => page!.button('Publish course')).toThrow()
    page!.press('Write it')
    await see(`You’re editing “${first.title}”.`)
  })

  it('a lesson emptied in another tab is found when it is published', async () => {
    await edit()
    await see('Your course is ready for learners.')
    const first = lessonsOf(course())[0]
    db.quizzes = db.quizzes.filter((quiz) => quiz.lesson_id !== first.id)
    page!.press('Publish course')
    await see('goes to your organisation')
    confirm('Publish')
    await see(`“${first.title}” is empty.`)
    expect(here.said.join()).toContain('Not published yet.')
    expect(course().status).toBe('draft')
  })

  it('counts its modules and lessons beside the details', async () => {
    await edit()
    await see('2 modules · 8 lessons')
  })

  it('a lesson in no module is not moved into one by saving it', async () => {
    const lesson = lessonsOf(course())[0]
    lesson.module_id = null
    await openLesson()
    page!.press('Save lesson')
    await see('Saved.')
    expect(lesson.module_id).toBeNull()
  })

  it('moves a lesson with its buttons, inside its module, and says where it is', async () => {
    const [first, second] = lessonsOf(course())
    await edit()
    page!.press('Change order')
    const move = (title: string, way: 'up' | 'down') => page!.all().find((n) => n.props['aria-label'] === `Move “${title}” ${way}`)!
    await vi.waitFor(() => expect(move(first.title, 'up')).toBeDefined())
    expect(move(first.title, 'up').props['aria-disabled']).toBe(true)
    move(first.title, 'down').props.onClick!()
    await see(`“${first.title}” is now lesson 2 of 8.`)
    expect(inOrder().slice(0, 2)).toEqual([second.title, first.title])
    // Never disabled: a disabled button drops the keyboard's place.
    expect(move(first.title, 'down').props.disabled).toBeUndefined()
  })

  it('a move that could not be saved goes back', async () => {
    const [first] = lessonsOf(course())
    await edit()
    page!.press('Change order')
    await see('Done')
    const before = inOrder()
    instead = (path, method) => (method === 'PATCH' && path.includes('/lessons?') ? offline() : undefined)
    page!.all().find((n) => n.props['aria-label'] === `Move “${first.title}” down`)!.props.onClick!()
    await vi.waitFor(() => expect(here.said.join()).toContain('The new order was not saved.'))
    instead = () => undefined
    expect(inOrder()).toEqual(before)
    await vi.waitFor(() => expect(page!.all().filter((n) => n.type === 'li').map((n) => page!.textOf(n))[0]).toContain(first.title))
  })

  it('a course that could not be read is not an empty one', async () => {
    as('writer')
    here.params = { slug: course().slug }
    instead = down('lessons')
    await open(import('@/app/instructor/courses/[slug]/page'))
    await see('We could not open this course.')
    expect(here.went).toEqual([])
  })
})

describe('the quiz editor', () => {
  const lesson = () => lessonsOf(courseCalled('Biology, second term', 'draft'))[0]
  const quizzes = () => db.quizzes.filter((quiz) => quiz.lesson_id === lesson().id)
  const VERSION = '2027-01-01T08:00:00+00:00'
  const whole = (question: string) => ({ id: question, question, options: ['One', 'Two', 'Three', 'Four'], correct_answer: 1, explanation: '' })
  /** Read already, so the page does not have to wait for it: this renderer cannot hide a page that waits. */
  const known = <T,>(value: T) => Object.assign(Promise.resolve(value), { status: 'fulfilled', value })
  const openQuiz = async () => {
    as('writer')
    const { id } = lesson()
    await open(import('@/app/instructor/lessons/[lessonId]/quiz/page'), { params: known({ lessonId: id }) })
    await see('Question 1')
  }
  const question = (n = 0) => page!.all().filter((n) => n.props.placeholder === 'Write the question')[n]
  const write = (words: string, n = 0) => question(n).props.onChange!({ target: { value: words } })

  it('a quiz that could not be read is not "no quiz"', async () => {
    instead = down('quizzes')
    as('writer')
    const { id } = lesson()
    await open(import('@/app/instructor/lessons/[lessonId]/quiz/page'), { params: known({ lessonId: id }) })
    await see('We could not open this quiz.')
    instead = () => undefined
    page!.press('Try again')
    await see('Question 5')
  })

  it('a slow first answer does not take the place of what is being written', async () => {
    instead = down('quizzes')
    as('writer')
    await open(import('@/app/instructor/lessons/[lessonId]/quiz/page'), { params: known({ lessonId: lesson().id }) })
    await see('We could not open this quiz.')
    instead = () => undefined
    let answer = () => {}
    const wait = new Promise<void>((go) => { answer = go })
    const real = globalThis.fetch
    let reads = 0
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      if (String(input).includes('/rest/v1/quizzes?') && ++reads === 1) await wait
      return real(input, init)
    })
    const again = page!.button('Try again').props.onClick!
    again()
    await vi.waitFor(() => expect(reads).toBe(1))
    again()
    await see('Question 1')
    write('Mine')
    await vi.waitFor(() => expect(question().props.value).toBe('Mine'))
    answer()
    await new Promise((done) => setTimeout(done, 100))
    expect(question().props.value).toBe('Mine')
  })

  it('of two quizzes it opens the one learners get', async () => {
    quizzes()[0].questions = []
    db.quizzes.push({ id: 'second', lesson_id: lesson().id, title: 'Check', questions: [whole('The one they get')], created_at: '2027-01-01T08:00:00Z', updated_at: VERSION })
    await openQuiz()
    expect(question().props.value).toBe('The one they get')
  })

  it('says what is missing, where, and saves nothing until it is there', async () => {
    db.quizzes = db.quizzes.filter((quiz) => quiz.lesson_id !== lesson().id)
    await openQuiz()
    page!.press('Save quiz')
    await see('Not saved. Question 1: write the question.')
    write('What is a cell?')
    await vi.waitFor(() => expect(question().props.value).toBe('What is a cell?'))
    for (const n of [1, 2, 3, 4]) {
      page!.press('Save quiz')
      await see(`Question 1: write answer ${n}.`)
      page!.type(`Answer ${n}`, `Choice ${n}`)
      await vi.waitFor(() => expect(page!.text()).not.toContain('Not saved. Question'))
    }
    // Nothing is taken for the right answer by itself.
    page!.press('Save quiz')
    await see('Question 1: choose the right answer.')
    expect(quizzes()).toHaveLength(0)
    page!.all().filter((n) => n.props.type === 'radio')[2].props.onChange!({})
    await vi.waitFor(() => expect(page!.text()).toContain('Right answer'))
    page!.press('Save quiz')
    await see('Saved. Learners pass with 1 of 1 right.')
    expect(quizzes()).toMatchObject([{ pass_percentage: 70, time_limit_minutes: null, questions: [{ question: 'What is a cell?', correct_answer: 2 }] }])
  })

  it('a late save keeps both versions', async () => {
    Object.assign(quizzes()[0], { title: 'Check', questions: [whole('First')], updated_at: VERSION })
    await openQuiz()
    write('Mine')
    await see('not in the course yet')
    Object.assign(quizzes()[0], { questions: [whole('Theirs')], updated_at: '2027-01-01T09:00:00+00:00' })
    page!.press('Save quiz')
    await see('This quiz was changed somewhere else')
    expect(quizzes()[0].questions[0].question).toBe('Theirs')
    page!.press('Save mine instead')
    await see('Another version of this quiz')
    expect(quizzes()[0].questions[0].question).toBe('Mine')
    page!.press('Bring it back')
    await vi.waitFor(() => expect(question().props.value).toBe('Theirs'))
  })

  it('when the line drops the questions stay, and a second try makes no second quiz', async () => {
    db.quizzes = db.quizzes.filter((quiz) => quiz.lesson_id !== lesson().id)
    await openQuiz()
    write('What is a cell?')
    for (const n of [1, 2, 3, 4]) page!.type(`Answer ${n}`, `Choice ${n}`), await vi.waitFor(() => expect(page!.all().some((one) => one.props.value === `Choice ${n}`)).toBe(true))
    page!.all().filter((n) => n.props.type === 'radio')[0].props.onChange!({})
    await see('Right answer')
    let lost = false
    instead = (path, method) => {
      if (lost || method !== 'POST' || !path.includes('/rest/v1/quizzes')) return
      lost = true
      return offline()
    }
    const sending = vi.spyOn(globalThis, 'fetch')
    page!.press('Save quiz')
    await see('What you typed is still here')
    // It had arrived all the same.
    db.quizzes.push({ ...JSON.parse(String(sending.mock.calls.find(([path, init]) => String(path).includes('/rest/v1/quizzes') && init?.method === 'POST')![1]!.body)), created_at: VERSION })
    write('What is a living cell?')
    await vi.waitFor(() => expect(question().props.value).toBe('What is a living cell?'))
    page!.press('Save quiz')
    await see('Saved.')
    expect(quizzes()).toHaveLength(1)
    expect(quizzes()[0].questions[0].question).toBe('What is a living cell?')
  })

  it('the first quiz saved in two tabs is one quiz, and both are kept', async () => {
    db.quizzes = db.quizzes.filter((quiz) => quiz.lesson_id !== lesson().id)
    await openQuiz()
    write('Mine')
    for (const n of [1, 2, 3, 4]) page!.type(`Answer ${n}`, `Choice ${n}`), await vi.waitFor(() => expect(page!.all().some((one) => one.props.value === `Choice ${n}`)).toBe(true))
    page!.all().filter((n) => n.props.type === 'radio')[0].props.onChange!({})
    await see('Right answer')
    // The other tab's arrives between this one's look and its save.
    instead = (path, method) => {
      if (method === 'POST' && path.includes('/rest/v1/quizzes') && quizzes().length === 0) {
        db.quizzes.push({ id: lesson().id, lesson_id: lesson().id, title: 'Check', pass_percentage: 70, time_limit_minutes: null, questions: [whole('Theirs')], created_at: VERSION, updated_at: VERSION })
      }
      return undefined
    }
    page!.press('Save quiz')
    await see('This quiz was changed somewhere else')
    expect(quizzes()).toHaveLength(1)
    page!.press('Save mine instead')
    await see('Another version of this quiz')
    expect(quizzes()).toHaveLength(1)
    expect(quizzes()[0].questions[0].question).toBe('Mine')
  })

  it('is closed to another instructor', async () => {
    as('outsider')
    const { id } = lesson()
    await open(import('@/app/instructor/lessons/[lessonId]/quiz/page'), { params: known({ lessonId: id }) })
    await see('This quiz belongs to another instructor.')
  })
})

describe('a new course', () => {
  const start = async () => {
    as('writer')
    await open(import('@/app/instructor/courses/create/page'))
    await see('What will you')
  }
  const send = () => page!.all().find((n) => n.type === 'form')!.props.onSubmit as unknown as (event: object) => void
  const filled = async () => {
    await start()
    page!.type('For example: Using data at work', 'Plants at home')
    await vi.waitFor(() => expect(page!.all().some((n) => n.props.value === 'Plants at home')).toBe(true))
    page!.type('Two or three sentences. Learners read this before they start.', 'Grow three plants and say what each one needs.')
    page!.all().find((n) => n.type === 'select')!.props.onChange!({ target: { value: 'Science & Research' } })
    await vi.waitFor(() => expect(page!.all().some((n) => n.type === 'select' && n.props.value === 'Science & Research')).toBe(true))
  }
  const made = () => db.courses.filter((one) => one.title === 'Plants at home')

  it('says what is missing beside it', async () => {
    await start()
    send()({ preventDefault() {} })
    await see('Give the course a title.')
    expect(page!.text()).toContain('Choose a category.')
  })
  it('is a draft of the organisation', async () => {
    await filled()
    send()({ preventDefault() {} })
    await vi.waitFor(() => expect(here.went).toEqual(['/instructor/courses/plants-at-home']))
    expect(made()).toMatchObject([{ status: 'draft', is_free: true, price: 0, instructor_id: people.writer.id, institution_id: courseCalled('Our own biology').institution_id }])
  })
  it('is not made when the organisation could not be asked: it would be public', async () => {
    await filled()
    instead = (path) => (path.startsWith('/api/institutions/my-membership') ? Response.json({ error: 'down' }, { status: 500 }) : undefined)
    send()({ preventDefault() {} })
    await see('We could not check your organisation.')
    expect(made()).toEqual([])
  })
  it('a description changed before the second try is in the course that was made', async () => {
    await filled()
    const real = globalThis.fetch
    let lost = false
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      const answer = await real(input, init)
      if (lost || init.method !== 'POST' || !String(input).includes('/rest/v1/courses')) return answer
      lost = true
      throw offline()
    })
    send()({ preventDefault() {} })
    await see('What you typed is still here')
    page!.type('Two or three sentences. Learners read this before they start.', 'Grow four plants and say what each one needs.')
    await see('45 of 500')
    send()({ preventDefault() {} })
    await vi.waitFor(() => expect(here.went).toEqual(['/instructor/courses/plants-at-home']))
    expect(made()).toMatchObject([{ description: 'Grow four plants and say what each one needs.' }])
  })
  it('a second try after a lost answer opens the one that was made', async () => {
    await filled()
    let lost = false
    const sending = vi.spyOn(globalThis, 'fetch')
    instead = (path, method) => {
      if (lost || method !== 'POST' || !path.includes('/rest/v1/courses')) return
      lost = true
      db.courses.push(JSON.parse(String(sending.mock.calls.at(-1)![1]!.body)))
      return offline()
    }
    send()({ preventDefault() {} })
    await see('What you typed is still here')
    send()({ preventDefault() {} })
    await vi.waitFor(() => expect(here.went).toEqual(['/instructor/courses/plants-at-home']))
    expect(made()).toHaveLength(1)
  })
})

describe('a module with an id of the page', () => {
  const add = (who: string, course: Row, id: string, title = 'Week 1') => {
    as(who)
    return ask(`/api/courses/${course.id}/modules`, { method: 'POST', body: JSON.stringify({ id, title }) })
  }
  const ID = '6f0d3c1e-8a52-4b7e-9c11-2f5f0a7d9e10'
  it('is made once, and sent again answers with the one that is there', async () => {
    const course = courseCalled('Our own biology')
    expect((await add('writer', course, ID)).status).toBe(201)
    const again = await add('writer', course, ID, 'Week one')
    expect(again).toMatchObject({ status: 200, body: { id: ID, title: 'Week 1' } })
    expect(db.modules.filter((one) => one.id === ID)).toHaveLength(1)
  })
  it('never answers with a module of another course, and only to the owner', async () => {
    const theirs = db.modules.find((one) => one.course_id !== courseCalled('Our own biology').id)!
    expect((await add('writer', courseCalled('Our own biology'), theirs.id)).status).toBe(500)
    expect((await add('principal', courseCalled('Our own biology'), ID)).status).toBe(403)
    expect((await add('writer', courseCalled('Our own biology'), 'not-an-id')).status).toBe(400)
  })
})

describe('changing a module over the version the page knew', () => {
  const VERSION = '2027-01-01T08:00:00.123456+00:00'
  const theModule = () => db.modules.find((one) => one.course_id === courseCalled('Our own biology').id)!
  const save = (body: object) => ask(`/api/modules/${theModule().id}`, { method: 'PATCH', body: JSON.stringify(body) })
  beforeEach(() => {
    as('writer')
    theModule().updated_at = VERSION
  })
  it('is done when it is still that one', async () => {
    expect((await save({ title: 'Week 1', version: VERSION })).status).toBe(200)
    expect(theModule().title).toBe('Week 1')
    expect(theModule().updated_at).not.toBe(VERSION)
  })
  it('is refused when it is not, and nothing is changed', async () => {
    const before = theModule().title
    theModule().updated_at = '2027-01-01T09:00:00+00:00'
    expect((await save({ title: 'Week 1', version: VERSION })).status).toBe(409)
    expect(theModule().title).toBe(before)
    expect(db.audit_logs).toEqual([])
  })
  it('asks nothing of a call without a version, and is for the owner only', async () => {
    theModule().updated_at = '2027-01-01T09:00:00+00:00'
    expect((await save({ title: 'Week 1' })).status).toBe(200)
    expect((await save({ title: 'Week 1', version: 'yesterday' })).status).toBe(400)
    as('principal')
    expect((await save({ title: 'Week 2', version: theModule().updated_at })).status).toBe(403)
  })
  it('two at the same moment: one is saved and one is told', async () => {
    const answers = await Promise.all([save({ title: 'One', version: VERSION }), save({ title: 'Two', version: VERSION })])
    expect(answers.map((one) => one.status).sort()).toEqual([200, 409])
  })
})

describe('the order of modules', () => {
  const body = () => {
    const course = courseCalled('Our own biology')
    return { course, modules: db.modules.filter((one) => one.course_id === course.id) }
  }
  const reorder = () => ask('/api/modules/reorder', { method: 'POST', body: JSON.stringify({ course_id: body().course.id, module_ids: body().modules.map((one) => one.id).reverse() }) })
  const steps = () => asked.filter((path) => path.includes('/rest/v1/modules?id=eq.'))

  it('is asked of the database in one call', async () => {
    as('writer')
    instead = (path) => (path.endsWith('/rpc/reorder_modules') ? Response.json(2) : undefined)
    expect((await reorder()).status).toBe(200)
    expect(steps()).toEqual([])
  })
  it('goes step by step where the function is not there yet', async () => {
    as('writer')
    instead = (path) => (path.endsWith('/rpc/reorder_modules') ? Response.json({ code: 'PGRST202', message: 'no such function' }, { status: 404 }) : undefined)
    const [first, second] = body().modules
    expect((await reorder()).status).toBe(200)
    expect([first.order_index, second.order_index]).toEqual([2, 1])
  })
  it('stops when the database refuses, and for anybody but the owner', async () => {
    as('writer')
    instead = (path) => (path.endsWith('/rpc/reorder_modules') ? Response.json({ code: '55P03', message: 'lock timeout' }, { status: 500 }) : undefined)
    expect((await reorder()).status).toBe(500)
    expect(steps()).toEqual([])
    as('principal')
    expect((await reorder()).status).toBe(403)
  })
})

describe('a programme', () => {
  const PROGRAM = '00000013-0000-4000-8000-000000000002'
  const DRAFT = '00000014-0000-4000-8000-000000000003'
  const ACTIVE = '00000014-0000-4000-8000-000000000002'

  it('comes with the titles of its courses, and a draft only for those who choose them', async () => {
    as('manager')
    const titles = async () => (await ask(`/api/programs/${PROGRAM}`)).body.program_courses.map((one: any) => one.course?.title ?? null)
    expect(await titles()).toEqual(['Our own biology', 'Biology, second term', 'Basic science'])
    as('facilitator')
    expect(await titles()).toEqual(['Our own biology', null, 'Basic science'])
    instead = down('program_courses')
    expect((await ask(`/api/programs/${PROGRAM}`)).status).toBe(500)
  })

  describe('of a cohort', () => {
    beforeEach(() => {
      db.programs.push(
        { id: '00000013-0000-4000-8000-000000000008', name: 'Arts', institution_id: db.programs[1].institution_id, status: 'active' },
        { id: '00000013-0000-4000-8000-000000000009', name: 'Riverside only', institution_id: '00000005-0000-4000-8000-000000000003', status: 'active' }
      )
    })
    const move = (cohort: string, program: string) =>
      ask(`/api/cohorts/${cohort}`, { method: 'PATCH', body: JSON.stringify({ program_id: program }) })

    it('can be put right while it is an empty draft', async () => {
      as('manager')
      expect((await move(DRAFT, '00000013-0000-4000-8000-000000000008')).status).toBe(200)
      expect(db.cohorts.find((one) => one.id === DRAFT)!.program_id).toBe('00000013-0000-4000-8000-000000000008')
    })
    it('not to another school, not with somebody in it, and not by a facilitator', async () => {
      as('manager')
      expect((await move(DRAFT, '00000013-0000-4000-8000-000000000009')).body.error).toContain('same school')
      expect((await move(ACTIVE, '00000013-0000-4000-8000-000000000008')).status).toBe(409)
      db.cohort_members.push({ id: 'gone', cohort_id: DRAFT, user_id: people.leaver.id, status: 'removed' })
      expect((await move(DRAFT, '00000013-0000-4000-8000-000000000008')).status).toBe(409)
      as('facilitator')
      expect((await move(DRAFT, '00000013-0000-4000-8000-000000000008')).status).toBe(403)
      expect(db.cohorts.find((one) => one.id === DRAFT)!.program_id).toBe(PROGRAM)
    })
    it.each([
      [DRAFT, true],
      [ACTIVE, false],
    ])('the edit page of %s offers a choice: %s', async (cohort, choice) => {
      as('manager')
      here.params = { id: cohort }
      await open(import('@/app/institution/cohorts/[id]/edit/page'))
      await see('The program can be changed while the cohort is a draft')
      const select = () => page!.all().find((n) => n.type === 'select' && n.props.id === 'cohort-program')
      if (choice) {
        await vi.waitFor(() => expect(select()).toBeDefined())
        expect(page!.textOf(select()!)).toBe('ScienceArts')
      } else expect(select()).toBeUndefined()
    })
  })
})
