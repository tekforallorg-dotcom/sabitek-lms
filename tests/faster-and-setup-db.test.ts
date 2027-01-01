/** 20270105_faster_and_setup.sql, run against the live schema in a real Postgres (in memory). */
import type { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { XP_VALUES } from '@/lib/gamification/xp'
import { liveDatabase, migration } from './live-schema'

vi.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: {} }))

const FILE = '20270105_faster_and_setup.sql'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TEACHER, ADA, BOLA] = [1, 2, 3].map(id)
const [COURSE, OTHER] = [10, 11].map(id)
const [L1, L2, L3] = [20, 21, 22].map(id)
const DAY = '2026-12-01T10:00:00Z'

let pg: PGlite
const run = (q: string, v: unknown[] = []) => pg.query<Record<string, any>>(q, v).then((r) => r.rows)
const call = async (q: string, v: unknown[] = []) => (await run(`select ${q} r`, v))[0].r
const as = async (who: string, q: string, v: unknown[] = []) => {
  await pg.exec(`set app.uid = '${who}'; set role authenticated`)
  try {
    return await run(q, v)
  } finally {
    // After a refusal the rollback that follows each test does it.
    await pg.exec(`reset role; set app.uid = ''`).catch(() => {})
  }
}
const attempt = (user: string, lesson: string, score: number, passed: boolean, at = DAY) =>
  run('insert into quiz_attempts (user_id, lesson_id, course_id, score_percentage, passed, created_at) values ($1, $2, $3, $4, $5, $6)', [user, lesson, COURSE, score, passed, at])
const done = (user: string, lesson: string, at: string | null = DAY) =>
  run('insert into user_progress (user_id, lesson_id, course_id, completed_at) values ($1, $2, $3, $4)', [user, lesson, COURSE, at])
const points = (user: string) =>
  run('select source, points, ref_id, created_at from xp_events where user_id = $1 order by source, ref_id', [user])
const total = async (user: string) => (await points(user)).reduce((sum, p) => sum + p.points, 0)

beforeAll(async () => {
  pg = await liveDatabase(FILE)
  for (const [n, user] of [TEACHER, ADA, BOLA].entries()) {
    await run('insert into signup_passes (email, user_id, purpose, expires_at) values ($1, $2, $3, now() + interval \'1 minute\')', [`p${n}@school.test`, user, 'institution_application'])
    await run('insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)', [user, `p${n}@school.test`, { full_name: `Person ${n}` }])
  }
  await run(`insert into courses (id, title, slug, instructor_id) values ($1, 'Light', 'light', $3), ($2, 'Sound', 'sound', $3)`, [COURSE, OTHER, TEACHER])
  for (const [n, lesson] of [L1, L2, L3].entries()) {
    await run(`insert into lessons (id, course_id, title, slug, lesson_order, content_type) values ($1, $2, $3, $3, $4, 'text')`, [lesson, COURSE, `l${n}`, n + 1])
  }
  await run(`update courses set status = 'published' where id = $1`, [COURSE])
  await run('insert into course_enrollments (user_id, course_id) values ($1, $3), ($2, $3), ($2, $4)', [ADA, BOLA, COURSE, OTHER])
  // The other one of that day is run first.
  await pg.exec(migration('20270105_grades_and_certificates.sql'))
  // What was there before: work with and without its points.
  await done(ADA, L1)
  await done(ADA, L2, null)
  await attempt(ADA, L1, 70, true, '2026-12-02T10:00:00Z')
  await attempt(ADA, L1, 100, true, '2026-12-03T10:00:00Z')
  await attempt(ADA, L1, 100, true, '2026-12-04T10:00:00Z')
  await attempt(ADA, L2, 40, false)
  await done(BOLA, L1)
  await run(`insert into xp_events (user_id, source, points, ref_id, created_at) values ($1, 'lesson_complete', 20, $2, '2026-11-30T10:00:00Z')`, [BOLA, L1])
  await done(BOLA, L3, '2099-01-01T00:00:00Z')
  await pg.exec(migration(FILE))
  await pg.exec(migration(FILE))
}, 60_000)
beforeEach(() => pg.exec('begin'))
afterEach(() => pg.exec('rollback'))

