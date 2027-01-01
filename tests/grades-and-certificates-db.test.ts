/**
 * 20270105_grades_and_certificates.sql on the live database in memory: see
 * tests/live-schema.ts. A live rule the file would break breaks it here.
 */
import type { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, it } from 'vitest'
import { liveDatabase, migration } from './live-schema'

const FILE = migration('20270105_grades_and_certificates.sql')
const UNDO = migration('20270105_grades_and_certificates_rollback.sql')

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [PUPIL, OTHER, TEACHER, COURSE, LESSON, PROGRAM, SCHOOL] = [1, 2, 3, 10, 20, 30, 40].map(id)
const KEY = { correct_answer: 2, explanation: 'Because' }
const MARKED = [
  { question_id: 'q1', selected_answer: 0, is_correct: false },
  { question_id: 'q2', selected_answer: 2, is_correct: true },
]
const WITH_KEY = MARKED.map((one) => ({ ...one, ...KEY }))

let pg: PGlite
const run = (q: string, v: unknown[] = []) => pg.query<Record<string, any>>(q, v).then((r) => r.rows)
const as = async (role: string, who: string, q: string, v: unknown[] = []) => {
  await pg.exec(`set app.uid = '${who}'; set role ${role}`)
  try {
    return await run(q, v)
  } finally {
    await pg.exec(`reset role; set app.uid = ''`)
  }
}
const attempt = (passed: boolean, answers: unknown, role = 'service_role') =>
  as(
    role,
    '',
    `insert into quiz_attempts (user_id, lesson_id, course_id, score_percentage, passed, answers) values ($1, $2, $3, 50, $4, $5) returning answers`,
    [PUPIL, LESSON, COURSE, passed, answers]
  ).then((rows) => rows[0].answers)
const certificate = (number: string, more: { program?: string; course?: string; user?: string }) =>
  as(
    'service_role',
    '',
    `insert into certificates (user_id, kind, course_id, program_id, certificate_number, completion_date) values ($1, $2, $3, $4, $5, now())`,
    [more.user ?? PUPIL, more.program ? 'program' : 'course', more.course ?? null, more.program ?? null, number]
  )

beforeEach(async () => {
  pg = await liveDatabase('20270105')
  for (const user of [PUPIL, OTHER, TEACHER]) {
    const email = `${user}@school.test`
    await run(`insert into signup_passes (email, user_id, purpose, expires_at) values ($1, $2, 'institution_application', now() + interval '1 minute')`, [email, user])
    await run('insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)', [user, email, { full_name: 'Somebody' }])
  }
  await run(`insert into courses (id, title, slug, instructor_id) values ($1, 'Maths', 'maths', $2)`, [COURSE, TEACHER])
  await run(`insert into lessons (id, course_id, title, slug, lesson_order, content_type) values ($1, $2, 'One', 'one', 1, 'text')`, [LESSON, COURSE])
  await run(`insert into institutions (id, name, slug, type, contact_email, created_by) values ($1, 'Hilltop', 'hilltop', 'school', 'office@school.test', $2)`, [SCHOOL, TEACHER])
  await run(`insert into programs (id, institution_id, name, slug, created_by) values ($1, $2, 'Science', 'science', $3)`, [PROGRAM, SCHOOL, TEACHER])
}, 60_000)

it('the live tables came with their own rules', async () => {
  const rules = (await run(`select conname from pg_constraint where conrelid = 'certificates'::regclass`)).map((row) => row.conname)
  expect(rules).toEqual(
    expect.arrayContaining(['certificates_user_id_course_id_key', 'certificates_certificate_number_key', 'certificates_kind_target'])
  )
  expect((await run(`select count(*)::int n from pg_policies where tablename = 'quiz_attempts'`))[0].n).toBe(5)
})

