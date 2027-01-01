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
  vi.stubGlobal('window', Object.assign(new EventTarget(), { open: (to: string) => here.went.push(to) }))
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
    await showing('newsolo', 'AI for Beginners: Understanding Artificial Intelligence')
    await see('This course has 13 lessons.')
    page!.button('Enroll')
    expect(page!.text()).not.toContain('Finding names and places')
    page!.press('Enroll')
    await see('Start learning')
    expect(db.course_enrollments.filter((one) => one.user_id === people.newsolo.id)).toHaveLength(1)
  })
  it('part way, and a locked lesson names the one before it', async () => {
    await showing('at3', 'AI for Beginners: Understanding Artificial Intelligence')
    await see('You’ve finished 3 of 13 lessons.')
    const row = page!.all().find((n) => n.type === 'button' && page!.textOf(n).includes('Foundations: quiz'))!
    row.props.onClick!()
    await see('Finish “Natural Language Processing (NLP) - How AI Understands Human Language” to open this lesson.')
    expect(here.went).toEqual([])
  })
  it('all done: the certificate is asked for here', async () => {
    await showing('at13', 'AI for Beginners: Understanding Artificial Intelligence')
    await see('You’ve finished all 13 lessons.')
    page!.button('Get certificate')
  })
  it('a quiz added since comes before the certificate, and the one they have is still there', async () => {
    const course = courseCalled('AI for Beginners: Understanding Artificial Intelligence')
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

describe('the course editor', () => {
  const course = () => courseCalled('Biology, second term', 'draft')
  const edit = async () => {
    as('writer')
    here.params = { slug: course().slug }
    await open(import('@/app/instructor/courses/[slug]/page'))
    await see('Course Modules')
  }
  const publishButtons = () => page!.all().filter((n) => n.type === 'button' && page!.textOf(n).trim() === 'Publish')

  it('has one Publish button, which waits for a lesson', async () => {
    db.lessons = db.lessons.filter((lesson) => lesson.course_id !== course().id)
    await edit()
    await see('Add a lesson before publishing.')
    expect(publishButtons()).toHaveLength(1)
    expect(publishButtons()[0].props.disabled).toBe(true)
  })

  it('names a quiz without questions and links to it', async () => {
    db.lessons.push({ id: 'quiz-lesson', course_id: course().id, title: 'Week 1: quiz', slug: 'week-1-quiz', content_type: 'quiz', lesson_order: 99, module_id: null })
    await edit()
    await see('Before publishing, add questions to:')
    expect(links()).toContain('/instructor/lessons/quiz-lesson/quiz')
    expect(publishButtons()[0].props.disabled).toBe(true)
  })

  it('looks again when Publish is pressed: questions may have gone in another tab', async () => {
    await edit()
    await vi.waitFor(() => expect(asked.some((path) => path.includes('/quizzes?'))).toBe(true))
    db.quizzes.find((quiz) => quiz.lesson_id === lessonsOf(course())[0].id)!.questions = []
    page!.press('Publish')
    await see('goes to your school')
    publishButtons()[0].props.onClick!()
    await see('Before publishing, add questions to:')
    expect(course().status).toBe('draft')
  })

  const publish = async () => {
    await edit()
    const { slug } = course()
    page!.press('Publish')
    await see('goes to your school')
    publishButtons()[0].props.onClick!()
    await see("A school admin still needs to add it to your class's programme.")
    expect(db.courses.find((one) => one.slug === slug)!.status).toBe('published')
  }
  it('says what happens next, and that the school admin was told', async () => {
    await publish()
    await see('We told your school admin.')
    expect(db.notifications.filter((one) => one.user_id === people.principal.id)).toHaveLength(1)
    expect(publishButtons()).toHaveLength(0)
  })
  it.each([['notifications'], ['institution_members']])('says so when the school admin could not be told (%s)', async (table) => {
    instead = (path, method) => (table !== 'notifications' || method === 'POST' ? down(table)(path) : undefined)
    await publish()
    await see('Please tell them yourself.')
  })
  it("puts the database's refusal in plain words", async () => {
    await edit()
    instead = (path, method) => (method === 'PATCH' && path.includes('/courses?') ? Response.json({ code: 'P0001', message: 'course_has_empty_quiz' }, { status: 400 }) : undefined)
    page!.press('Publish')
    await see('goes to your school')
    publishButtons()[0].props.onClick!()
    await vi.waitFor(() => expect(here.said.join()).toContain('has no questions yet'))
  })

  const LOADED = '2027-01-01T08:00:00.123456+00:00'
  const openLesson = async () => {
    const lesson = lessonsOf(course())[0]
    Object.assign(lesson, { content_type: 'youtube', youtube_url: 'https://youtu.be/first', updated_at: LOADED })
    await edit()
    page!.all().filter((n) => n.type === 'button' && page!.textOf(n).trim() === 'Edit').at(3)!.props.onClick!()
    await see('Edit Lesson')
    page!.type('https://www.youtube.com/watch?v=...', 'https://youtu.be/mine')
    await vi.waitFor(() => expect(typed()).toBe('https://youtu.be/mine'))
    return lesson
  }
  const typed = () => page!.all().find((n) => n.props.placeholder === 'https://www.youtube.com/watch?v=...')?.props.value

  it('saves a lesson nobody else has touched, under a new version', async () => {
    const lesson = await openLesson()
    const order = lesson.lesson_order
    page!.press('Update Lesson')
    await vi.waitFor(() => expect(here.said).toContain('Lesson updated successfully!'))
    expect(lesson).toMatchObject({ youtube_url: 'https://youtu.be/mine', lesson_order: order })
    expect(lesson.updated_at).not.toBe(LOADED)
  })

  it('does not write over another tab; the text stays, and can be saved on purpose', async () => {
    const lesson = await openLesson()
    Object.assign(lesson, { youtube_url: 'https://youtu.be/theirs', updated_at: '2027-01-01T09:00:00+00:00' })
    page!.press('Update Lesson')
    await see('Not saved: this lesson has changed')
    expect(lesson.youtube_url).toBe('https://youtu.be/theirs')
    page!.press('Keep my text open')
    expect(typed()).toBe('https://youtu.be/mine')
    page!.press('Update Lesson')
    await see('Not saved: this lesson has changed')
    page!.press('Save mine over it')
    await vi.waitFor(() => expect(here.said).toContain('Lesson updated successfully!'))
    expect(lesson.youtube_url).toBe('https://youtu.be/mine')
  })

  it('its own save, when word of it was lost, is not a conflict', async () => {
    const lesson = await openLesson()
    let lost = false
    instead = (path, method) => {
      if (lost || method !== 'PATCH' || !path.includes('/lessons?')) return
      lost = true
      // Saved, and the connection drops before the browser hears.
      Object.assign(lesson, { youtube_url: 'https://youtu.be/mine', content: '', pdf_url: null, powerpoint_url: null, duration_minutes: null, updated_at: '2027-01-01T09:00:00+00:00' })
      return offline()
    }
    page!.press('Update Lesson')
    await vi.waitFor(() => expect(here.said.join()).toContain('Your text is still here.'))
    expect(typed()).toBe('https://youtu.be/mine')
    page!.press('Update Lesson')
    await vi.waitFor(() => expect(here.said).toContain('Lesson updated successfully!'))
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
