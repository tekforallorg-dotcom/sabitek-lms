import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { buildWorld } from '../scripts/preview/fixtures.mjs'
import { answer } from '../scripts/preview/postgrest.mjs'
import { ACCOUNT_CLOSED, ALREADY_ANSWERED, COURSE_REFUSED } from '@/lib/api-refusals'
import type { CourseList, Inbox, InstructorHome } from '@/lib/instructor-home/types'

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
/** Something that happens in the database just before a request is answered. */
let whenAsked: ((table: string, url: URL) => void) | null = null
/** What is answered in place of what the database says. */
let instead: ((table: string, body: unknown) => unknown) | null = null
let home: Handler
let list: Handler
let questions: Handler
let answerQuestion: Handler

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const table = url.pathname.split('/').pop()!
    calls.push(table)
    whenAsked?.(table, url)
    if (table === broken) return Response.json({ message: 'timeout' }, { status: 500 })
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    const method = init?.method ?? 'GET'
    if (method !== 'GET' && method !== 'HEAD') writes.push(`${method} ${table}`)
    else reads.push(`${table} ${url.searchParams.get('select') ?? ''}`)
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    const reply = answer(db, { method, url, headers, body })
    return new Response(method === 'HEAD' || reply.status === 204 ? null : JSON.stringify(instead ? instead(table, reply.body) : reply.body), {
      status: reply.status,
      headers: { 'Content-Type': 'application/json', ...reply.headers },
    })
  })
  home = (await import('@/app/api/instructor/home/route')).GET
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
    for (const handler of [home, list, questions]) expect((await ask(handler, null)).status).toBe(401)
  })

  it('no account that is not active, however good its session', async () => {
    const course = `?courseId=${courseOf('class45')}`
    for (const status of ['suspended', 'deactivated', 'soft_deleted']) {
      await withRow(personOf('class45'), { status }, async () => {
        for (const [handler, query] of [[home, ''], [home, course], [list, ''], [questions, '']] as const) {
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

  // The list, the figures and the inbox cover one's own courses, so a course is one of them.
  it('is a teacher’s own page, for a super admin too', async () => {
    const admin = { id: '00000009-0000-4000-8000-0000000000aa', is_super_admin: true as unknown as string, status: 'active' }
    db.users.push(admin)
    for (const route of [home, questions]) {
      const { status, body } = await ask(route, admin.id, `?courseId=${courseOf('class45')}`)
      expect(status).toBe(403)
      expect(body).toEqual({ error: 'Not your course', code: COURSE_REFUSED })
    }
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
    expect((body as InstructorHome).selected?.learners[0]).toMatchObject({ states: 'o' })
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

    const inbox = (await ask(questions, people.class45.id)).body as Inbox
    expect(inbox).toMatchObject({ questions: [], waiting: 0, answered: 0 })
  })

  it('gives a learner with older gaps one place', async () => {
    const { selected } = (await ask(home, people.gaps.id)).body as InstructorHome
    expect(selected?.learners.map(({ states, next, quizOnly }) => ({ states, next, quizOnly }))).toEqual([
      { states: 'ooodd', next: 0, quizOnly: true },
      { states: 'ddddd', next: -1, quizOnly: false },
      { states: 'ollll', next: 0, quizOnly: true },
    ])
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

describe('a count that is missing from an answer', () => {
  it('is "not known" for the lessons and the learners of a course, and never 0', async () => {
    for (const [missing, known] of [['lessons', 'learners'], ['course_enrollments', 'lessons']] as const) {
      for (const nothing of [[], null, [{}]]) {
        instead = (table, body) => (table === 'courses' && Array.isArray(body) ? body.map((row) => ({ ...row, [missing]: nothing })) : body)
        try {
          const { courses, setup } = (await ask(list, people.class45.id)).body as CourseList
          expect(courses.map((course) => course[missing === 'lessons' ? 'lessons' : 'learners'])).toEqual([null, null, null, null])
          expect(courses.every((course) => typeof course[known] === 'number')).toBe(true)
          expect(setup).toBeNull()
        } finally {
          instead = null
        }
      }
    }
  })
})

describe('the getting-started steps', () => {
  it('do not count a quiz that has no question in it', async () => {
    const quizzes = db.quizzes.filter((quiz) => db.lessons.some((l) => l.id === quiz.lesson_id && l.course_id === courseOf('empty')))
    const step = async () =>
      ((await ask(list, people.empty.id)).body as CourseList).setup?.find(({ key }) => key === 'add_quiz')
    expect(await step()).toMatchObject({ done: true, optional: true })
    const kept = quizzes.map((quiz) => quiz.questions)
    try {
      for (const nothing of [[], '[]']) {
        quizzes.forEach((quiz) => Object.assign(quiz, { questions: nothing }))
        expect((await step())?.done).toBe(false)
      }
    } finally {
      quizzes.forEach((quiz, n) => Object.assign(quiz, { questions: kept[n] }))
    }
  })
})

describe('GET /api/instructor/questions', () => {
  const page = async (who: string, query = '') => (await ask(questions, people[who].id, query)).body as Inbox

  it('gives the unanswered questions, first asked first, as many as are asked for', async () => {
    for (const [query, shown, more] of [['', 20, true], ['?size=40', 40, true], ['?size=60', 45, false]] as const) {
      const inbox = await page('inbox', query)
      expect(inbox).toMatchObject({ waiting: 45, answered: 30, more })
      expect(new Set(inbox.questions.map((question) => question.id)).size).toBe(shown)
      expect(inbox.questions.every((question) => question.answer === null)).toBe(true)
      const asked = inbox.questions.map((question) => question.askedAt)
      expect(asked).toEqual([...asked].sort())
    }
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
      const { questions: seen, more } = await page('inbox', '?show=answered&size=40')
      expect(more).toBe(false)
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

  it('reaches the oldest of more than one request can answer', async () => {
    const like = db.lesson_questions.find((row) => row.course_id === courseOf('inbox') && row.answer)!
    for (let i = 0; i < 1100; i++) {
      db.lesson_questions.push({ ...like, id: `00000011-0000-4000-9000-${String(i).padStart(12, '0')}`, created_at: '2025-01-01T00:00:00Z' })
    }
    try {
      expect(await page('inbox', '?show=answered&size=1120')).toMatchObject({ answered: 1130, more: true })
      const all = await page('inbox', '?show=answered&size=1140')
      expect(all.more).toBe(false)
      expect(new Set(all.questions.map((question) => question.id)).size).toBe(1130)
    } finally {
      db.lesson_questions.splice(-1100)
    }
  })

  it('misses nobody when the archive grows between two requests to the database', async () => {
    // As reproduced in review: one more is answered after the first 1,000 are read.
    const like = db.lesson_questions.find((row) => row.course_id === courseOf('inbox') && row.answer)!
    const extra = (n: number, created_at: string) => ({ ...like, id: `00000011-0000-4000-9000-${String(n).padStart(12, '0')}`, created_at })
    for (let i = 0; i < 1100; i++) db.lesson_questions.push(extra(i, '2025-01-01T00:00:00Z'))
    let grown = false
    whenAsked = (table, url) => {
      if (grown || table !== 'lesson_questions' || !url.searchParams.has('or')) return
      grown = true
      db.lesson_questions.push(extra(5000, '2026-12-29T00:00:00Z'))
    }
    try {
      const inbox = await page('inbox', '?show=answered&size=1060')
      expect(grown).toBe(true)
      expect(inbox.more).toBe(true)
      expect(new Set(inbox.questions.map((question) => question.id)).size).toBe(1060)
    } finally {
      whenAsked = null
      db.lesson_questions.splice(grown ? -1101 : -1100)
    }
  })

  it('reads any other size as a sensible one', async () => {
    for (const size of ['0', '-5', 'x', '1e99', 'Infinity', '']) {
      const { status, body } = await ask(questions, people.inbox.id, `?size=${size}`)
      expect(status).toBe(200)
      expect((body as Inbox).questions.length).toBeGreaterThanOrEqual(20)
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