describe('answer keys', () => {
  const seenBy = (who: string) =>
    as('authenticated', who, 'select answers from quiz_attempts').then((rows) => rows.map((row) => row.answers))

  it('are gone from old failed attempts and stay in passed ones; what was wrong stays', async () => {
    await attempt(false, WITH_KEY)
    expect(JSON.stringify(await seenBy(PUPIL))).toContain('correct_answer')
    await attempt(true, WITH_KEY)
    await attempt(false, null)
    await attempt(false, { q1: 0 })

    await pg.exec(FILE)
    await pg.exec(FILE)
    const seen = await seenBy(PUPIL)
    expect(seen).toHaveLength(4)
    expect(seen).toEqual(expect.arrayContaining([MARKED, WITH_KEY, null, { q1: 0 }]))
    expect(await seenBy(TEACHER)).toHaveLength(4)
    expect(await seenBy(OTHER)).toEqual([])
  })

  it('are left out of a failed attempt saved by the site as it was before', async () => {
    await pg.exec(FILE)
    expect(await attempt(false, WITH_KEY)).toEqual(MARKED)
    expect(await attempt(false, [])).toEqual([])
    expect(await attempt(true, WITH_KEY)).toEqual(WITH_KEY)
    await expect(attempt(false, WITH_KEY, 'authenticated')).rejects.toThrow('permission denied')
  })

  it('cannot be read from the quiz itself by a pupil', async () => {
    await run(`insert into quizzes (lesson_id, title, questions) values ($1, 'Check', $2)`, [LESSON, JSON.stringify([{ question: 'Q', ...KEY }])])
    expect(await as('authenticated', PUPIL, 'select * from quizzes')).toEqual([])
    expect(await as('anon', '', 'select * from quizzes')).toEqual([])
    expect(await as('authenticated', TEACHER, 'select * from quizzes')).toHaveLength(1)
  })

  it('the function is nobody’s to call', async () => {
    await pg.exec(FILE)
    for (const role of ['anon', 'authenticated']) {
      await expect(as(role, PUPIL, `select without_answer_key('[]')`)).rejects.toThrow('permission denied')
    }
  })
})

describe('a program certificate', () => {
  it('is given once to each learner, next to any number of course certificates', async () => {
    await pg.exec(FILE)
    await certificate('ONE', { program: PROGRAM })
    await expect(certificate('TWO', { program: PROGRAM })).rejects.toThrow('certificates_one_per_program')
    await certificate('THREE', { program: PROGRAM, user: OTHER })
    await certificate('FOUR', { course: COURSE })
    await expect(certificate('FOUR', { course: COURSE, user: OTHER })).rejects.toThrow('certificates_certificate_number_key')
  })

  it('with two alike already there, the last step stops, and the keys are gone all the same', async () => {
    await certificate('ONE', { program: PROGRAM })
    await certificate('TWO', { program: PROGRAM })
    await attempt(false, WITH_KEY)
    await expect(pg.exec(FILE)).rejects.toThrow('certificates_one_per_program')
    await pg.exec('rollback')
    expect((await run('select answers from quiz_attempts'))[0].answers).toEqual(MARKED)
    expect(await run(`select 1 from information_schema.columns where column_name = 'completion_emailed_at'`)).toEqual([])
  })
})

it('can be undone, and run again', async () => {
  await pg.exec(FILE)
  await pg.exec(UNDO)
  expect(await attempt(false, WITH_KEY)).toEqual(WITH_KEY)
  await certificate('ONE', { program: PROGRAM })
  await pg.exec(UNDO)
  await pg.exec(FILE)
  expect(await attempt(false, WITH_KEY)).toEqual(MARKED)
})

it('goes with the points file, whichever is run first', async () => {
  const points = migration('20270105_faster_and_setup.sql')
  for (const file of [FILE, points, FILE]) await pg.exec(file)
  expect(await attempt(false, WITH_KEY)).toEqual(MARKED)
  expect(await attempt(true, WITH_KEY)).toEqual(WITH_KEY)
  expect((await run('select source from xp_events where user_id = $1', [PUPIL])).map((row) => row.source)).toEqual(['quiz_pass'])
})
