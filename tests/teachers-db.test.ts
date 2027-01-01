/**
 * Publishing, saving and ordering a course, and moving an empty class, in a real
 * Postgres (in memory), with the migration as it is written.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sql = (file: string) => readFileSync(join(__dirname, '..', 'supabase/migrations', file), 'utf8')
const MIGRATION = sql('20270102_teachers.sql')
const ROLLBACK = sql('20270102_teachers_rollback.sql')

const SCHEMA = `
  create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create type course_status as enum ('draft', 'published', 'unpublished', 'archived');
  create type cohort_status as enum ('draft', 'active', 'closed', 'archived');
  create table courses (id uuid primary key, title text, status course_status default 'draft', published_at timestamptz);
  create table modules (id uuid primary key, course_id uuid not null references courses (id), title text, order_index int not null check (order_index >= 1), updated_at timestamptz default now(),
    constraint unique_course_module_order unique (course_id, order_index));
  create table lessons (id uuid primary key, course_id uuid references courses (id), module_id uuid, title varchar(255) not null, content text, content_type varchar(50) default 'text',
    video_url text, youtube_url text, pdf_url text, powerpoint_url text, duration_minutes int, lesson_order int not null, updated_at timestamptz default now());
  create table quizzes (id uuid primary key default gen_random_uuid(), lesson_id uuid references lessons (id), questions jsonb not null default '[]');
  create table programs (id uuid primary key, institution_id uuid);
  create table cohorts (id uuid primary key, program_id uuid not null references programs (id), slug text, status cohort_status not null default 'draft', unique (program_id, slug));
  create table cohort_members (id uuid primary key default gen_random_uuid(), cohort_id uuid references cohorts (id), status text);
  grant all on all tables in schema public to anon, authenticated, service_role;
`
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const COURSE = id(1), OTHER_COURSE = id(2), LESSON = id(10), QUIZ_LESSON = id(11)
const [A, B, C, FOREIGN] = [21, 22, 23, 29].map(id)
const [PROGRAM, SISTER, ELSEWHERE, CLASS] = [30, 31, 32, 40].map(id)

vi.setConfig({ testTimeout: 30_000 })
let db: PGlite
const run = (text: string, values: unknown[] = []) => db.query<Record<string, unknown>>(text, values)
const publish = () => run(`update courses set status = 'published' where id = $1`, [COURSE])
const order = async () =>
  (await run('select id, order_index from modules where course_id = $1 order by order_index', [COURSE])).rows.map((row) => [row.id, row.order_index])
const as = async (role: string, text: string, values: unknown[] = []) => {
  await db.exec(`set role ${role}`)
  try {
    return await run(text, values)
  } finally {
    await db.exec('reset role')
  }
}

beforeEach(async () => {
  db = new PGlite()
  await db.exec(SCHEMA)
  await run('insert into courses (id, title) values ($1, $2), ($3, $4)', [COURSE, 'Biology', OTHER_COURSE, 'Maths'])
  await run('insert into programs values ($1, $4), ($2, $4), ($3, $5)', [PROGRAM, SISTER, ELSEWHERE, id(90), id(91)])
  await run('insert into cohorts (id, program_id, slug) values ($1, $2, $3)', [CLASS, PROGRAM, 'jss-1'])
  // Twice: it may be run again.
  await db.exec(MIGRATION)
  await db.exec(MIGRATION)
}, 60_000)

it('saving a lesson without a change is not a new version', async () => {
  await run('insert into lessons (id, course_id, title, lesson_order) values ($1, $2, $3, 1)', [LESSON, COURSE, 'One'])
  const version = async () => String((await run('select updated_at::text v from lessons where id = $1', [LESSON])).rows[0].v)
  const before = await version()
  await run('update lessons set title = title, updated_at = now() where id = $1', [LESSON])
  expect(await version()).toBe(before)
  await run(`update lessons set title = 'Two', updated_at = now() where id = $1`, [LESSON])
  expect(await version()).not.toBe(before)
})

describe('publishing', () => {
  const lesson = (lessonId: string, type = 'text') =>
    run('insert into lessons (id, course_id, title, content_type, lesson_order) values ($1, $2, $3, $4, 10)', [lessonId, COURSE, type === 'quiz' ? 'Week 1: quiz' : 'Cells', type])
  const quiz = (lessonId: string, questions: string) => run('insert into quizzes (lesson_id, questions) values ($1, $2)', [lessonId, questions])

  it('is refused without a lesson', async () => {
    await expect(publish()).rejects.toThrow('course_has_no_lessons')
    await expect(run(`insert into courses (id, title, status) values ($1, 'New', 'published')`, [id(3)])).rejects.toThrow('course_has_no_lessons')
  })

  it('is refused with a quiz nobody wrote questions for, and names it', async () => {
    await lesson(LESSON)
    await lesson(QUIZ_LESSON, 'quiz')
    await expect(publish()).rejects.toMatchObject({ message: expect.stringContaining('course_has_empty_quiz'), detail: 'Week 1: quiz' })
    await quiz(QUIZ_LESSON, '[]')
    await expect(publish()).rejects.toThrow('course_has_empty_quiz')
    await quiz(QUIZ_LESSON, '[{"id":"q1"}]')
    await publish()
  })

  it('is refused when a quiz was begun for an ordinary lesson and left empty', async () => {
    await lesson(LESSON)
    await quiz(LESSON, '"[]"')
    await expect(publish()).rejects.toThrow('course_has_empty_quiz')
  })

  it('goes through with a lesson, and with questions that are stored as text', async () => {
    await lesson(LESSON)
    await quiz(LESSON, JSON.stringify(JSON.stringify([{ id: 'q1' }])))
    await publish()
    expect((await run('select status from courses where id = $1', [COURSE])).rows[0].status).toBe('published')
  })

  it('a course that is published already stays so, and can be edited', async () => {
    await db.exec(`alter table courses disable trigger courses_check_publish; update courses set status = 'published' where id = '${COURSE}'; alter table courses enable trigger courses_check_publish`)
    await run(`update courses set title = 'Biology 2', status = 'published' where id = $1`, [COURSE])
    await lesson(QUIZ_LESSON, 'quiz')
    await run('update lessons set title = $2 where id = $1', [QUIZ_LESSON, 'Renamed'])
    await run(`update courses set status = 'draft' where id = $1`, [COURSE])
    await expect(publish()).rejects.toThrow('course_has_empty_quiz')
  })
})

describe("a lesson's version", () => {
  const version = async () => (await run('select updated_at::text as at from lessons where id = $1', [LESSON])).rows[0].at
  it('changes with its content, and not with its place in the course', async () => {
    await run('insert into lessons (id, course_id, title, lesson_order) values ($1, $2, $3, 10)', [LESSON, COURSE, 'Cells'])
    const opened = await version()
    await run('update lessons set lesson_order = 20 where id = $1', [LESSON])
    expect(await version()).toBe(opened)
    // Also when the writer says nothing about it, as a tab with the old page would.
    await run('update lessons set content = $2 where id = $1', [LESSON, 'New text'])
    expect(await version()).not.toBe(opened)
    const late = await run('update lessons set content = $2 where id = $1 and updated_at = $3::timestamptz returning id', [LESSON, 'Old tab', opened])
    expect(late.rows).toEqual([])
    expect((await run('select content from lessons where id = $1', [LESSON])).rows[0].content).toBe('New text')
  })
})

describe('the order of modules', () => {
  beforeEach(async () => {
    await run('insert into modules (id, course_id, order_index) values ($1, $4, 1), ($2, $4, 2), ($3, $4, 3)', [A, B, C, COURSE])
    await run('insert into modules (id, course_id, order_index) values ($1, $2, 1)', [FOREIGN, OTHER_COURSE])
  })
  const reorder = (modules: string[], course = COURSE) => run('select reorder_modules($1, $2::uuid[])', [course, modules])

  it('is changed in one step', async () => {
    await reorder([C, A, B])
    expect(await order()).toEqual([[C, 1], [A, 2], [B, 3]])
  })
  it('keeps a module the other tab had not heard of, after the rest', async () => {
    await reorder([C, A])
    expect(await order()).toEqual([[C, 1], [A, 2], [B, 3]])
  })
  it('changes nothing when one of them is from another course', async () => {
    await expect(reorder([C, FOREIGN, A])).rejects.toThrow('module_not_in_course')
    await expect(reorder([A], id(77))).rejects.toThrow('course_not_found')
    expect(await order()).toEqual([[A, 1], [B, 2], [C, 3]])
  })
  it('is for the server only', async () => {
    for (const role of ['anon', 'authenticated']) {
      await expect(as(role, 'select reorder_modules($1, $2::uuid[])', [COURSE, [B, A, C]])).rejects.toThrow('permission denied')
    }
    await as('service_role', 'select reorder_modules($1, $2::uuid[])', [COURSE, [B, A, C]])
    expect((await order())[0]).toEqual([B, 1])
  })
})

describe('the programme of a class', () => {
  const move = (to: string) => as('service_role', 'update cohorts set program_id = $2 where id = $1', [CLASS, to])

  it('can be changed by the server while the class is an empty draft', async () => {
    await move(SISTER)
    expect((await run('select program_id from cohorts')).rows[0].program_id).toBe(SISTER)
  })
  it('not from a browser, as before', async () => {
    await expect(as('authenticated', 'update cohorts set program_id = $2 where id = $1', [CLASS, SISTER])).rejects.toThrow('cannot be moved')
  })
  it('not to another school', async () => {
    await expect(move(ELSEWHERE)).rejects.toThrow('program_of_other_school')
  })
  it('not once somebody is in it, or was, or it has started', async () => {
    await run(`insert into cohort_members (cohort_id, status) values ($1, 'removed')`, [CLASS])
    await expect(move(SISTER)).rejects.toThrow('cohort_not_empty')
    await run('delete from cohort_members')
    await run(`update cohorts set status = 'active'`)
    await expect(move(SISTER)).rejects.toThrow('cohort_not_empty')
    // Everything else about it still can.
    await as('service_role', `update cohorts set status = 'closed', program_id = $2 where id = $1`, [CLASS, PROGRAM])
  })
})

it('the rollback takes all of it away, and can be followed by the migration again', async () => {
  await db.exec(ROLLBACK)
  await publish()
  await run(`update cohorts set status = 'active', program_id = $1`, [SISTER])
  await expect(as('authenticated', 'update cohorts set program_id = $1', [PROGRAM])).rejects.toThrow('cannot be moved')
  expect((await run(`select count(*)::int as n from pg_proc where proname in ('reorder_modules', 'courses_check_publish', 'lessons_mark_revision')`)).rows[0].n).toBe(0)
  await db.exec(MIGRATION)
})
