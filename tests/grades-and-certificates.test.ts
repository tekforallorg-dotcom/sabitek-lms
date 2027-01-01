import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { answer } from '../scripts/preview/postgrest.mjs'

/**
 * Who gets a certificate and with what grade, what a failed quiz gives away,
 * and a note written in two windows: through the real routes and the real
 * Supabase client, against a made-up database. Nothing leaves this process.
 */

const { emails, mail } = vi.hoisted(() => ({
  emails: [] as { to: string; programName: string }[],
  mail: { up: true, slow: 0 },
}))
vi.mock('@/lib/email', () => {
  const sent = async (one: { to: string; programName: string }) => {
    if (mail.slow) await new Promise((done) => setTimeout(done, mail.slow))
    if (!mail.up) return { success: false, error: 'the mail service is down' }
    emails.push(one)
    return { success: true }
  }
  return { sendProgramCompletionEmail: sent, sendStreakReminderEmail: sent, sendCohortReminderEmail: sent }
})

type Row = Record<string, any>
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [PUPIL, OTHER, TEACHER, COURSE, EXTRA, PROGRAM, COHORT, COHORT_B] = [1, 2, 3, 10, 11, 20, 21, 22].map(id)
const LESSONS = [31, 32, 33].map(id)
const EXTRA_LESSON = id(39)

let db: Record<string, Row[]>
/** What goes wrong: a table, or "POST table" for writing to it only. */
let broken: Set<string>
/** Whether 20270105_grades_and_certificates.sql has been run. */
let migrated: boolean
/** Runs before a request is answered: what somebody else does meanwhile. */
let meanwhile: ((method: string, table: string, body: Row) => void) | null

const question = (n: number) => ({ id: `q${n}`, question: `Question ${n}?`, options: ['a', 'b'], correct_answer: 1, explanation: `Because ${n}` })
const quiz = (n: number, lesson: string, pass: number | null, questions = [question(1), question(2)]) => ({
  id: id(40 + n), lesson_id: lesson, title: `Quiz ${n}`, pass_percentage: pass, time_limit_minutes: null, questions, created_at: `2026-01-0${n}T00:00:00Z`, updated_at: `2026-01-0${n}T00:00:00Z`,
})
let nextAttempt = 500
const attempt = (lesson: string, score: number, passed: boolean, user = PUPIL) => ({
  id: id(nextAttempt++), user_id: user, lesson_id: lesson, course_id: COURSE, score_percentage: score, passed, created_at: '2026-11-01T00:00:00Z',
})
const done = (lesson: string, user = PUPIL, course = COURSE) => ({
  id: id(nextAttempt++), user_id: user, lesson_id: lesson, course_id: course, completed_at: '2026-12-01',
})

beforeEach(() => {
  broken = new Set()
  migrated = true
  meanwhile = null
  emails.length = 0
  Object.assign(mail, { up: true, slow: 0 })
  db = {
    users: [
      { id: PUPIL, full_name: 'Ada Obi', email: 'ada@example.com', status: 'active', is_super_admin: false },
      { id: OTHER, full_name: 'Bola', email: 'bola@example.com', status: 'active', is_super_admin: false },
      { id: TEACHER, full_name: 'Mr Cole', status: 'active', is_super_admin: false },
    ],
    courses: [
      { id: COURSE, slug: 'maths', title: 'Maths', status: 'published', instructor_id: TEACHER, institution_id: null, is_free: true, price: 0 },
      { id: EXTRA, slug: 'art', title: 'Art', status: 'published', instructor_id: TEACHER, institution_id: null, is_free: true, price: 0 },
    ],
    modules: [],
    lessons: [
      ...LESSONS.map((lesson, i) => ({ id: lesson, course_id: COURSE, module_id: null, title: `Lesson ${i + 1}`, slug: `lesson-${i + 1}`, lesson_order: i + 1 })),
      { id: EXTRA_LESSON, course_id: EXTRA, module_id: null, title: 'Art 1', slug: 'art-1', lesson_order: 1 },
    ],
    quizzes: [quiz(1, LESSONS[0], 60), quiz(2, LESSONS[1], 50), quiz(3, LESSONS[2], 70, [])],
    course_enrollments: [{ id: id(50), user_id: PUPIL, course_id: COURSE }],
    user_progress: [], quiz_attempts: [], certificates: [], lesson_notes: [], notifications: [], xp_events: [], study_streaks: [], course_purchases: [],
    institutions: [{ id: id(70), name: 'Hilltop' }],
    institution_members: [],
    programs: [{ id: PROGRAM, name: 'Digital skills', description: null, status: 'active', issue_certificate: null, institution_id: id(70) }],
    cohorts: [COHORT, COHORT_B].map((cohort) => ({ id: cohort, name: 'JSS 1', program_id: PROGRAM, status: 'active', start_date: null, end_date: null })),
    cohort_members: [],
    program_courses: [
      { id: id(61), program_id: PROGRAM, course_id: COURSE, position: 1, is_required: true, unlock_rules: null },
      { id: id(62), program_id: PROGRAM, course_id: EXTRA, position: 2, is_required: false, unlock_rules: null },
    ],
  }
})

