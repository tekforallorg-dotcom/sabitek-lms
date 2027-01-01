import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { answer } from '../scripts/preview/postgrest.mjs'
import type { CourseFacts } from '@/lib/access/course-open.server'

/**
 * Opening a lesson and handing in a quiz, through the real routes and the real
 * Supabase client, against a made-up database that speaks its query language.
 * Nothing leaves this process: fetch is replaced.
 */

type Row = Record<string, unknown>
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [PUPIL, OTHER, TEACHER, COURSE, EARLIER, PROGRAM, COHORT, MEMBER] = [1, 2, 3, 10, 11, 20, 21, 22].map(id)
const LESSONS = [31, 32, 33].map(id)
const SUBMISSION = id(900)

let db: Record<string, Row[]>
/** Every request to the database: "GET lessons ?select=..." */
let asked: string[]
let broken: string | null
/** Lessons the database's own rule says are locked. */
let locked: Set<string>
/** Whether 20270102_lesson_and_quiz.sql has been run. */
let migrated: boolean
let signIn: 'up' | 'down'
let failWhen: ((line: string) => boolean) | null

const question = (n: number) => ({ id: `q${n}`, question: `Question ${n}?`, options: ['a', 'b'], correct_answer: 1, explanation: `Because ${n}` })
const progress = (lesson: string, user = PUPIL) => ({ user_id: user, lesson_id: lesson, course_id: COURSE, completed_at: '2026-12-01' })

/** Each test is a minute and a bit after the one before, so nobody's allowance runs out on the way. */
const realNow = Date.now
let later = 0
beforeEach(() => {
  later += 61_000
  Date.now = () => realNow() + later
  asked = []
  broken = null
  locked = new Set()
  migrated = true
  signIn = 'up'
  failWhen = null
  db = {
    users: [
      { id: PUPIL, full_name: 'Ada', status: 'active', is_super_admin: false },
      { id: OTHER, full_name: 'Bola', status: 'active', is_super_admin: false },
      { id: TEACHER, full_name: 'Mr Cole', status: 'active', is_super_admin: false },
    ],
    courses: [
      { id: COURSE, slug: 'maths', title: 'Maths', status: 'published', instructor_id: TEACHER, institution_id: null, is_free: true, price: 0 },
      { id: EARLIER, slug: 'counting', title: 'Counting', status: 'published', instructor_id: TEACHER, institution_id: null, is_free: false, price: 500 },
    ],
    modules: [],
    lessons: LESSONS.map((lesson, i) => ({
      id: lesson, course_id: COURSE, module_id: null, title: `Lesson ${i + 1}`, slug: `lesson-${i + 1}`, lesson_order: (i + 1) * 10,
      duration_minutes: 5, content_type: 'text', content: `<p>Body ${i + 1}</p>`, youtube_url: null, video_url: null, pdf_url: null, powerpoint_url: null,
    })),
    quizzes: [
      { id: id(41), lesson_id: LESSONS[0], title: 'Quiz 1', pass_percentage: 50, time_limit_minutes: null, questions: [question(1), question(2)], created_at: '1' },
      { id: id(42), lesson_id: LESSONS[2], title: 'Not written yet', pass_percentage: 70, time_limit_minutes: null, questions: [], created_at: '1' },
    ],
    course_enrollments: [PUPIL, OTHER].map((user, i) => ({ id: id(50 + i), user_id: user, course_id: COURSE })),
    user_progress: [], quiz_attempts: [], lesson_notes: [], course_purchases: [], institution_members: [],
    cohort_members: [], cohorts: [], program_courses: [], programs: [{ id: PROGRAM, name: 'English' }], xp_events: [],
  }
})

const json = (body: unknown, status = 200) => Response.json(body, { status })

vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://made-up.test')
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'made-up')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'made-up')

