import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { buildWorld } from '../scripts/preview/fixtures.mjs'
import { answer } from '../scripts/preview/postgrest.mjs'
import type { InstructorHome, LearnerDetail, LessonDetail } from '@/lib/instructor-home/types'

/**
 * The home routes against a made-up database that speaks Supabase's own query
 * language and, like the real one, never answers more than 1,000 rows at once.
 * Nothing leaves this process: fetch is replaced.
 */

type Row = Record<string, string | null>
const { db, people } = buildWorld() as unknown as {
  db: Record<string, Row[]>
  people: Record<string, { id: string }>
}
let calls: string[] = []
let broken: string | null = null

vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://made-up.test')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'made-up')

type Handler = (request: NextRequest) => Promise<Response>
let home: Handler
let detail: Handler

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const table = url.pathname.split('/').pop()!
    calls.push(table)
    if (table === broken) return Response.json({ message: 'timeout' }, { status: 500 })
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    const method = init?.method ?? 'GET'
    const reply = answer(db, { method, url, headers })
    return new Response(method === 'HEAD' ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'Content-Type': 'application/json', ...reply.headers },
    })
  })
  home = (await import('@/app/api/instructor/home/route')).GET
  detail = (await import('@/app/api/instructor/home/detail/route')).GET
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const token = (id: string) => `x.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.x`
const ask = async (handler: Handler, who: string | null, query = '') => {
  calls = []
  const headers: HeadersInit = who ? { authorization: `Bearer ${token(who)}` } : {}
  const response = await handler(new NextRequest(`http://localhost/api/instructor/home${query}`, { headers }))
  return { status: response.status, body: await response.json(), headers: response.headers }
}
const courseOf = (who: string) => db.courses.find((course) => course.instructor_id === people[who].id)!.id!

describe('GET /api/instructor/home', () => {
  it('refuses somebody who is not signed in', async () => {
    expect((await ask(home, null)).status).toBe(401)
  })

  it('refuses another instructor’s course, and sends none of its learners', async () => {
    const { status, body } = await ask(home, people.nlp13.id, `?courseId=${courseOf('class45')}`)
    expect(status).toBe(403)
    expect(body).toEqual({ error: 'Not your course' })
  })

  it('lets a super admin look at any course', async () => {
    const admin = { id: '00000009-0000-4000-8000-0000000000aa', is_super_admin: true as unknown as string, role: 'learner' }
    db.users.push(admin)
    const { status, body } = await ask(home, admin.id, `?courseId=${courseOf('class45')}`)
    expect(status).toBe(200)
    expect((body as InstructorHome).selected?.learners).toHaveLength(45)
  })

  it('answers plainly for a course that is not there, and for nonsense', async () => {
    expect((await ask(home, people.one.id, '?courseId=00000001-0000-4000-8000-999999999999')).status).toBe(404)
    expect((await ask(home, people.one.id, '?courseId=1%20or%201=1')).status).toBe(400)
  })

  it('opens the course learners used last, with no email address in the answer', async () => {
    const { body, headers } = await ask(home, people.class45.id)
    const { selected, courses } = body as InstructorHome
    expect(courses).toHaveLength(4)
    expect(selected?.course.title).toBe('Fractions in everyday life')
    expect(selected?.words).toEqual({ one: 'pupil', many: 'pupils' })
    expect(selected?.lessons.map((lesson) => lesson.title).slice(0, 3)).toEqual([
      'Equal parts',
      'What a fraction means',
      'Who gets more bread?',
    ])
    expect(JSON.stringify(body)).not.toContain('@')
    expect(headers.get('cache-control')).toContain('no-store')
  })

  it('reads every completion of 400 learners on 24 lessons, without a query per learner', async () => {
    const courseId = courseOf('big400')
    const { body } = await ask(home, people.big400.id)
    const learners = (body as InstructorHome).selected!.learners
    expect(learners).toHaveLength(400)

    const recorded = db.user_progress.filter((row) => row.course_id === courseId).length
    expect(recorded).toBeGreaterThan(3000)
    const done = learners.reduce((sum, learner) => sum + learner.states.split('d').length - 1, 0)
    expect(done).toBe(recorded)
    expect(calls.length).toBeLessThan(40)
  }, 20_000)

  it('fails out loud when part of the class cannot be read', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const table of ['user_progress', 'quiz_attempts', 'quizzes', 'lesson_questions', 'course_enrollments']) {
      broken = table
      expect((await ask(home, people.class45.id)).status, table).toBe(500)
    }
    broken = null
    quiet.mockRestore()
  })

  it('says there is no course when there is none', async () => {
    const { body } = await ask(home, people.none.id)
    expect(body).toMatchObject({ courses: [], questions: 0, selected: null })
    expect((body as InstructorHome).setup.every((step) => !step.done)).toBe(true)
  })

  it('counts unanswered questions', async () => {
    const { body } = await ask(home, people.questions.id)
    expect((body as InstructorHome).questions).toBe(3)
    expect((body as InstructorHome).selected?.questions).toBe(3)
  })

  it('does not show an email address used as a name', async () => {
    const learner = db.users.find((user) => user.id === db.course_enrollments.find((e) => e.course_id === courseOf('one'))!.user_id)!
    const name = learner.full_name
    learner.full_name = 'ada@example.com'
    const { body } = await ask(home, people.one.id)
    expect((body as InstructorHome).selected?.learners[0].name).toBe('Name not given')
    learner.full_name = name
  })
})

describe('GET /api/instructor/home/detail', () => {
  const learnerOf = (who: string, n = 0) => db.course_enrollments.filter((e) => e.course_id === courseOf(who))[n].user_id!
  const lessonOf = (who: string) => db.lessons.find((lesson) => lesson.course_id === courseOf(who))!.id!

  it('refuses another instructor’s course for a learner and for a lesson', async () => {
    const course = `?courseId=${courseOf('class45')}`
    expect((await ask(detail, people.nlp13.id, `${course}&learnerId=${learnerOf('class45')}`)).status).toBe(403)
    expect((await ask(detail, people.nlp13.id, `${course}&lessonId=${lessonOf('class45')}`)).status).toBe(403)
  })

  it('refuses a learner or a lesson that is not on the instructor’s own course', async () => {
    const own = `?courseId=${courseOf('one')}`
    expect((await ask(detail, people.one.id, `${own}&learnerId=${learnerOf('class45', 40)}`)).status).toBe(404)
    expect((await ask(detail, people.one.id, `${own}&lessonId=${lessonOf('class45')}`)).status).toBe(404)
  })

  it('wants one learner or one lesson, not both and not neither', async () => {
    const own = `?courseId=${courseOf('one')}`
    expect((await ask(detail, people.one.id, own)).status).toBe(400)
    expect((await ask(detail, people.one.id, `${own}&learnerId=a&lessonId=b`)).status).toBe(400)
  })

  it('gives a learner’s attempts, newest first, and a lesson’s results', async () => {
    const course = `?courseId=${courseOf('class45')}`
    const learner = (await ask(detail, people.class45.id, `${course}&learnerId=${learnerOf('class45')}`)).body as LearnerDetail
    expect(learner.completed).toHaveLength(8)
    const dates = learner.attempts.map((attempt) => attempt.at)
    expect(dates).toEqual([...dates].sort().reverse())

    const lesson = (await ask(detail, people.class45.id, `${course}&lessonId=${lessonOf('class45')}`)).body as LessonDetail
    expect(lesson.attempts).toBeGreaterThan(lesson.people)
    expect(JSON.stringify(lesson)).not.toContain('correct_answer')
  })
})
