/**
 * 20270105_grades_and_certificates.sql in a real Postgres (in memory), on the
 * live tables: their columns, constraints and row rules are read from the
 * schema snapshot, so a live rule the file would break breaks it here.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, it } from 'vitest'

const read = (file: string) => readFileSync(join(__dirname, '..', 'supabase', file), 'utf8').replace(/\r\n/g, '\n')
const snapshot = read('schema/schema_snapshot.sql')
const FILE = read('migrations/20270105_grades_and_certificates.sql')
const UNDO = read('migrations/20270105_grades_and_certificates_rollback.sql')

const LIVE = ['users', 'courses', 'lessons', 'programs', 'certificates', 'quiz_attempts', 'quizzes', 'lesson_notes']
const RULED = ['certificates', 'quiz_attempts', 'quizzes', 'lesson_notes']
const every = (pattern: RegExp) => [...snapshot.matchAll(pattern)].map((found) => found[0])

/** The tables as they are live. Links to tables that are not here are left out. */
const liveSchema = () => {
  const named = LIVE.join('|')
  return [
    `create role anon; create role authenticated; create role service_role bypassrls;
     create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
     create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;
     create function uuid_generate_v4() returns uuid language sql as $$ select gen_random_uuid() $$;`,
    ...every(/^create type public\.\w+ as enum \([^]*?\);/gm),
    ...LIVE.flatMap((table) => every(new RegExp(`^create table public\\.${table} \\([^]*?^\\);`, 'gm'))),
    ...every(new RegExp(`^alter table public\\.(?:${named}) add constraint \\w+ (?:PRIMARY KEY|UNIQUE|CHECK)[^]*?;$`, 'gm')),
    ...every(new RegExp(`^alter table public\\.(?:${named}) add constraint \\w+ FOREIGN KEY \\(\\w+\\) REFERENCES (?:${named})\\([^]*?;$`, 'gm')),
    `create function can_manage_lesson_quiz(p_lesson uuid, p_user uuid) returns boolean language sql stable security definer as $$
       select exists (select 1 from public.lessons l join public.courses c on c.id = l.course_id where l.id = p_lesson and c.instructor_id = p_user) $$;`,
    ...every(new RegExp(`^create policy [^;]*? on public\\.(?:${RULED.join('|')}) as [^]*?;$`, 'gm')),
    ...RULED.map((table) => `alter table public.${table} enable row level security;`),
    `grant select on all tables in schema public to anon, authenticated;
     grant all on all tables in schema public to service_role;`,
  ].join('\n')
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [PUPIL, OTHER, TEACHER, COURSE, LESSON, PROGRAM] = [1, 2, 3, 10, 20, 30].map(id)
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

/** A row with something in every column that must have it. */
async function add(table: string, row: Record<string, unknown>) {
  const needed = await run(
    `select column_name, udt_name from information_schema.columns
      where table_schema = 'public' and table_name = $1 and is_nullable = 'NO' and column_default is null`,
    [table]
  )
  const filler = ({ column_name, udt_name }: Record<string, string>) =>
    udt_name === 'uuid' ? TEACHER : udt_name.startsWith('int') ? 1 : column_name
  const full = { ...Object.fromEntries(needed.map((c) => [c.column_name, filler(c)])), ...row }
  const places = Object.keys(full).map((_, i) => `$${i + 1}`)
  await run(`insert into ${table} (${Object.keys(full).join()}) values (${places.join()})`, Object.values(full))
}

beforeEach(async () => {
  pg = new PGlite()
  await pg.exec(liveSchema())
  for (const user of [PUPIL, OTHER, TEACHER]) await add('users', { id: user, email: `${user}@school.test` })
  await add('courses', { id: COURSE, instructor_id: TEACHER, slug: 'maths' })
  await add('lessons', { id: LESSON, course_id: COURSE })
  await add('programs', { id: PROGRAM, slug: 'p' })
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
    await add('quizzes', { lesson_id: LESSON, title: 'Check', questions: [{ question: 'Q', ...KEY }] })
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

  it('with two alike already there, the file stops and changes nothing', async () => {
    await certificate('ONE', { program: PROGRAM })
    await certificate('TWO', { program: PROGRAM })
    await attempt(false, WITH_KEY)
    await expect(pg.exec(FILE)).rejects.toThrow('certificates_one_per_program')
    await pg.exec('rollback')
    expect((await run('select answers from quiz_attempts'))[0].answers).toEqual(WITH_KEY)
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
