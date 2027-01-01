import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { buildWorld } from '../scripts/preview/fixtures.mjs'
import { answer } from '../scripts/preview/postgrest.mjs'
import { ACCOUNT_CLOSED, COURSE_REFUSED } from '@/lib/api-refusals'
import { questionFinding } from '@/lib/instructor-home/results'
import type { CourseResults } from '@/lib/instructor-home/types'

/** The course results against the same made-up database as tests/instructor-home-api.test.ts. */

type Row = Record<string, unknown>
const { db, people } = buildWorld() as unknown as { db: Record<string, Row[]>; people: Record<string, { id: string }> }
let calls: string[] = []
let selects: string[] = []
let longestAddress = 0
/** Rows that came back, by table. */
let rows: Record<string, number> = {}
/** Something the database answers differently from how it is. */
let twist: ((table: string, body: unknown) => unknown) | null = null
/** The read that fails: a table, and how many of its reads are answered first. */
let broken: { table: string; after: number } | null = null

vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://made-up.test')
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'made-up')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'made-up')

let GET: (request: NextRequest) => Promise<Response>
beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const table = url.pathname.split('/').pop()!
    const before = calls.filter((call) => call === table).length
    calls.push(table)
    selects.push(`${table} ${url.searchParams.get('select') ?? ''}`)
    longestAddress = Math.max(longestAddress, url.href.length)
    if (broken?.table === table && before >= broken.after) return Response.json({ message: 'timeout' }, { status: 500 })
    const method = init?.method ?? 'GET'
    const reply = answer(db, { method, url, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: undefined })
    if (Array.isArray(reply.body)) rows[table] = (rows[table] ?? 0) + reply.body.length
    return new Response(method === 'HEAD' ? null : JSON.stringify(twist ? twist(table, reply.body) : reply.body), {
      status: reply.status,
      headers: { 'Content-Type': 'application/json', ...reply.headers },
    })
  })
  GET = (await import('@/app/api/instructor/course-analytics/route')).GET
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const courseOf = (who: string) => db.courses.find((course) => course.instructor_id === people[who].id)!
const ask = async (who: string | null, slug: unknown) => {
  calls = []
  selects = []
  rows = {}
  longestAddress = 0
  const token = who && `x.${Buffer.from(JSON.stringify({ sub: people[who].id })).toString('base64url')}.x`
  const response = await GET(
    new NextRequest(`http://localhost/api/instructor/course-analytics${slug ? `?slug=${slug}` : ''}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
  )
  return { status: response.status, body: await response.json(), headers: response.headers }
}
const resultsOf = async (who: string) => (await ask(who, courseOf(who).slug)).body as CourseResults

/** A small course of its own, with every try written out. Put away again afterwards. */
const world = async (
  { changedAt = '2026-05-01T00:00:00Z', tries }: { changedAt?: string | null; tries: [learner: number, at: string, passed: boolean, wrong?: string[]][] },
  run: (results: CourseResults) => void
) => {
  const learners = db.users.filter((user) => user.role === 'learner' && user.status === 'active')
  const course = { id: '00000001-0000-4000-8000-0000000c0c0c', title: 'Small', slug: 'small', status: 'published', instructor_id: people.none.id, institution_id: null, created_at: '2026-01-01T00:00:00Z' }
  const lesson = { id: '00000003-0000-4000-8000-0000000c0c0c', course_id: course.id, title: 'Only', lesson_order: 0, module_id: null }
  const quiz = { id: '00000004-0000-4000-8000-0000000c0c0c', lesson_id: lesson.id, created_at: '2026-01-01T00:00:00Z', updated_at: changedAt, questions: [{ id: 'a', question: 'First?', correct_answer: 2, explanation: 'Secret' }, { id: 'b', question: 'Second?', correct_answer: 1 }] }
  const who = [...new Set(tries.map(([n]) => n))]
  const added: Record<string, Row[]> = {
    courses: [course], lessons: [lesson], quizzes: [quiz],
    course_enrollments: who.filter((n) => n >= 0).map((n, i) => ({ id: `00000007-0000-4000-8000-0000000c0c${10 + i}`, course_id: course.id, user_id: learners[n].id, enrolled_at: '2026-02-01T00:00:00Z' })),
    quiz_attempts: tries.map(([n, created_at, passed, wrong = []], i) => ({
      id: `00000006-0000-4000-8000-0000000c0c${50 - i}`, course_id: course.id, lesson_id: lesson.id, user_id: n < 0 ? people.none.id : learners[n].id, passed, created_at,
      answers: ['a', 'b'].map((question_id) => ({ question_id, is_correct: !wrong.includes(question_id), correct_answer: 9 })),
    })),
  }
  for (const [table, rows] of Object.entries(added)) db[table].push(...rows)
  try {
    const { status, body } = await ask('none', 'small')
    expect(status).toBe(200)
    run(body)
  } finally {
    for (const [table, rows] of Object.entries(added)) db[table].splice(-rows.length, rows.length)
  }
}

describe('who gets the results of a course', () => {
  it('nobody who is not signed in, and nobody for a course that is not there', async () => {
    expect((await ask(null, courseOf('class45').slug)).status).toBe(401)
    expect((await ask('class45', null)).status).toBe(400)
    expect((await ask('class45', 'no-such-course')).status).toBe(404)
  })

  it('a page from before the release is told to reload, and nothing is read for it', async () => {
    const token = `x.${Buffer.from(JSON.stringify({ sub: people.class45.id })).toString('base64url')}.x`
    calls = []
    const response = await GET(
      new NextRequest(`http://localhost/api/instructor/course-analytics?courseId=${courseOf('class45').id}`, { headers: { authorization: `Bearer ${token}` } })
    )
    expect([response.status, await response.json()]).toEqual([409, { error: 'Sabitek was updated. Reload this page, then open the results again.' }])
    expect(calls).not.toContain('courses')
  })

  it('not another instructor, nor a platform admin, and no learner is read for them', async () => {
    for (const who of ['nlp13', 'boss']) {
      const { status, body } = await ask(who, courseOf('class45').slug)
      expect([status, body]).toEqual([403, { error: 'Not your course', code: COURSE_REFUSED }])
      for (const table of ['course_enrollments', 'user_progress', 'quiz_attempts']) expect(calls).not.toContain(table)
    }
  })

  it('not the instructor whose account is suspended, however good the session', async () => {
    const { status, body } = await ask('suspended', courseOf('suspended').slug)
    expect([status, body.code]).toEqual([403, ACCOUNT_CLOSED])
    expect(calls).not.toContain('courses')
    expect(calls).not.toContain('course_enrollments')
  })
})

