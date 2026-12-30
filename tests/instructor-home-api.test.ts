import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { buildWorld } from '../scripts/preview/fixtures.mjs'
import { answer } from '../scripts/preview/postgrest.mjs'
import { ACCOUNT_CLOSED, ALREADY_ANSWERED, COURSE_REFUSED } from '@/lib/api-refusals'
import type { CourseList, Inbox, InstructorHome, LearnerDetail, LessonDetail } from '@/lib/instructor-home/types'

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
let reads: string[] = []
let writes: string[] = []

vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://made-up.test')
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'made-up')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'made-up')

type Handler = (request: NextRequest) => Promise<Response>
let home: Handler
let detail: Handler
let list: Handler
let questions: Handler
let answerQuestion: Handler

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const table = url.pathname.split('/').pop()!
    calls.push(table)
    if (table === broken) return Response.json({ message: 'timeout' }, { status: 500 })
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    const method = init?.method ?? 'GET'
    if (method !== 'GET' && method !== 'HEAD') writes.push(`${method} ${table}`)
    else reads.push(`${table} ${url.searchParams.get('select') ?? ''}`)
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    const reply = answer(db, { method, url, headers, body })
    return new Response(method === 'HEAD' || reply.status === 204 ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'Content-Type': 'application/json', ...reply.headers },
    })
  })
  home = (await import('@/app/api/instructor/home/route')).GET
  detail = (await import('@/app/api/instructor/home/detail/route')).GET
  list = (await import('@/app/api/instructor/courses/route')).GET
  questions = (await import('@/app/api/instructor/questions/route')).GET
  answerQuestion = (await import('@/app/api/instructor/answer-question/route')).POST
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
/** Run with one thing changed in the made-up database, then put it back. */
const withRow = async (row: Row, change: Partial<Row>, run: () => Promise<void>) => {
  const before = { ...row }
  Object.assign(row, change)
  try {
    await run()
  } finally {
    Object.assign(row, before)
  }
}
const quietly = async (run: () => Promise<void>) => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await run()
  } finally {
    broken = null
    quiet.mockRestore()
  }
}
const personOf = (who: string) => db.users.find((user) => user.id === people[who].id)!
const courseOf = (who: string) => db.courses.find((course) => course.instructor_id === people[who].id)!.id!

describe('who gets in', () => {
  it('nobody who is not signed in', async () => {
    for (const handler of [home, detail, list, questions]) expect((await ask(handler, null)).status).toBe(401)
  })

  it('no account that is not active, however good its session', async () => {
    const course = `?courseId=${courseOf('class45')}`
    const learner = `${course}&learnerId=${db.course_enrollments.find((e) => e.course_id === courseOf('class45'))!.user_id}`
    for (const status of ['suspended', 'deactivated', 'soft_deleted']) {
      await withRow(personOf('class45'), { status }, async () => {
        for (const [handler, query] of [[home, ''], [home, course], [list, ''], [questions, ''], [detail, learner]] as const) {
          const got = await ask(handler, people.class45.id, query)
          expect([status, got.status]).toEqual([status, 403])
          expect(got.body).toEqual({ error: 'This account is not active', code: ACCOUNT_CLOSED })
        }
        // Refused before anything about a learner is read.
        expect(calls).not.toContain('course_enrollments')
        expect(calls).not.toContain('lesson_questions')
      })
    }
  })

  it('no super admin whose account is closed', async () => {
    const admin = { id: '00000009-0000-4000-8000-0000000000ab', is_super_admin: true as unknown as string, status: 'soft_deleted' }
    db.users.push(admin)
    expect((await ask(home, admin.id, `?courseId=${courseOf('class45')}`)).status).toBe(403)
  })

  it('a lookup that fails is a fault, not a refusal', () =>
    quietly(async () => {
      broken = 'users'
      expect((await ask(home, people.class45.id)).status).toBe(500)
    }))
})