const json = (body: unknown, status = 200) => Response.json(body, { status })
/** The live rules that matter here. */
const taken = (table: string, row: Row) =>
  (table === 'certificates' &&
    db.certificates.some((c) =>
      row.kind === 'program'
        ? migrated && c.kind === 'program' && c.user_id === row.user_id && c.program_id === row.program_id
        : c.user_id === row.user_id && c.course_id === row.course_id
    )) ||
  (table === 'lesson_notes' && db.lesson_notes.some((n) => n.user_id === row.user_id && n.lesson_id === row.lesson_id))

vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://made-up.test')
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'made-up')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'made-up')
vi.stubEnv('CRON_SECRET', 'secret')

type Handler = (request: NextRequest) => Promise<Response>
let issueRoute: Handler
let gradeRoute: Handler
let nightly: Handler

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const table = url.pathname.split('/').pop()!
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    if (broken.has(table) || broken.has(`${method} ${table}`)) return json({ message: 'timeout' }, 500)
    meanwhile?.(method, table, body)
    if (table === 'is_lesson_unlocked') return json(true)
    if (table === 'update_study_streak') return json(null)
    // Nobody is due a streak reminder.
    if (table === 'study_streaks') return json([])
    if (table === 'quizzes' && url.searchParams.get('select')?.includes('first:')) {
      // The preview does not read inside json columns.
      const lessons = url.searchParams.get('lesson_id')!
      return json(
        db.quizzes.filter((one) => lessons.includes(one.lesson_id)).map((one) => ({ id: one.id, lesson_id: one.lesson_id, first: one.questions[0]?.question ?? null }))
      )
    }
    if (!migrated && decodeURIComponent(url.search).includes('completion_emailed_at')) {
      return json({ code: '42703', message: 'column does not exist' }, 400)
    }
    if (method === 'POST' && taken(table, body)) return json({ code: '23505', message: 'duplicate key' }, 409)
    const reply = answer(db, { method, url, headers: Object.fromEntries(new Headers(init?.headers).entries()), body })
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'Content-Type': 'application/json', ...reply.headers },
    })
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  issueRoute = (await import('@/app/api/certificates/issue/route')).POST
  gradeRoute = (await import('@/app/api/quizzes/grade/route')).POST
  nightly = (await import('@/app/api/cron/nudges/route')).GET
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const post = (route: Handler, path: string, body: Row) => {
  const token = `x.${Buffer.from(JSON.stringify({ sub: PUPIL })).toString('base64url')}.x`
  return route(new NextRequest(`http://localhost${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }))
}
const claim = async () => (await post(issueRoute, '/api/certificates/issue', { course_id: COURSE })).json()
const finishLessons = (user = PUPIL) => db.user_progress.push(...LESSONS.map((lesson) => done(lesson, user)))
/** Every lesson, and both quizzes. */
const finishCourse = (user = PUPIL) => {
  finishLessons(user)
  db.quiz_attempts.push(attempt(LESSONS[0], 65, true, user), attempt(LESSONS[1], 50, true, user))
}

describe('claiming a course certificate', () => {
  it('goes by each quiz’s own pass mark, and the grade is the best passing score in each', async () => {
    finishLessons()
    db.quiz_attempts = [
      attempt(LESSONS[0], 20, false), attempt(LESSONS[0], 65, true), attempt(LESSONS[0], 61, true),
      attempt(LESSONS[1], 50, true),
    ]
    expect((await claim()).code).toBe('issued')
    // (65 + 50) / 2. The old rule refused anything under 70.
    expect(db.certificates).toMatchObject([{ user_id: PUPIL, course_id: COURSE, grade_percentage: 58 }])
    expect((await claim()).code).toBe('already_exists')
  })

  it('names the quizzes that are left, in the order of the course', async () => {
    finishLessons()
    db.modules = [{ id: id(81), course_id: COURSE, order_index: 2 }, { id: id(82), course_id: COURSE, order_index: 1 }]
    db.lessons[0].module_id = id(81)
    db.lessons[1].module_id = id(82)
    const left = { title: 'Quiz 1', pass_percentage: 60, lesson_title: 'Lesson 1', lesson_slug: 'lesson-1' }
    // A high score that did not pass is not a pass, and other people's passes are theirs.
    db.quiz_attempts = [attempt(LESSONS[0], 55, false), attempt(LESSONS[0], 90, true, OTHER)]
    expect(await claim()).toEqual({
      code: 'quizzes_required',
      outstanding: [{ title: 'Quiz 2', pass_percentage: 50, lesson_title: 'Lesson 2', lesson_slug: 'lesson-2' }, left],
    })
    db.quiz_attempts.push(attempt(LESSONS[1], 100, true))
    expect(await claim()).toEqual({ code: 'quizzes_required', outstanding: [left] })
    expect(db.certificates).toEqual([])
  })

  it('the best of them counts, however many attempts there are', async () => {
    finishLessons()
    // More than one answer from the database holds, the best one last.
    db.quiz_attempts = Array.from({ length: 1400 }, () => attempt(LESSONS[0], 60, true))
    db.quiz_attempts.push(attempt(LESSONS[0], 100, true), attempt(LESSONS[1], 50, true))
    expect((await claim()).code).toBe('issued')
    expect(db.certificates[0].grade_percentage).toBe(75)
  })

  it('a quiz nobody has written yet is not waited for', async () => {
    finishLessons()
    db.quizzes = [quiz(3, LESSONS[2], 70, [])]
    expect((await claim()).code).toBe('issued')
    expect(db.certificates[0].grade_percentage).toBe(100)
  })

  it('pressed twice at once: one certificate, and both are told about it', async () => {
    finishLessons()
    db.quizzes = []
    const codes = (await Promise.all([claim(), claim()])).map((one) => one.code)
    expect(codes.sort()).toEqual(['already_exists', 'issued'])
    expect(db.certificates).toHaveLength(1)
  })

  it('what cannot be read is a fault to try again, never a certificate without its quizzes', async () => {
    finishLessons()
    for (const table of ['quizzes', 'quiz_attempts', 'user_progress', 'certificates', 'lessons']) {
      broken = new Set([table])
      expect([table, (await claim()).code]).toEqual([table, 'issuance_failed'])
    }
    expect(db.certificates).toEqual([])
  })
})

describe('what a quiz gives away', () => {
  const submit = async (q1: number, q2: number, submissionId?: string) =>
    (await post(gradeRoute, '/api/quizzes/grade', { lessonId: LESSONS[0], answers: { q1, q2 }, submissionId })).json()
  const wrong = [
    { question_id: 'q1', selected_answer: 1, is_correct: true },
    { question_id: 'q2', selected_answer: 0, is_correct: false },
  ]

  it('failed: which were wrong, and nothing about what is right, in the answer or in what is saved', async () => {
    const body = await submit(1, 0)
    expect(body).toMatchObject({ score: 50, passed: false, correctAnswers: 1, totalQuestions: 2, results: wrong })
    expect(JSON.stringify([body, db.quiz_attempts])).not.toMatch(/correct_answer|explanation|Because/)
    expect(db.quiz_attempts[0].answers).toEqual(wrong)
  })

  it('passed: the right answers and why, as before', async () => {
    const { passed, results } = await submit(1, 1)
    expect(passed).toBe(true)
    expect(results[1]).toEqual({ question_id: 'q2', selected_answer: 1, is_correct: true, correct_answer: 1, explanation: 'Because 2' })
  })

  it('sent again: an attempt saved with the key in it gives the key no more', async () => {
    const key = { correct_answer: 1, explanation: 'Because' }
    db.quiz_attempts = [{ ...attempt(LESSONS[0], 50, false), submission_id: id(900), answers: wrong.map((one) => ({ ...one, ...key })) }]
    expect((await submit(1, 0, id(900))).results).toEqual(wrong)
  })
})

describe('the nightly job and program certificates', () => {
  const place = (n: number, user = PUPIL, more: Row = {}) => ({
    id: id(n), cohort_id: COHORT, user_id: user, status: 'active', completed_at: null, ...more,
  })
  const night = async () =>
    (await nightly(new NextRequest('http://localhost/api/cron/nudges', { headers: { authorization: 'Bearer secret' } }))).json()

  it('everybody who finished gets one, however long ago, and nobody gets a second', async () => {
    // No streak at all: they last studied long before yesterday.
    const many = Array.from({ length: 1203 }, (_, i) => ({ id: id(5000 + i), full_name: `P ${i}`, email: null, status: 'active' }))
    db.users.push(...many)
    db.cohort_members = many.map((one, i) => place(8000 + i, one.id))
    // The last of them, past any single page, and two others.
    const finished = [many[1202], many[700], many[3]]
    for (const one of finished) finishCourse(one.id)

    expect(await night()).toMatchObject({ program_completions: 3, program_completions_failed: 0 })
    expect(db.certificates.map((c) => c.user_id).sort()).toEqual(finished.map((one) => one.id).sort())
    expect(db.certificates[0]).toMatchObject({ kind: 'program', program_id: PROGRAM, certificate_number: expect.stringMatching(/^CERT-\d{4}-P[0-9A-F]{8}$/) })
    const recorded = db.cohort_members.filter((m) => m.completed_at)
    expect(recorded).toHaveLength(3)
    for (const m of recorded) expect(m.completion_certificate_id).toBe(db.certificates.find((c) => c.user_id === m.user_id)!.id)

    expect(await night()).toMatchObject({ program_completions: 0 })
    expect([db.certificates.length, db.notifications.length]).toEqual([3, 3])
  }, 20_000)

  it('by the required courses: the optional one is not waited for, and nothing required is nothing finished', async () => {
    db.cohort_members = [place(1)]
    finishCourse()
    db.program_courses[0].is_required = false
    expect((await night()).program_completions).toBe(0)
    db.program_courses[0].is_required = true
    db.program_courses[1].is_required = true
    expect((await night()).program_completions).toBe(0)
    db.user_progress.push(done(EXTRA_LESSON, PUPIL, EXTRA))
    expect((await night()).program_completions).toBe(1)
    expect(emails).toMatchObject([{ to: 'ada@example.com', programName: 'Digital skills' }])
  })

  it('not with a quiz outstanding that was added after the lessons were done: the same rule as the course certificate', async () => {
    db.cohort_members = [place(1)]
    finishLessons()
    db.quiz_attempts = [attempt(LESSONS[0], 65, true)]
    expect((await claim()).code).toBe('quizzes_required')
    expect((await night()).program_completions).toBe(0)
    expect([db.certificates, db.cohort_members[0].completed_at, db.notifications, emails]).toEqual([[], null, [], []])
    db.quiz_attempts.push(attempt(LESSONS[1], 50, true))
    expect((await night()).program_completions).toBe(1)
    expect((await claim()).code).toBe('issued')
  })

  it('a run stops in time for the reminders, and the next ones reach the rest', async () => {
    const { recordFinishedPrograms } = await import('@/lib/cohorts/completions.server')
    db.cohort_members = [place(1), place(2, OTHER)]
    finishCourse()
    finishCourse(OTHER)
    expect(await recordFinishedPrograms(-1)).toEqual({ completed: 0, failed: 0, reached_everybody: false })
    // It may begin anywhere, and goes round.
    expect(await recordFinishedPrograms(10_000, id(1))).toEqual({ completed: 2, failed: 0, reached_everybody: true })
  })

  describe('the email about it', () => {
    beforeEach(() => {
      db.cohort_members = [place(1)]
      finishCourse()
    })

    it('one for a learner in two classes of the program, also when the second comes later', async () => {
      db.cohort_members.push(place(2, PUPIL, { cohort_id: COHORT_B }))
      expect(await night()).toMatchObject({ program_emails_sent: 1 })
      db.cohorts.push({ ...db.cohorts[0], id: id(23) })
      db.cohort_members.push(place(3, PUPIL, { cohort_id: id(23) }))
      expect(await night()).toMatchObject({ program_completions: 1, program_emails_sent: 0 })
      expect([emails.length, db.notifications.length]).toEqual([1, 1])
      expect(db.cohort_members.every((m) => m.completion_emailed_at)).toBe(true)
    })

    it('that was refused is sent the next night, and then no more', async () => {
      mail.up = false
      expect(await night()).toMatchObject({ program_completions: 1, program_emails_sent: 0, program_emails_failed: 1 })
      mail.up = true
      expect(await night()).toMatchObject({ program_completions: 0, program_emails_sent: 1, program_emails_failed: 0 })
      expect((await night()).program_emails_sent).toBe(0)
      expect(emails).toHaveLength(1)
    })

    it('is not sent twice by two runs at once', async () => {
      mail.slow = 30
      await Promise.all([night(), night()])
      expect(emails).toHaveLength(1)
    })

    it('that could not be sent for a week is let go, and a name with no mailbox is not tried again', async () => {
      mail.up = false
      await night()
      db.cohort_members[0].completed_at = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()
      expect((await night()).program_emails_failed).toBe(0)
      db.users[0].email = null
      db.cohort_members[0].completed_at = new Date().toISOString()
      expect(await night()).toMatchObject({ program_emails_sent: 0, program_emails_failed: 0 })
      expect(db.cohort_members[0].completion_emailed_at).toBeTruthy()
    })

    it('waits for the migration, and then goes', async () => {
      migrated = false
      expect(await night()).toMatchObject({ program_completions: 1, program_emails_sent: 0 })
      migrated = true
      expect((await night()).program_emails_sent).toBe(1)
    })
  })

  it('a certificate that is not saved leaves the learner for the next night, and does not stop the others', async () => {
    db.cohort_members = [place(1), place(2, OTHER)]
    finishCourse()
    finishCourse(OTHER)
    let refused = false
    meanwhile = (method, table, body) => {
      if (method === 'POST' && table === 'certificates' && body.user_id === PUPIL && !refused) {
        refused = true
        throw new TypeError('fetch failed')
      }
    }
    expect(await night()).toMatchObject({ program_completions: 1, program_completions_failed: 1 })
    expect(db.cohort_members.map((m) => !!m.completed_at)).toEqual([false, true])
    expect(await night()).toMatchObject({ program_completions: 1, program_completions_failed: 0 })
    expect(db.certificates.map((c) => c.user_id)).toEqual([OTHER, PUPIL])
  })

  it('saved but not recorded: the next night records the certificate there is', async () => {
    db.cohort_members = [place(1)]
    finishCourse()
    broken = new Set(['PATCH cohort_members'])
    expect(await night()).toMatchObject({ program_completions: 0, program_completions_failed: 1 })
    broken = new Set()
    expect((await night()).program_completions).toBe(1)
    expect(db.certificates).toHaveLength(1)
    expect(db.cohort_members[0].completion_certificate_id).toBe(db.certificates[0].id)
  })

  it('two cohorts of one program, or two runs at once: one certificate', async () => {
    db.cohort_members = [place(1), place(2, PUPIL, { cohort_id: COHORT_B })]
    finishCourse()
    await Promise.all([night(), night()])
    expect(db.certificates).toHaveLength(1)
    expect(db.cohort_members.map((m) => m.completion_certificate_id)).toEqual([db.certificates[0].id, db.certificates[0].id])
    expect(db.notifications).toHaveLength(1)
  })

  it('works before the migration has been run', async () => {
    migrated = false
    db.cohort_members = [place(1), place(2, PUPIL, { cohort_id: COHORT_B })]
    finishCourse()
    await night()
    await night()
    expect([db.certificates.length, db.cohort_members.every((m) => m.completed_at)]).toEqual([1, true])
  })

  it('a program that gives no certificate still records who finished, and promises none', async () => {
    db.programs[0].issue_certificate = false
    db.cohort_members = [place(1)]
    finishCourse()
    expect((await night()).program_completions).toBe(1)
    expect(db.certificates).toEqual([])
    expect(db.notifications[0].body).toBe('You finished Digital skills.')
  })

  it('people who have left are not looked at, and a fault in reading records nothing', async () => {
    finishCourse()
    db.cohort_members = [place(1, PUPIL, { status: 'removed' })]
    expect((await night()).program_completions).toBe(0)
    db.cohort_members = [place(1)]
    for (const table of ['user_progress', 'quizzes', 'quiz_attempts', 'program_courses', 'lessons', 'cohort_members']) {
      broken = new Set([table])
      expect([table, (await night()).program_completions_failed]).toEqual([table, 1])
    }
    expect([db.certificates, db.cohort_members[0].completed_at]).toEqual([[], null])
  })
})

describe('the learner’s own programs', () => {
  const mine = async () => (await import('@/lib/cohorts/my-cohorts')).getMyCohortsForUser(PUPIL)

  it('say what the school’s report says', async () => {
    db.cohort_members = [{ id: id(1), cohort_id: COHORT, user_id: PUPIL, status: 'active', joined_at: '2026-10-01' }]
    db.user_progress = [done(LESSONS[2])]
    expect(await mine()).toMatchObject([{ progress: 33, finished: false, completed_courses: 0, total_courses: 1 }])
    finishCourse()
    // A quiz added since is work that is left.
    db.quizzes.push(quiz(4, LESSONS[2], 70))
    expect(await mine()).toMatchObject([{ progress: 67, finished: false, completed_courses: 0 }])
    db.quizzes.pop()
    const [program] = await mine()
    expect(program).toMatchObject({ progress: 100, finished: true, completed_courses: 1, total_courses: 1 })
    expect(program.courses.map((one) => one!.progress)).toEqual([100, 0])
    broken = new Set(['user_progress'])
    await expect(mine()).rejects.toThrow()
  })

  it('stay finished once recorded, whatever is added to the program', async () => {
    db.cohort_members = [{ id: id(1), cohort_id: COHORT, user_id: PUPIL, status: 'active', joined_at: '2026-10-01', completed_at: '2026-12-01' }]
    finishCourse()
    db.program_courses[1].is_required = true
    const [program] = await mine()
    expect(program).toMatchObject({ progress: 100, finished: true, completed_courses: 1, total_courses: 1 })
    expect(program.courses.map((one) => one!.completed)).toEqual([true, false])
  })
})

describe('a note written in two windows', () => {
  const save = async (text: string, seen: Row | null) => {
    const { saveNote } = await import('@/lib/lessons/notes')
    const { supabaseAdmin } = await import('@/lib/supabase-admin')
    const result = await saveNote(supabaseAdmin as never, { userId: PUPIL, lessonId: LESSONS[0], text, seen: seen as never })
    if ('error' in result) throw result.error
    return result
  }
  const stored = () => db.lesson_notes.map((row) => row.notes || row.content)
  const elsewhere = (text: string) => Object.assign(db.lesson_notes[0], { notes: text, updated_at: `elsewhere ${text}` })

  it('is written, and written over by the window that wrote it', async () => {
    const first = await save(' one ', null)
    expect(first).toMatchObject({ merged: false, note: { content: 'one' } })
    const second = await save('two', first.note)
    expect(second.merged).toBe(false)
    expect(stored()).toEqual(['two'])
  })

  it('both begun from nothing: both are kept', async () => {
    await save('from the library', null)
    const late = await save('from class', null)
    expect(late).toMatchObject({ merged: true, note: { content: 'from the library\n\nfrom class' } })
    expect(stored()).toEqual(['from the library\n\nfrom class'])
    // And that window can go on from there.
    expect((await save('tidied', late.note)).merged).toBe(false)
    expect(stored()).toEqual(['tidied'])
  })

  it('both added to the same note: what they started from is not said twice', async () => {
    const { note } = await save('Fractions.', null)
    elsewhere('Fractions. Equal parts.')
    expect((await save('Fractions. Half is 1/2.', note)).note.content).toBe('Fractions. Equal parts.\n\nHalf is 1/2.')
  })

  it('both rewrote it: both texts, whole', async () => {
    const { note } = await save('old', null)
    elsewhere('theirs')
    expect(await save('mine', note)).toMatchObject({ merged: true, note: { content: 'theirs\n\nmine' } })
  })

  it('saved elsewhere with the same words is no conflict', async () => {
    const { note } = await save('old', null)
    elsewhere('old')
    expect(await save('new', note)).toMatchObject({ merged: false, note: { content: 'new' } })
  })

  it('changed between our look and our save, again and again: still nothing is lost', async () => {
    const { note } = await save('old', null)
    let times = 0
    meanwhile = (method, table) => {
      if (method === 'PATCH' && table === 'lesson_notes' && times++ < 2) elsewhere(`theirs ${times}`)
    }
    expect((await save('mine', note)).note.content).toBe('theirs 2\n\nmine')
  })

  it('deleted elsewhere: it is written again', async () => {
    const { note } = await save('old', null)
    db.lesson_notes = []
    expect((await save('mine', note)).note.content).toBe('mine')
  })

  it('a save that fails says so', async () => {
    broken = new Set(['lesson_notes'])
    await expect(save('mine', null)).rejects.toMatchObject({ message: 'timeout' })
  })
})

describe('a pass is of the quiz as it is now', () => {
  it('correcting or adding a question keeps it; another quiz in its place does not', async () => {
    const { isPassOf } = await import('@/lib/quizzes/passes.server')
    const answered = ['a', 'b', 'c'].map((question_id) => ({ question_id, is_correct: true }))
    const quiz = (...ids: string[]) => ({ ids: new Set(ids), changedAt: '2026-06-01T00:00:00Z' })
    const [BEFORE, AFTER] = ['2026-05-01T00:00:00Z', '2026-07-01T00:00:00Z']
    expect(isPassOf(quiz('a', 'b', 'c'), answered, BEFORE)).toBe(true)
    expect(isPassOf(quiz('a', 'b', 'c', 'd'), answered, BEFORE)).toBe(true)
    expect(isPassOf(quiz('x', 'y', 'z'), answered, AFTER)).toBe(false)
    expect(isPassOf(quiz('a', 'x', 'y', 'z'), answered, AFTER)).toBe(false)
    // Questions that cannot be told apart: it counts if the quiz has not been changed since.
    const nameless = { ids: null, changedAt: '2026-06-01T00:00:00Z' }
    const positional = [{ question_id: 'q-0', is_correct: true }]
    expect([isPassOf(nameless, positional, AFTER), isPassOf(nameless, positional, BEFORE)]).toEqual([true, false])
    expect([isPassOf(quiz('a'), null, AFTER), isPassOf(quiz('a'), [{ is_correct: true }], BEFORE)]).toEqual([true, false])
    expect(isPassOf(undefined, answered, BEFORE)).toBe(true)
  })
})