type Handler = (request: NextRequest) => Promise<Response>
let lessonData: Handler
let grade: Handler

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const table = url.pathname.split('/').pop()!
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    asked.push(`${method} ${table} ${decodeURIComponent(url.search)}`)
    if (table === 'user' && signIn === 'down') return json({ message: 'unavailable' }, 503)
    if (table === broken || failWhen?.(asked.at(-1)!)) return json({ message: 'timeout' }, 500)
    if (table === 'is_lesson_unlocked') return json(!locked.has(body.p_lesson_id))
    if (table === 'update_study_streak') return json(null)
    if (table === 'quizzes' && url.searchParams.get('select')?.includes('first:')) {
      // The preview does not read inside json columns.
      const lessons = url.searchParams.get('lesson_id')!
      return json(
        db.quizzes.filter((quiz) => lessons.includes(String(quiz.lesson_id))).map((quiz) => ({
          id: quiz.id, lesson_id: quiz.lesson_id, first: Array.isArray(quiz.questions) ? (quiz.questions[0]?.question ?? null) : null,
        }))
      )
    }
    if (table === 'quiz_attempts' && !migrated) {
      if (url.searchParams.has('submission_id')) return json({ code: '42703', message: 'column does not exist' }, 400)
      if (body && 'submission_id' in body) return json({ code: 'PGRST204', message: 'no such column' }, 400)
    }
    if (method === 'POST' && table === 'quiz_attempts' && body.submission_id) {
      const same = (row: Row) => ['user_id', 'lesson_id', 'submission_id'].every((key) => row[key] === body[key])
      if (db.quiz_attempts.some(same)) return json({ code: '23505', message: 'duplicate key' }, 409)
    }
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    const reply = answer(db, { method, url, headers, body })
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'Content-Type': 'application/json', ...reply.headers },
    })
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  lessonData = (await import('@/app/api/learner/lesson-data/route')).GET
  grade = (await import('@/app/api/quizzes/grade/route')).POST
})
afterAll(() => {
  Date.now = realNow
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const token = (who: string) => `x.${Buffer.from(JSON.stringify({ sub: who })).toString('base64url')}.x`
const open = async (slug = 'lesson-1', who: string | null = PUPIL) => {
  const headers: HeadersInit = who ? { authorization: `Bearer ${token(who)}` } : {}
  const response = await lessonData(
    new NextRequest(`http://localhost/api/learner/lesson-data?courseSlug=maths&lessonSlug=${slug}`, { headers })
  )
  return { status: response.status, body: await response.json() }
}
const ANSWERS = { q1: 1, q2: 0 }
const submit = async (body: Row = {}, who: string | null = PUPIL) => {
  const headers: HeadersInit = who ? { authorization: `Bearer ${token(who)}` } : {}
  const response = await grade(
    new NextRequest('http://localhost/api/quizzes/grade', {
      method: 'POST', headers, body: JSON.stringify({ lessonId: LESSONS[0], answers: ANSWERS, submissionId: SUBMISSION, ...body }),
    })
  )
  return { status: response.status, body: await response.json(), headers: response.headers }
}
/** Put the course behind a programme whose first course is not finished. */
const throughProgramme = (member = 'active', cohort = 'active') => {
  Object.assign(db.courses[0], { is_free: false, price: 500 })
  db.cohorts = [{ id: COHORT, name: 'JSS 1', program_id: PROGRAM, status: cohort }]
  db.cohort_members = [{ id: MEMBER, cohort_id: COHORT, user_id: PUPIL, status: member }]
  db.program_courses = [
    { id: id(61), program_id: PROGRAM, course_id: EARLIER, position: 1, is_required: true, unlock_rules: null },
    { id: id(62), program_id: PROGRAM, course_id: COURSE, position: 2, is_required: true, unlock_rules: null },
  ]
  db.lessons.push({ id: id(39), course_id: EARLIER, title: 'One', slug: 'one', lesson_order: 1 })
}

describe('opening a lesson', () => {
  it('reads and sends the body and the questions of that lesson only', async () => {
    const { status, body } = await open()
    expect(status).toBe(200)
    expect(body.lessons.map((lesson: Row) => lesson.content ?? '')).toEqual(['<p>Body 1</p>', '', ''])
    expect(body.quiz.questions).toEqual([
      { id: 'q1', question: 'Question 1?', options: ['a', 'b'] },
      { id: 'q2', question: 'Question 2?', options: ['a', 'b'] },
    ])
    // The list of lessons is asked for without bodies, and one body by its id.
    const lessons = asked.filter((line) => line.startsWith('GET lessons'))
    expect(lessons.filter((line) => line.includes('content,'))).toEqual([expect.stringContaining(`id=eq.${LESSONS[0]}`)])
    expect(lessons.join()).not.toContain('select=*')
    // Whole question banks: this lesson's, and the one with no first question to show.
    const banks = asked.filter((line) => line.startsWith('GET quizzes') && /questions($|&|,)/.test(line))
    expect(banks).toHaveLength(2)
    expect(banks.every((line) => line.includes(`lesson_id=eq.${LESSONS[0]}`) || line.includes(`id=in.(${id(42)})`))).toBe(true)
  })

  it('says which lessons have a quiz exactly as before: not an empty one, and one saved as text counts', async () => {
    expect((await open()).body.quizLessonIds).toEqual([LESSONS[0]])
    db.quizzes[1].questions = JSON.stringify([question(1)])
    expect((await open()).body.quizLessonIds).toEqual([LESSONS[0], LESSONS[2]])
    db.quizzes[1].questions = 'not json'
    expect((await open()).body.quizLessonIds).toEqual([LESSONS[0]])
  })

  it('a locked lesson travels without its body or quiz', async () => {
    db.quizzes[1].questions = [question(1)]
    const { status, body } = await open('lesson-3')
    expect(status).toBe(200)
    expect(JSON.stringify(body)).not.toContain('Body')
    expect(body.quiz).toBeNull()
    // Opened in order, it has both.
    db.user_progress = [progress(LESSONS[0]), progress(LESSONS[1])]
    db.quiz_attempts = [{ user_id: PUPIL, lesson_id: LESSONS[0], course_id: COURSE, passed: true }]
    const later = (await open('lesson-3')).body
    expect(later.lessons[2].content).toBe('<p>Body 3</p>')
    expect(later.quiz.title).toBe('Not written yet')
  })

  it('somebody who is not enrolled gets the outline, and no body is even read', async () => {
    db.course_enrollments = []
    const { status, body } = await open()
    expect([status, body.enrollment, body.quiz]).toEqual([200, false, null])
    expect(JSON.stringify(body)).not.toContain('Body')
    expect(asked.some((line) => line.startsWith('GET lessons') && line.includes('content,'))).toBe(false)
  })

  it('two lessons with one address: only the first is opened', async () => {
    db.lessons[1].slug = 'lesson-1'
    const { body } = await open()
    expect(body.lessons.map((lesson: Row) => lesson.content ?? '')).toEqual(['<p>Body 1</p>', '', ''])
  })

  it('a course behind an unfinished one of the programme is locked, and its cohort is looked up once', async () => {
    throughProgramme()
    const { body } = await open()
    expect(body.programLock).toEqual({ title: 'Counting', slug: 'counting' })
    expect(JSON.stringify(body)).not.toContain('Body')
    expect(asked.filter((line) => line.includes('cohort_members'))).toHaveLength(1)
    // Its own instructor is never locked out.
    expect((await open('lesson-1', TEACHER)).body.programLock).toBeNull()
  })

  it('left the cohort: the enrolment is not enough', async () => {
    throughProgramme('removed')
    const { body } = await open()
    expect(body.quiz).toBeNull()
    expect(JSON.stringify(body)).not.toContain('Body')
  })

  it('when it cannot be read whether the account is open: "try again", with no lesson and no grade', async () => {
    db.users.push({ id: id(8), status: 'suspended' })
    broken = 'users'
    for (const answer of [await open('lesson-1', id(8)), await submit({}, id(8))]) {
      expect(answer.status).toBe(503)
      expect(Object.keys(answer.body)).not.toContain('lessons')
      expect(answer.body.code).not.toBe('account_closed')
    }
    expect(db.quiz_attempts).toEqual([])
    // Nothing was remembered from not knowing.
    broken = null
    expect((await open('lesson-1', id(8))).body.code).toBe('account_closed')
  })

  it('refuses in the same order as before', async () => {
    expect((await open('lesson-1', null)).status).toBe(401)
    // (An account's state is remembered for a minute, so this is somebody not seen before.)
    db.users.push({ id: id(7), status: 'suspended' })
    db.course_enrollments.push({ id: id(57), user_id: id(7), course_id: COURSE })
    expect((await open('lesson-1', id(7))).body.code).toBe('account_closed')
    expect((await submit({}, id(7))).body.code).toBe('account_closed')
    // Not theirs to see, whatever the lesson: the course is not there.
    Object.assign(db.courses[0], { status: 'draft' })
    expect((await open('nothing')).body.code).toBe('course_not_found')
    Object.assign(db.courses[0], { status: 'published' })
    expect((await open('nothing')).body.code).toBe('lesson_not_found')
  })

  it('a database that does not answer is a fault to retry, never "no such lesson" or "not enrolled"', async () => {
    for (const table of ['courses', 'lessons', 'course_enrollments', 'user_progress', 'quizzes', 'quiz_attempts', 'lesson_notes']) {
      broken = table
      expect([table, (await open()).status]).toEqual([table, 500])
    }
  })

  it('a quiz added to a finished lesson holds the next one back, and not being able to read it opens nothing', async () => {
    db.user_progress = [progress(LESSONS[0])]
    const shut = await open('lesson-2')
    expect([shut.status, JSON.stringify(shut.body).includes('Body')]).toEqual([200, false])
    broken = 'quizzes'
    const unknown = await open('lesson-2')
    expect([unknown.status, JSON.stringify(unknown.body).includes('Body')]).toEqual([500, false])
  })

  it('the order of the programme: not being able to read it neither opens nor locks', async () => {
    throughProgramme()
    for (const table of ['cohort_members', 'program_courses', 'course_purchases']) {
      broken = table
      expect([table, (await open()).status, (await submit()).status]).toEqual([table, 500, 500])
    }
    // Only the part that reads the programme's own order, after everything else was answered.
    for (const part of ['program_id=eq.', 'id=in.', 'select=id,title,slug&']) {
      broken = null
      failWhen = (line) => /GET (program_courses|lessons|user_progress|courses) /.test(line) && line.includes(part) && !line.includes('lesson_id,+first')
      expect([part, (await open()).status, (await submit()).status]).toEqual([part, 500, 500])
    }
    expect(db.quiz_attempts).toEqual([])
  })

  it('a sign-in service that does not answer is a fault to retry, not "signed out"', async () => {
    signIn = 'down'
    expect((await open()).status).toBe(503)
    expect((await submit()).status).toBe(503)
  }, 60_000)
})

describe('what the cover says is what the separate questions said', () => {
  it('for every mix of price, school, purchase, place and cohort', async () => {
    const { accessTypeOf, needsCover, programsInPlay, readCourseCover } = await import('@/lib/access/course-cover.server')
    const { mayGoOnLearning, maySeeCourse } = await import('@/lib/access/course-open.server')
    const { checkCourseAccess } = await import('@/lib/course-access')
    const { getProgramLockForCourse } = await import('@/lib/access/program-sequence')
    const { supabaseAdmin } = await import('@/lib/supabase-admin')
    let seen = 0
    for (const school of [null, id(70)])
      for (const price of [0, 500])
        for (const bought of [false, true])
          for (const member of ['active', 'completed', 'removed'])
            for (const cohort of ['active', 'draft'])
              for (const status of ['published', 'draft']) {
                throughProgramme(member, cohort)
                db.lessons = db.lessons.filter((lesson, i, all) => all.findIndex((other) => other.id === lesson.id) === i)
                const course = Object.assign(db.courses[0], { institution_id: school, price, is_free: false, status }) as unknown as CourseFacts
                db.course_purchases = bought ? [{ id: id(80), user_id: PUPIL, course_id: COURSE, status: 'successful' }] : []
                const mix = JSON.stringify({ school, price, bought, member, cohort, status })
                const cover = needsCover(PUPIL, course) ? await readCourseCover(PUPIL, COURSE) : null
                const type = (await checkCourseAccess(supabaseAdmin, PUPIL, COURSE)).accessType
                expect([mix, accessTypeOf(course, cover)]).toEqual([mix, type])
                expect([mix, await mayGoOnLearning(PUPIL, course, cover ?? undefined)]).toEqual([mix, await mayGoOnLearning(PUPIL, course)])
                expect([mix, await maySeeCourse(PUPIL, course, cover ?? undefined)]).toEqual([mix, await maySeeCourse(PUPIL, course)])
                if (type === 'cohort_sponsored') {
                  expect([mix, await getProgramLockForCourse(PUPIL, COURSE, programsInPlay(cover))]).toEqual([mix, await getProgramLockForCourse(PUPIL, COURSE)])
                  seen++
                }
              }
    expect(seen).toBeGreaterThan(0)
  })
})

describe('handing in a quiz', () => {
  it('saves one attempt and answers with the result', async () => {
    const { status, body } = await submit()
    expect(status).toBe(200)
    expect(body).toMatchObject({ score: 50, passed: true, correctAnswers: 1, totalQuestions: 2 })
    expect(db.quiz_attempts).toMatchObject([{ user_id: PUPIL, lesson_id: LESSONS[0], submission_id: SUBMISSION, score_percentage: 50 }])
  })

  it('the same answers sent again get the first result, and are not saved again', async () => {
    const first = await submit()
    // Even if the teacher has changed the quiz since.
    db.quizzes[0].questions = [question(7)]
    const again = await submit()
    expect([again.status, again.body]).toEqual([200, first.body])
    expect(db.quiz_attempts).toHaveLength(1)
  })

  it('sent twice at the same moment: one attempt, two equal answers', async () => {
    const [a, b] = await Promise.all([submit(), submit()])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(a.body).toEqual(b.body)
    expect(db.quiz_attempts).toHaveLength(1)
  })

  it("an id belongs to one pupil and one lesson: nobody gets, or is stopped by, somebody else's", async () => {
    await submit()
    const other = await submit({ answers: { q1: 1, q2: 1 } }, OTHER)
    expect(other.body.score).toBe(100)
    db.quizzes.push({ id: id(43), lesson_id: LESSONS[1], title: 'Two', pass_percentage: 50, questions: [question(9)], created_at: '1' })
    const next = await submit({ lessonId: LESSONS[1], answers: { q9: 0 } })
    expect(next.body.score).toBe(0)
    expect(db.quiz_attempts).toHaveLength(3)
  })

  it('works before the migration has been run, and for a page that sends no id', async () => {
    migrated = false
    expect((await submit()).body.score).toBe(50)
    expect((await submit({ submissionId: undefined })).body.score).toBe(50)
    expect(db.quiz_attempts).toHaveLength(2)
    expect(db.quiz_attempts.every((row) => !('submission_id' in row))).toBe(true)
  })

  it('answers chosen from another version of the quiz are not graded', async () => {
    const { version } = (await open()).body.quiz
    expect(version).toMatch(/^[0-9a-f]{16}$/)
    // The right answer and the pass mark may change: what was chosen still means the same.
    const [first] = db.quizzes[0].questions as ReturnType<typeof question>[]
    first.correct_answer = 0
    db.quizzes[0].pass_percentage = 90
    expect((await open()).body.quiz.version).toBe(version)
    first.options = ['b', 'a']
    const refused = await submit({ version })
    expect(refused.status).toBe(409)
    expect(refused.body).toEqual({ error: 'Your teacher has changed this quiz. Please choose your answers again.', code: 'quiz_changed' })
    expect(db.quiz_attempts).toEqual([])
    expect((await submit({ version: (await open()).body.quiz.version })).status).toBe(200)
    // A page opened before this existed sends none.
    expect((await submit({ submissionId: undefined })).status).toBe(200)
  })

  it('a result that was saved is still given back after the quiz has changed', async () => {
    const { version } = (await open()).body.quiz
    const first = await submit({ version })
    db.quizzes[0].questions = [question(7)]
    expect((await submit({ version })).body).toEqual(first.body)
  })

  it('an enrolled pupil is not told to enrol because the database was slow', async () => {
    broken = 'course_enrollments'
    expect((await submit()).status).toBe(500)
  })

  it('a repeat is still refused to somebody who has lost the lesson', async () => {
    await submit()
    locked.add(LESSONS[0])
    expect((await submit()).status).toBe(403)
  })

  it('refuses in the same order as before, whatever else is wrong', async () => {
    expect((await submit({}, null)).status).toBe(401)
    expect((await submit({ answers: undefined })).status).toBe(400)
    expect((await submit({ submissionId: 'mine' })).status).toBe(400)
    expect((await submit({ lessonId: id(99) })).body.error).toBe('Lesson not found')
    // Everything wrong at once, put right one at a time.
    locked.add(LESSONS[0])
    db.courses[0].status = 'draft'
    db.course_enrollments = []
    const questions = db.quizzes[0].questions
    db.quizzes[0].questions = []
    expect((await submit()).body.error).toBe('No access to this course')
    db.courses[0].status = 'published'
    expect((await submit()).body.error).toBe('Enrol in this course to take its quizzes')
    db.course_enrollments = [{ id: id(50), user_id: PUPIL, course_id: COURSE }]
    expect((await submit()).body.error).toMatch(/This lesson is locked/)
    locked.clear()
    expect((await submit()).body.error).toBe('No quiz for this lesson')
    db.quizzes[0].questions = questions
    expect((await submit({ answers: { q1: 1 } })).body.error).toBe('Answer all questions (1 missing)')
    expect(db.quiz_attempts).toEqual([])
  })

  it('a lock that cannot be read does not change what somebody with no place is told', async () => {
    db.course_enrollments = []
    broken = 'is_lesson_unlocked'
    expect((await submit()).status).toBe(403)
    db.course_enrollments = [{ id: id(50), user_id: PUPIL, course_id: COURSE }]
    expect((await submit()).status).toBe(500)
    expect(db.quiz_attempts).toEqual([])
  })

  it('program order is enforced here too', async () => {
    throughProgramme()
    expect((await submit()).body.error).toMatch(/This lesson is locked/)
    db.user_progress = [progress(id(39))]
    expect((await submit()).status).toBe(200)
  })

  it('the route counts each pupil itself: one who never stops is refused, the next pupil is not', async () => {
    db.users.push({ id: id(5), status: 'active' }, { id: id(6), status: 'active' })
    db.course_enrollments.push(...[5, 6].map((n) => ({ id: id(90 + n), user_id: id(n), course_id: COURSE })))
    for (let i = 0; i < 30; i++) expect((await submit({}, id(5))).status).toBe(200)
    const refused = await submit({}, id(5))
    expect(refused.status).toBe(429)
    expect(refused.body.retryAfter).toBeGreaterThan(0)
    expect(refused.headers.get('Retry-After')).toBe(String(refused.body.retryAfter))
    expect((await submit({}, id(6))).status).toBe(200)
  })
})

describe('the other pages that ask about the order of a programme', () => {
  it('fail as a fault to retry, and never say "open"', async () => {
    throughProgramme()
    const headers = { authorization: `Bearer ${token(PUPIL)}` }
    const courseData = (await import('@/app/api/learner/course-data/route')).GET
    const access = (await import('@/app/api/courses/[id]/access/route')).GET
    const cohorts = (await import('@/app/api/cohorts/my-cohorts/route')).GET
    const ask = async () => [
      await courseData(new NextRequest('http://localhost/api/learner/course-data?courseSlug=maths', { headers })),
      await access(new NextRequest(`http://localhost/api/courses/${COURSE}/access`, { headers }), { params: Promise.resolve({ id: COURSE }) }),
      await cohorts(new NextRequest('http://localhost/api/cohorts/my-cohorts', { headers })),
    ]
    const locked = await ask()
    expect(locked.map((one) => one.status)).toEqual([200, 200, 200])
    expect((await locked[0].json()).accessResult.accessType).toBe('sequence_locked')
    expect((await locked[1].json()).accessType).toBe('sequence_locked')
    failWhen = (line) => line.includes('unlock_rules')
    expect((await ask()).map((one) => one.status)).toEqual([500, 500, 500])
  })

  it('a part that cannot be read never makes a programme look finished', async () => {
    const { computeProgramCourseStates } = await import('@/lib/access/program-sequence')
    throughProgramme()
    for (const table of ['program_courses', 'lessons', 'user_progress']) {
      broken = table
      await expect(computeProgramCourseStates(PUPIL, PROGRAM), table).rejects.toThrow()
    }
  })
})