describe('GET /api/instructor/home', () => {
  it('refuses another instructor’s course, and sends none of its learners', async () => {
    const { status, body } = await ask(home, people.nlp13.id, `?courseId=${courseOf('class45')}`)
    expect(status).toBe(403)
    expect(body).toEqual({ error: 'Not your course', code: COURSE_REFUSED })
  })

  it('lets a super admin look at any course', async () => {
    const admin = { id: '00000009-0000-4000-8000-0000000000aa', is_super_admin: true as unknown as string, status: 'active' }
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
    expect(calls.length).toBeLessThan(45)
  }, 20_000)

  it('fails out loud when part of the course cannot be read', () =>
    quietly(async () => {
      for (const table of ['user_progress', 'quiz_attempts', 'quizzes', 'lesson_questions', 'course_enrollments']) {
        broken = table
        expect((await ask(home, people.class45.id)).status, table).toBe(500)
      }
    }))

  it('reads all of a course with more than 1,000 lessons', async () => {
    const course = { id: '00000001-0000-4000-8000-00000000aaaa', title: 'Long', slug: 'long', status: 'published', instructor_id: people.none.id, institution_id: null, created_at: '2026-01-01T00:00:00Z' }
    const learner = db.users.find((user) => user.role === 'learner')!.id
    const uuid = (kind: string, n: number) => `0000000${kind}-0000-4000-8000-0000bbbb${String(n).padStart(4, '0')}`
    const lessons = Array.from({ length: 1001 }, (_, i) => ({ id: uuid('3', i), course_id: course.id, title: `L${i}`, lesson_order: i as unknown as string, module_id: null }))
    const done = lessons.slice(0, 1000).map((lesson, i) => ({ id: uuid('8', i), user_id: learner, lesson_id: lesson.id, course_id: course.id, completed_at: '2026-01-02T00:00:00Z' }))
    const enrolment = { id: uuid('7', 0), course_id: course.id, user_id: learner, enrolled_at: '2026-01-01T00:00:00Z' }
    db.courses.push(course)
    db.lessons.push(...lessons)
    db.user_progress.push(...done)
    db.course_enrollments.push(enrolment)
    try {
      const { selected } = (await ask(home, people.none.id)).body as InstructorHome
      expect(selected?.lessons).toHaveLength(1001)
      // 1,000 of 1,001: not finished.
      expect(selected?.learners[0].next).toBe(1000)
      expect(selected?.changes.some((change) => change.kind === 'finished')).toBe(false)
    } finally {
      db.courses.pop()
      db.lessons.splice(-1001)
      db.user_progress.splice(-1000)
      db.course_enrollments.pop()
    }
  }, 20_000)

  it('counts only a lesson and a course that belong together', async () => {
    const [mine, theirs] = [courseOf('one'), courseOf('finished')]
    const learner = db.course_enrollments.find((e) => e.course_id === mine)!.user_id
    const lesson = db.lessons.find((l) => l.course_id === mine)!.id
    const stray = { id: '00000008-0000-4000-8000-0000000000ff', user_id: learner, lesson_id: lesson, course_id: theirs }
    db.user_progress.push({ ...stray, completed_at: '2026-10-01T09:00:00Z' })
    db.quiz_attempts.push({ ...stray, passed: true as unknown as string, created_at: '2026-10-01T09:00:00Z' })
    const { body } = await ask(home, people.one.id)
    expect((body as InstructorHome).selected?.learners[0]).toMatchObject({ states: 'o', last: null })
    const record = (await ask(detail, people.one.id, `?courseId=${mine}&learnerId=${learner}`)).body as LearnerDetail
    expect(record).toMatchObject({ completed: [], attempts: [] })
    db.user_progress.pop()
    db.quiz_attempts.pop()
  })

  it('leaves out deleted accounts and the instructor’s own try, everywhere', async () => {
    // The fixtures enrol both on this course, with completions, attempts and an
    // unanswered question newer than anybody else's.
    const { body } = await ask(home, people.class45.id)
    const { selected, questions: waiting, courses } = body as InstructorHome
    expect(selected?.learners).toHaveLength(45)
    expect(selected?.course.learners).toBe(45)
    expect(courses.find((course) => course.id === selected?.course.id)?.learners).toBe(45)
    expect(JSON.stringify(body)).not.toMatch(/Deleted Pupil|Mariam Bello/)
    expect([waiting, selected?.questions]).toEqual([0, 0])
    expect(selected?.changes.some((change) => change.kind === 'asked')).toBe(false)

    const inbox = (await ask(questions, people.class45.id)).body as Inbox
    expect(inbox).toMatchObject({ questions: [], waiting: 0, answered: 0 })

    const gone = db.users.find((user) => user.full_name === 'Deleted Pupil')!.id
    for (const id of [gone, people.class45.id]) {
      const query = `?courseId=${courseOf('class45')}&learnerId=${id}`
      expect((await ask(detail, people.class45.id, query)).status).toBe(404)
    }
  })

  it('gives a learner with older gaps one place', async () => {
    const { selected } = (await ask(home, people.gaps.id)).body as InstructorHome
    expect(selected?.learners.map(({ states, next, quizOnly }) => ({ states, next, quizOnly }))).toEqual([
      { states: 'ooodd', next: 0, quizOnly: true },
      { states: 'ddddd', next: -1, quizOnly: false },
      { states: 'ollll', next: 0, quizOnly: true },
    ])
  })

  it('dates a finish by the quiz passed last, not the lesson completed last', async () => {
    const { selected } = (await ask(home, people.gaps.id)).body as InstructorHome
    const course = courseOf('gaps')
    const passes = db.quiz_attempts.filter((attempt) => attempt.course_id === course).map((attempt) => attempt.created_at!)
    const finish = selected?.changes.filter((change) => change.kind === 'finished')
    expect(finish).toHaveLength(1)
    expect(finish?.[0].at).toBe(passes.sort()[passes.length - 1])
  })

  it('says what state a course is really in', async () => {
    for (const status of ['unpublished', 'archived'] as const) {
      const { body } = await ask(home, people[status].id)
      expect((body as InstructorHome).selected?.course.status).toBe(status)
    }
  })

  it('says there is no course when there is none', async () => {
    const { body } = await ask(home, people.none.id)
    expect(body).toMatchObject({ courses: [], questions: 0, selected: null })
    expect((body as InstructorHome).setup?.every((step) => !step.done)).toBe(true)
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

  it('counts a lesson’s results for the people in the register only', async () => {
    const [course, lesson] = [courseOf('class45'), lessonOf('class45')]
    const all = db.quiz_attempts.filter((attempt) => attempt.lesson_id === lesson)
    const outside = all.filter((attempt) =>
      [people.class45.id, db.users.find((user) => user.full_name === 'Deleted Pupil')!.id].includes(attempt.user_id!)
    )
    expect(outside).toHaveLength(2)
    const { attempts, people: tried } = (
      await ask(detail, people.class45.id, `?courseId=${course}&lessonId=${lesson}`)
    ).body as LessonDetail
    expect(attempts).toBe(all.length - 2)
    expect(tried).toBeLessThanOrEqual(45)
  })

  it('leaves out answers from before the quiz was changed, and says so', async () => {
    const [course, lesson] = [courseOf('class45'), lessonOf('class45')]
    const quiz = db.quizzes.find((row) => row.lesson_id === lesson)!
    await withRow(quiz, { updated_at: new Date().toISOString() }, async () => {
      const got = (await ask(detail, people.class45.id, `?courseId=${course}&lessonId=${lesson}`)).body as LessonDetail
      expect(got.attempts).toBeGreaterThan(0)
      expect(got.counted).toBe(0)
      expect(got.questions.every((question) => question.answers === 0)).toBe(true)
    })
  })

  it('says when a learner’s programme holds the course back', async () => {
    const course = db.courses.find((row) => row.title === 'Writing with care')!.id
    const [sponsored, buyer] = db.course_enrollments.filter((e) => e.course_id === course).map((e) => e.user_id)
    const record = async (learner: string | null) =>
      (await ask(detail, people.programme.id, `?courseId=${course}&learnerId=${learner}`)).body as LearnerDetail
    expect((await record(sponsored)).behind).toBe('Reading with care')
    expect((await record(buyer)).behind).toBeNull()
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

describe('GET /api/instructor/courses', () => {
  it('needs no register: the list loads while progress and attempts cannot be read', () =>
    quietly(async () => {
      for (const table of ['user_progress', 'quiz_attempts']) {
        broken = table
        const { status, body } = await ask(list, people.class45.id)
        expect(status).toBe(200)
        expect((body as CourseList).courses).toHaveLength(4)
      }
    }))

  it('says "not known" for a figure it could not read, and never 0', () =>
    quietly(async () => {
      broken = 'course_enrollments'
      const counted = (await ask(list, people.class45.id)).body as CourseList
      expect(counted.courses.map((course) => course.learners)).toEqual([null, null, null, null])
      expect(counted.setup).toBeNull()
      broken = 'lesson_questions'
      expect(((await ask(list, people.questions.id)).body as CourseList).questions).toBeNull()
    }))
})

describe('GET /api/instructor/questions', () => {
  const page = async (who: string, query = '') => (await ask(questions, people[who].id, query)).body as Inbox

  it('gives every unanswered question, first asked first, a page at a time', async () => {
    const seen: Inbox['questions'] = []
    let after: string | null = null
    let pages = 0
    do {
      const inbox: Inbox = await page('inbox', after ? `?after=${encodeURIComponent(after)}` : '')
      expect(inbox).toMatchObject({ waiting: 45, answered: 30 })
      seen.push(...inbox.questions)
      after = inbox.after
      pages++
    } while (after)
    expect(pages).toBe(3)
    expect(new Set(seen.map((question) => question.id)).size).toBe(45)
    expect(seen.every((question) => question.answer === null)).toBe(true)
    const asked = seen.map((question) => question.askedAt)
    expect(asked).toEqual([...asked].sort())
  })

  it('misses nobody when questions are answered between pages', async () => {
    const first = await page('inbox')
    const row = db.lesson_questions.find((question) => question.id === first.questions[0].id)!
    await withRow(row, { answer: 'Yes', answered_at: new Date().toISOString() }, async () => {
      const second = await page('inbox', `?after=${encodeURIComponent(first.after!)}`)
      const all = db.lesson_questions
        .filter((question) => question.course_id === courseOf('inbox') && (!question.answer || question === row))
        .sort((a, b) => (a.created_at! < b.created_at! ? -1 : 1))
      expect(second.questions[0].id).toBe(all[20].id)
    })
  })

  it('keeps to one course when asked, and refuses somebody else’s', async () => {
    const other = db.courses.filter((course) => course.instructor_id === people.inbox.id)[1].id
    expect(await page('inbox', `?courseId=${other}`)).toMatchObject({ questions: [], waiting: 0 })
    expect((await ask(questions, people.one.id, `?courseId=${courseOf('inbox')}`)).status).toBe(403)
  })

  it('lists the answered ones, last asked first, whether or not the answer has a date', async () => {
    const undated = db.lesson_questions.filter((row) => row.course_id === undefined || row.answer).slice(0, 30)
    const before = undated.map((row) => row.answered_at)
    undated.forEach((row) => (row.answered_at = null))
    try {
      const seen: Inbox['questions'] = []
      let after: string | null = null
      do {
        const next: Inbox = await page('inbox', `?show=answered${after ? `&after=${encodeURIComponent(after)}` : ''}`)
        seen.push(...next.questions)
        after = next.after
      } while (after)
      expect(new Set(seen.map((question) => question.id)).size).toBe(30)
      const asked = seen.map((question) => question.askedAt)
      expect(asked).toEqual([...asked].sort().reverse())
      expect(seen.every((question) => question.answeredAt === null)).toBe(true)
    } finally {
      undated.forEach((row, i) => (row.answered_at = before[i]))
    }
  })

  it('goes by the lesson a question was asked in, not by the course written on it', async () => {
    const [mine, theirs] = [courseOf('questions'), courseOf('one')]
    const [myLesson, theirLesson] = [mine, theirs].map((course) => db.lessons.find((l) => l.course_id === course)!.id)
    const stranger = db.users.filter((user) => user.role === 'learner' && user.status === 'active').at(-1)!
    const row = { user_id: stranger.id, answer: null, answered_at: null, created_at: '2026-01-01T00:00:00Z' }
    db.lesson_questions.push(
      // Asked in somebody else's lesson, filed under my course: not mine to see.
      { ...row, id: '00000011-0000-4000-8000-00000000aaaa', course_id: mine, lesson_id: theirLesson, question: 'Theirs' },
      // Asked in my lesson, by somebody not enrolled, filed elsewhere: mine.
      { ...row, id: '00000011-0000-4000-8000-00000000bbbb', course_id: theirs, lesson_id: myLesson, question: 'Mine' }
    )
    try {
      for (const query of ['', `?courseId=${mine}`]) {
        const inbox = await page('questions', query)
        expect(inbox.waiting).toBe(4)
        expect(inbox.questions.map((q) => q.question)).toContain('Mine')
        expect(JSON.stringify(inbox)).not.toMatch(/Theirs|Why we wash|Hand washing/)
        expect(new Set(inbox.questions.map((q) => q.course.id))).toEqual(new Set([mine]))
      }
      const { questions: count, selected } = (await ask(home, people.questions.id)).body as InstructorHome
      expect([count, selected?.questions]).toEqual([4, 4])
      expect((await page('one')).questions.map((q) => q.question)).toEqual(['Theirs'])
    } finally {
      db.lesson_questions.splice(-2)
    }
  })

  it('says it failed, and never "no questions"', () =>
    quietly(async () => {
      broken = 'lesson_questions'
      const { status, body } = await ask(questions, people.inbox.id)
      expect(status).toBe(500)
      expect(body.questions).toBeUndefined()
    }))

  it('takes no place in the list it did not hand out', async () => {
    for (const after of ['x', '2026-01-01T00:00:00Z~x', '2026-01-01T00:00:00Z",id.gt.0)~00000001-0000-4000-8000-000000000001']) {
      expect((await ask(questions, people.inbox.id, `?after=${encodeURIComponent(after)}`)).status).toBe(400)
    }
  })
})

describe('POST /api/instructor/answer-question', () => {
  const send = async (who: string, questionId: string, text = 'Yes.') => {
    reads = []
    writes = []
    const response = await answerQuestion(
      new NextRequest('http://localhost/api/instructor/answer-question', {
        method: 'POST',
        headers: { authorization: `Bearer ${token(people[who].id)}` },
        body: JSON.stringify({ questionId, answer: text }),
      })
    )
    // The notification is sent without being waited for.
    await new Promise((resolve) => setTimeout(resolve, 20))
    return { status: response.status, body: await response.json() }
  }
  const row = () => db.lesson_questions.find((question) => question.course_id === courseOf('questions'))!

  it('is for the instructor of the lesson, with an active account', async () => {
    const asked = row()
    expect(await send('one', asked.id!)).toMatchObject({ status: 403, body: { code: COURSE_REFUSED } })
    // Refused before anything about the person who asked is read.
    expect(reads.filter((read) => read.startsWith('lesson_questions')).join()).not.toMatch(/user_id|users/)
    expect(writes).toEqual([])
    // Whatever course is written on it.
    await withRow(asked, { course_id: courseOf('one') }, async () => {
      expect((await send('one', asked.id!)).status).toBe(403)
    })
    await withRow(personOf('questions'), { status: 'suspended' }, async () => {
      expect(await send('questions', asked.id!)).toMatchObject({ status: 403, body: { code: ACCOUNT_CLOSED } })
    })
  })

  it('files the question under its lesson’s course, which decides who may read the answer', async () => {
    const asked = row()
    const told = db.notifications.length
    await withRow(asked, { course_id: courseOf('one') }, async () => {
      expect((await send('questions', asked.id!)).status).toBe(200)
      expect(asked.course_id).toBe(courseOf('questions'))
    })
    db.notifications.length = told
  })

  it('keeps the first answer, and tells the second what it is', async () => {
    const asked = row()
    const told = db.notifications.length
    await withRow(asked, {}, async () => {
      expect((await send('questions', asked.id!, 'The first.')).status).toBe(200)
      expect(asked.answer).toBe('The first.')
      expect(db.notifications).toHaveLength(told + 1)

      const second = await send('questions', asked.id!, 'The second.')
      expect(second).toMatchObject({ status: 409, body: { code: ALREADY_ANSWERED, answer: 'The first.' } })
      expect(asked.answer).toBe('The first.')
      expect(db.notifications).toHaveLength(told + 1)
    })
    db.notifications.length = told
  })
})

describe('saving a quiz', () => {
  it('is dated by the database’s clock, the one attempts are dated by', () => {
    const editor = readFileSync(join(__dirname, '../app/instructor/lessons/[lessonId]/quiz/page.tsx'), 'utf8')
    expect(editor).toMatch(/updated_at: 'now'/)
    expect(editor).not.toMatch(/updated_at: new Date/)
  })
})

describe('GET /api/onboarding/checklist', () => {
  it('reports a count it could not read as an error, not as "not done"', () =>
    quietly(async () => {
      const { GET } = await import('@/app/api/onboarding/checklist/route')
      expect((await ask(GET, people.class45.id, '?persona=instructor')).status).toBe(200)
      await withRow(personOf('class45'), { status: 'suspended' }, async () => {
        for (const persona of ['learner', 'instructor', 'institution']) {
          expect((await ask(GET, people.class45.id, `?persona=${persona}`)).status, persona).toBe(403)
        }
      })
      for (const table of ['course_enrollments', 'quizzes', 'courses']) {
        broken = table
        expect((await ask(GET, people.class45.id, '?persona=instructor')).status, table).toBe(500)
      }
    }))
})

describe('the made-up database', () => {
  it('refuses what the real one would, so that nothing passes here by luck', () => {
    const get = (query: string) =>
      answer(db, { method: 'GET', url: new URL(`http://made-up.test/rest/v1/lesson_questions?${query}`), headers: {}, body: undefined })
    // Quotes are quotes in a list, and part of the value everywhere else.
    const id = db.lesson_questions[0].id
    expect(get(`select=id&id=in.("${id}")`).body).toHaveLength(1)
    expect(get(`select=id&id=eq."${id}"`).body).toHaveLength(0)
    expect(() => get(`select=id&or=(id.eq."${id})`)).toThrow('not closed')
    expect(() => get('select=id&users.status=eq.active')).toThrow('!inner')
  })
})
