/** The smaller pilot migrations in a real Postgres (in memory), as they are written: each runs twice, does its work, and can be undone. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'

const sql = (file: string) => readFileSync(join(__dirname, '..', 'supabase/migrations', file), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, CLASS, OTHER_CLASS, COURSE, LESSON, OTHER_LESSON] = [1, 2, 10, 11, 20, 30, 31].map(id)

let pg: PGlite
const run = (q: string, v: unknown[] = []) => pg.query<Record<string, any>>(q, v).then((r) => r.rows)

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create table users (id uuid primary key); create table courses (id uuid primary key);
    create table lessons (id uuid primary key, course_id uuid, lesson_order int);
    create table quizzes (id uuid primary key default gen_random_uuid(), lesson_id uuid);
    create table quiz_attempts (id uuid primary key default gen_random_uuid(), user_id uuid, lesson_id uuid);
    create table certificates (id uuid primary key default gen_random_uuid(), certificate_number text);
    create table qa_cache (question_hash text);
    create table cohorts (id uuid primary key); create table cohort_members (cohort_id uuid, user_id uuid, status text);
    insert into certificates (certificate_number) values ('ONE'), ('TWO'); insert into qa_cache values ('old'), ('v2:new');
    insert into users values ('${A}'), ('${B}'); insert into courses values ('${COURSE}'); insert into cohorts values ('${CLASS}'), ('${OTHER_CLASS}');
    insert into lessons values ('${LESSON}', '${COURSE}', 1), ('${OTHER_LESSON}', '${COURSE}', 2);
    insert into cohort_members values ('${CLASS}', '${A}', 'active'), ('${CLASS}', '${B}', 'removed'), ('${OTHER_CLASS}', '${A}', 'active');
  `)
  for (const file of ['20270102_lesson_and_quiz.sql', '20270102_privacy.sql', '20270104_todays_lesson.sql']) {
    await pg.exec(sql(file))
    await pg.exec(sql(file))
  }
}, 60_000)

describe('one attempt for one set of answers', () => {
  const hand = (user: string, submission: string | null) =>
    run('insert into quiz_attempts (user_id, lesson_id, submission_id) values ($1, $2, $3)', [user, LESSON, submission])
  it('the same answers once for each pupil, and attempts without an id as often as before', async () => {
    await hand(A, id(90))
    await expect(hand(A, id(90))).rejects.toThrow(/duplicate key/)
    await hand(B, id(90))
    await hand(A, id(91))
    await hand(A, null)
    await hand(A, null)
  })
})

it('every certificate has a secret of its own, and the old shared answers are gone', async () => {
  expect((await run('select count(distinct verify_token)::int n from certificates'))[0].n).toBe(2)
  expect(await run('select question_hash from qa_cache')).toEqual([{ question_hash: 'v2:new' }])
})

describe("today's lesson", () => {
  const opens = async () => (await run('select cohort_id, user_id from cohort_today_opens')).map((row) => row.cohort_id)
  it('counts a pupil of a class that is on it today, once', async () => {
    await run('select note_lesson_opened($1, $2)', [A, LESSON])
    expect(await opens()).toEqual([])
    await run('insert into cohort_today (cohort_id, lesson_id, course_id) values ($1, $2, $3)', [CLASS, LESSON, COURSE])
    await run(`insert into cohort_today (cohort_id, lesson_id, course_id, day) values ($1, $2, $3, current_date - 3)`, [OTHER_CLASS, LESSON, COURSE])
    for (const [who, what] of [[A, LESSON], [A, LESSON], [A, OTHER_LESSON], [B, LESSON]]) await run('select note_lesson_opened($1, $2)', [who, what])
    expect(await opens()).toEqual([CLASS])
  })
  it('is out of reach of a browser', async () => {
    await pg.exec('set role authenticated')
    try {
      await expect(run('select * from cohort_today')).rejects.toThrow(/permission denied/)
      await expect(run('select note_lesson_opened($1, $2)', [A, LESSON])).rejects.toThrow(/permission denied/)
    } finally {
      await pg.exec('reset role')
    }
  })
})

it('all three can be undone, and done again', async () => {
  for (const file of ['20270104_todays_lesson', '20270102_privacy', '20270102_lesson_and_quiz']) {
    await pg.exec(sql(`${file}_rollback.sql`))
    await pg.exec(sql(`${file}.sql`))
  }
})