describe('points', () => {
  it('work so far is filled in once, as the old rebuild gave it', async () => {
    expect((await points(ADA)).map((p) => [p.source, p.points, p.ref_id, p.created_at.toISOString()])).toEqual([
      ['lesson_complete', XP_VALUES.lesson_complete, L1, '2026-12-01T10:00:00.000Z'],
      ['quiz_pass', XP_VALUES.quiz_pass, L1, '2026-12-02T10:00:00.000Z'],
      ['quiz_perfect', XP_VALUES.quiz_perfect, L1, '2026-12-03T10:00:00.000Z'],
    ])
    // What was given before stays as it was.
    const [kept, future] = (await points(BOLA)).map((p) => p.created_at)
    expect(kept.toISOString()).toBe('2026-11-30T10:00:00.000Z')
    // Dated 2099 by the browser: counted in this week and no other.
    expect(future.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it('a pupil who marks a lesson done in the browser gets them, once', async () => {
    const mark = `insert into user_progress (user_id, lesson_id, course_id, completed_at) values ($1, $2, $3, $4)
      on conflict (user_id, lesson_id) do update set completed_at = excluded.completed_at`
    const before = await total(ADA)
    await as(ADA, mark, [ADA, L2, COURSE, DAY])
    expect(await total(ADA)).toBe(before + XP_VALUES.lesson_complete)
    await as(ADA, 'delete from user_progress where user_id = $1 and lesson_id = $2', [ADA, L2])
    await as(ADA, mark, [ADA, L2, COURSE, '2026-12-20T10:00:00Z'])
    expect(await total(ADA)).toBe(before + XP_VALUES.lesson_complete)
  })

  it('are dated by the server, whatever date the browser sends', async () => {
    await as(ADA, 'update user_progress set completed_at = $3 where user_id = $1 and lesson_id = $2', [ADA, L2, '2099-01-01T00:00:00Z'])
    const given = (await points(ADA)).find((p) => p.ref_id === L2)!
    expect(Math.abs(given.created_at.getTime() - Date.now())).toBeLessThan(60_000)
  })

  it('opening a lesson, or failing a quiz, gives none', async () => {
    const before = await total(ADA)
    await done(ADA, L3, null)
    await attempt(ADA, L3, 50, false)
    expect(await total(ADA)).toBe(before)
  })

  it('a pass, and full marks later, each count once however often', async () => {
    const before = await total(BOLA)
    for (const score of [80, 100, 100, 90]) await attempt(BOLA, L2, score, true)
    expect(await total(BOLA)).toBe(before + XP_VALUES.quiz_pass + XP_VALUES.quiz_perfect)
  })

  it('the release before this one can still write its own', async () => {
    await attempt(BOLA, L2, 100, true)
    const before = await total(BOLA)
    await run(`insert into xp_events (user_id, source, points, ref_id) values ($1, 'quiz_pass', 30, $2) on conflict (user_id, source, ref_id) do nothing`, [BOLA, L2])
    expect(await total(BOLA)).toBe(before)
  })

  it('a lesson is saved even when its points cannot be', async () => {
    await pg.exec('alter table xp_events add constraint broken check (points < 0) not valid')
    await done(BOLA, L2)
    expect(await run('select 1 from user_progress where user_id = $1 and lesson_id = $2', [BOLA, L2])).toHaveLength(1)
  })

  it('are added up by person since a moment, for some or for all', async () => {
    expect(await call('points_since($1)', ['2026-12-02T00:00:00Z'])).toMatchObject({ [ADA]: 50 })
    expect(await call('points_since($1, $2)', ['2026-11-01T00:00:00Z', [BOLA]])).toEqual({ [BOLA]: 40 })
    expect(await call('points_since($1)', ['2030-01-01T00:00:00Z'])).toEqual({})
  })
})

describe('what an AI request may use', () => {
  const ask = (tokens: number, calls: number | null = 3, budget = 1000, feature = 'lesson_qa') =>
    call('reserve_ai_use($1, $2, $3, $4, $5)', [ADA, feature, tokens, calls, budget])
  const settle = (reservation: string, tokens: number) =>
    call(`settle_ai_use($1, $2, 'lesson_qa', 'm', $3, 0, 0)`, [reservation, ADA, tokens])
  const held = async () => Number((await run('select count(*) n from ai_reservations'))[0].n)

  it('asks made together cannot pass the day’s tokens', async () => {
    expect(await ask(600)).toMatchObject({ ok: true, used: 0 })
    expect(await ask(600)).toMatchObject({ ok: false, reason: 'busy' })
    expect(await ask(400)).toMatchObject({ ok: true })
  })

  it('nor the calls of one feature; another feature has its own', async () => {
    const first = await ask(1)
    await ask(1)
    await ask(1)
    expect(await ask(1)).toMatchObject({ ok: false, reason: 'busy' })
    expect(await ask(1, 3, 1000, 'lesson_summary')).toMatchObject({ ok: true })
    await run('delete from ai_reservations where id = $1', [first.id])
    expect(await ask(1)).toMatchObject({ ok: true })
  })

  it('what was used takes the place of what was set aside, once', async () => {
    const { id: reservation } = await ask(900)
    await settle(reservation, 100)
    await settle(reservation, 100)
    expect(await held()).toBe(0)
    expect(await run('select id, input_tokens from ai_usage')).toEqual([{ id: reservation, input_tokens: 100 }])
    expect(await ask(900)).toMatchObject({ ok: true, used: 1 })
  })

  it('says which limit is used up', async () => {
    for (let i = 0; i < 3; i++) await settle((await ask(10)).id, 10)
    expect(await ask(1)).toEqual({ ok: false, reason: 'feature_limit', used: 3 })
    expect(await ask(971, null)).toEqual({ ok: false, reason: 'daily_budget', used: 30 })
  })

  it('yesterday’s use does not count', async () => {
    await run(`insert into ai_usage (user_id, feature, model, input_tokens, created_at) values ($1, 'lesson_qa', 'm', 990, now() - interval '25 hours')`, [ADA])
    expect(await ask(500)).toMatchObject({ ok: true, used: 0 })
  })

  it('one that is never settled is charged in full, and put right if it is settled late', async () => {
    const { id: reservation } = await ask(900)
    await run(`update ai_reservations set expires_at = now() - interval '1 second'`)
    expect(await ask(200)).toMatchObject({ ok: false, reason: 'daily_budget', used: 900 })
    expect(await held()).toBe(0)
    expect(await run('select id, model, input_tokens from ai_usage')).toEqual([{ id: reservation, model: 'unsettled', input_tokens: 900 }])
    await settle(reservation, 300)
    await settle(reservation, 1)
    expect(await ask(800)).toMatchObject({ ok: false, reason: 'daily_budget', used: 300 })
  })

  it('one that ran out yesterday is charged to yesterday', async () => {
    await ask(900)
    await run(`update ai_reservations set created_at = now() - interval '25 hours', expires_at = now() - interval '24 hours'`)
    expect(await ask(900)).toMatchObject({ ok: true, used: 0 })
  })

  it('reserving and settling take the same lock for a person, before they look or write', async () => {
    const bodies = await run(`select proname, prosrc from pg_proc where proname in ('reserve_ai_use', 'settle_ai_use')`)
    expect(bodies).toHaveLength(2)
    for (const { proname, prosrc } of bodies) {
      const code = prosrc.slice(prosrc.indexOf('begin')).replace(/--.*/g, '')
      expect(code.trim().split(';')[0], proname).toMatch(/perform pg_advisory_xact_lock\(hashtextextended\('ai:' \|\| p_user_id::text, 0\)\)$/)
    }
  })
})

describe('the most popular courses', () => {
  it('are counted here', async () => {
    expect(await call('popular_courses(10)')).toEqual({
      courses_with_enrollments: 2,
      courses: [
        { id: COURSE, title: 'Light', thumbnail: '', enrollments: 2 },
        { id: OTHER, title: 'Sound', thumbnail: '', enrollments: 1 },
      ],
    })
    expect((await call('popular_courses(1)')).courses).toHaveLength(1)
  })
})

describe('who may use it', () => {
  it.each([
    `select points_since(now())`,
    `select popular_courses(1)`,
    `select reserve_ai_use('${ADA}', 'x', 1, 1, 1)`,
    `select settle_ai_use('${ADA}', '${ADA}', 'x', 'm', 1, 1, 1)`,
    `select * from ai_reservations`,
    `insert into xp_events (user_id, source, points, ref_id) values ('${ADA}', 'gift', 999, 'x')`,
  ])('not a signed-in person: %s', async (q) => {
    await expect(as(ADA, q)).rejects.toThrow('permission denied')
  })
  it('the server may', async () => {
    await pg.exec('set role service_role')
    const { id: reservation } = await call(`reserve_ai_use($1, 'x', 1, 1, 10)`, [ADA])
    await call(`settle_ai_use($1, $2, 'x', 'm', 1, 0, 0)`, [reservation, ADA])
    await run('delete from ai_reservations')
    await call('points_since(now())')
    await call('popular_courses(1)')
    await pg.exec('reset role')
  })
})

it('can be undone and done again, and points already given stay', async () => {
  await pg.exec('rollback')
  const before = await total(ADA)
  await pg.exec(migration(FILE.replace('.sql', '_rollback.sql')))
  await done(ADA, L3)
  expect(await total(ADA)).toBe(before)
  await pg.exec(migration(FILE))
  expect(await total(ADA)).toBe(before + XP_VALUES.lesson_complete)
  await pg.exec('begin')
})