describe('the results of a course', () => {
  it('fail as a whole when any read fails, and never turn into 0 or "not found"', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await ask('class45', courseOf('class45').slug)
      const read = new Map<string, number>()
      for (const table of calls) read.set(table, (read.get(table) ?? 0) + 1)
      expect([...read.keys()]).toEqual(expect.arrayContaining(['courses', 'lessons', 'modules', 'quizzes', 'course_enrollments', 'user_progress', 'quiz_attempts']))
      for (const [table, times] of read) {
        if (table === 'user') continue
        // Each of its reads in turn: the first, the second...
        for (let after = 0; after < times; after++) {
          broken = { table, after }
          const { status, body } = await ask('class45', courseOf('class45').slug)
          expect([table, after, status]).toEqual([table, after, 500])
          expect(body.learners).toBeUndefined()
        }
      }
    } finally {
      broken = null
      quiet.mockRestore()
    }
  }, 30_000)

  it('count far more than 1,000 rows, with no long list of ids in an address', async () => {
    const course = courseOf('big400')
    const mine = (table: string) => db[table].filter((row) => row.course_id === course.id)
    expect(mine('user_progress').length).toBeGreaterThan(3000)
    expect(mine('quiz_attempts').length).toBeGreaterThan(3000)
    const { learners, quizzes } = await resultsOf('big400')
    expect(longestAddress).toBeLessThan(1000)
    expect(learners).toHaveLength(400)
    expect(learners.reduce((sum, learner) => sum + learner.states.split('d').length - 1, 0)).toBe(mine('user_progress').length)
    // Each row once, in as few requests as 1,000 at a time allows.
    for (const table of ['user_progress', 'quiz_attempts', 'course_enrollments']) {
      expect([table, rows[table]]).toEqual([table, mine(table).length])
      expect([table, calls.filter((call) => call === table).length]).toEqual([table, Math.ceil(mine(table).length / 1000)])
    }
    expect(calls.filter((call) => call === 'quizzes')).toHaveLength(1)
    const pairs = new Set(mine('quiz_attempts').map((row) => `${row.user_id} ${row.lesson_id}`))
    expect(quizzes.reduce((sum, quiz) => sum + quiz.tried, 0)).toBe(pairs.size)
  }, 30_000)

  it('leave out deleted accounts and the instructor’s own tries, everywhere', async () => {
    // Both are enrolled on this course in the fixtures, with completions and failed tries.
    const { learners, quizzes, course } = await resultsOf('class45')
    expect([learners.length, course.learners]).toEqual([45, 45])
    const known = new Set(learners.map((learner) => learner.id))
    for (const quiz of quizzes) {
      expect(quiz.tried).toBe(new Set(db.quiz_attempts.filter((row) => row.lesson_id === quiz.lesson.id && known.has(String(row.user_id))).map((row) => row.user_id)).size)
      for (const question of quiz.questions) for (const id of question.missed) expect(known.has(id)).toBe(true)
    }
    await world({ tries: [[-1, '2026-06-01T00:00:00Z', false, ['a']], [0, '2026-06-02T00:00:00Z', true]] }, ({ quizzes: [quiz] }) => {
      expect(quiz).toMatchObject({ tried: 1, passedFirst: 1, passed: 1, usable: 1, before: 0 })
      expect(quiz.questions[0].missed).toEqual([])
    })
  })

  it('count each learner once: by their first try, and by whether they have passed since', () =>
    world(
      {
        tries: [
          // Passed the second time, and the later row comes first.
          [0, '2026-06-03T00:00:00Z', true],
          [0, '2026-06-01T00:00:00Z', false, ['a', 'b']],
          [1, '2026-06-01T00:00:00Z', true, ['b']],
          // Passed, and then failed for practice: still passed.
          [1, '2026-06-05T00:00:00Z', false, ['a', 'b']],
          [2, '2026-06-01T00:00:00Z', false, ['b']],
          [2, '2026-06-02T00:00:00Z', false, ['a']],
        ],
      },
      ({ quizzes: [quiz], learners }) => {
        expect(quiz).toMatchObject({ tried: 3, passedFirst: 1, passed: 2, usable: 3 })
        expect(quiz.questions.map(({ number, answered, missed }) => [number, answered, missed.length])).toEqual([[1, 3, 1], [2, 3, 3]])
        expect(learners).toHaveLength(3)
      }
    ))

  it('take an answer for today’s question only when the quiz has not been saved since', async () => {
    const tries: Parameters<typeof world>[0]['tries'] = [
      [0, '2026-04-01T00:00:00Z', false, ['a']],
      // Their first try is the one before the change, so this is not a first answer.
      [0, '2026-06-01T00:00:00Z', true, ['b']],
      [1, '2026-06-01T00:00:00Z', false, ['a']],
    ]
    await world({ tries }, ({ quizzes: [quiz] }) => {
      expect(quiz).toMatchObject({ tried: 2, passed: 1, usable: 1, before: 1, changedAt: '2026-05-01T00:00:00Z' })
      expect(quiz.questions.map(({ answered, missed }) => [answered, missed.length])).toEqual([[1, 1], [1, 0]])
    })
    // Never saved since it was made: every first try counts.
    await world({ tries, changedAt: null }, ({ quizzes: [quiz] }) => expect(quiz).toMatchObject({ usable: 2, before: 0 }))
  })

  it('count towards the five only answers that can be read and are to a question of today', () =>
    world(
      { tries: Array.from({ length: 6 }, (_, i) => [i, '2026-06-01T00:00:00Z', true] as [number, string, boolean]) },
      ({ quizzes: [quiz] }) => expect(quiz).toMatchObject({ usable: 6, tried: 6 })
    ).then(async () => {
      // Empty, not a list, nulls, another question's, and no word on whether it was right.
      const odd = [[], 'nothing', [null], [{ question_id: 'zzz', is_correct: true }], [{ question_id: 'a' }, { question_id: 'b', is_correct: null }]]
      let n = 0
      twist = (table, body) => (table === 'quiz_attempts' ? (body as Row[]).map((row) => ({ ...row, answers: odd[n++ % odd.length] })) : body)
      try {
        await world({ tries: Array.from({ length: 5 }, (_, i) => [i, '2026-06-01T00:00:00Z', true] as [number, string, boolean]) }, ({ quizzes: [quiz], words }) => {
          expect(quiz).toMatchObject({ tried: 5, usable: 0 })
          expect(questionFinding(quiz, words)).toMatchObject({ says: 'Not enough answers yet.', rows: [] })
        })
      } finally {
        twist = null
      }
    }))

  it('send no email address and no right answer', async () => {
    await world({ tries: [[0, '2026-06-01T00:00:00Z', true]] }, (results) => {
      expect(JSON.stringify(results)).not.toMatch(/@|correct_answer|Secret|explanation/)
    })
    expect(selects.join(' ')).not.toContain('email')
    expect((await ask('class45', courseOf('class45').slug)).headers.get('cache-control')).toContain('no-store')
  })

  it('say when each learner joined and last finished a lesson', async () => {
    const { learners } = await resultsOf('class45')
    expect(learners.every((learner) => !!learner.joinedAt)).toBe(true)
    for (const learner of learners) expect(!!learner.lastFinished).toBe(learner.states.includes('d'))
  })
})
