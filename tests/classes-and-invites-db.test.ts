/**
 * Places in a class, invites and facilitators' classes, in a real Postgres (in
 * memory), with the migrations as they are written.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, it } from 'vitest'

const sql = (file: string) => readFileSync(join(__dirname, '..', 'supabase/migrations', file), 'utf8')

const SCHEMA = `
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
  grant usage on schema auth, public to anon, authenticated;
  create type user_status as enum ('active', 'suspended'); create type course_status as enum ('draft', 'published');
  create type user_role as enum ('learner', 'instructor');
  create type institution_role as enum ('institution_admin', 'program_manager', 'facilitator', 'viewer', 'instructor');
  create type institution_member_status as enum ('active', 'invited', 'suspended');
  create type institution_status as enum ('pending', 'approved'); create type cohort_status as enum ('draft', 'active', 'closed');
  create type cohort_member_status as enum ('pending_approval', 'invited', 'active', 'completed', 'removed', 'withdrawn');
  create type cohort_enrollment_mode as enum ('invite_only', 'access_code', 'approval_required', 'public');
  create type cohort_invite_status as enum ('ACTIVE', 'REVOKED', 'EXPIRED', 'EXHAUSTED');
  create type sponsorship_type as enum ('institution_sponsored', 'self_paid');
  create table users (id uuid primary key, full_name text, role user_role default 'learner', status user_status default 'active', is_super_admin boolean default false);
  create table institutions (id uuid primary key, name text, slug text, type text, description text, logo_url text, banner_url text, accent_color text, website text, country text, state text, lga text,
    status institution_status default 'approved', verified_at timestamptz, terminology_pack jsonb, created_at timestamptz, updated_at timestamptz, created_by uuid, contact_email text);
  create table institution_members (id uuid primary key default gen_random_uuid(), institution_id uuid references institutions (id) on delete cascade, user_id uuid references users (id) on delete cascade,
    role institution_role, status institution_member_status, invited_by uuid, invited_at timestamptz, accepted_at timestamptz, suspended_at timestamptz, suspended_by uuid, suspension_reason text, unique (institution_id, user_id));
  create table programs (id uuid primary key, institution_id uuid references institutions (id));
  create table cohorts (id uuid primary key default gen_random_uuid(), program_id uuid references programs (id), name text, slug text, description text, enrollment_mode cohort_enrollment_mode default 'invite_only', seat_limit int,
    access_code text, access_code_expires_at timestamptz, access_code_max_uses int, access_code_uses int, start_date date, end_date date, enrollment_start_date date, enrollment_end_date date, status cohort_status default 'active',
    default_sponsorship sponsorship_type, allow_late_enrollment boolean, send_welcome_email boolean, send_reminder_emails boolean, created_by uuid, created_at timestamptz, updated_at timestamptz, code_expires_at timestamptz, code_max_uses int);
  create table cohort_members (id uuid primary key default gen_random_uuid(), cohort_id uuid references cohorts (id), user_id uuid references users (id), status cohort_member_status, sponsorship sponsorship_type, applied_at timestamptz, joined_at timestamptz, invited_by uuid, removed_at timestamptz, removed_by uuid, removal_reason text, withdrawn_at timestamptz, withdrawal_reason text, unique (cohort_id, user_id));
  create table program_courses (program_id uuid, course_id uuid);
  create table courses (id uuid primary key default gen_random_uuid(), title text, status course_status, institution_id uuid, instructor_id uuid);
  create table course_purchases (course_id uuid, user_id uuid, status text); create table course_enrollments (course_id uuid, user_id uuid);
  create table certificates (id uuid primary key default gen_random_uuid(), course_id uuid);
  create table lessons (id uuid primary key, course_id uuid);
  create table lesson_questions (lesson_id uuid, course_id uuid, user_id uuid, question text, answer text, answered_at timestamptz);
  create table cohort_invites (id uuid primary key default gen_random_uuid(), cohort_id uuid, token text unique, status cohort_invite_status default 'ACTIVE', expires_at timestamptz, max_uses int, use_count int default 0 check (max_uses is null or use_count <= max_uses));
  create table institution_invites (id uuid primary key default gen_random_uuid(), institution_id uuid, role institution_role, email text, token text unique, status cohort_invite_status default 'ACTIVE', expires_at timestamptz, max_uses int,
    use_count int default 0 check (max_uses is null or use_count <= max_uses), created_by uuid, created_at timestamptz default now());
  create function can_manage_program(p_user_id uuid, p_program_id uuid) returns boolean language sql stable security definer as $$
    select exists (select 1 from institution_members im join programs p on p.institution_id = im.institution_id where im.user_id = p_user_id and p.id = p_program_id and im.status = 'active' and im.role in ('institution_admin', 'program_manager')) $$;
  create function can_manage_cohort(p_user_id uuid, p_cohort_id uuid) returns boolean language plpgsql security definer as $$ begin return false; end $$;
  create function is_program_member(p_user_id uuid, p_program_id uuid) returns boolean language sql stable security definer as $$
    select exists (select 1 from institution_members im join programs p on p.institution_id = im.institution_id where im.user_id = p_user_id and p.id = p_program_id and im.status = 'active') $$;
  create function is_cohort_member(p_user_id uuid, p_cohort_id uuid) returns boolean language sql stable security definer as $$
    select exists (select 1 from cohort_members where user_id = p_user_id and cohort_id = p_cohort_id and status in ('active', 'completed')) $$;
  create table class_accounts (user_id uuid, institution_id uuid);
  create function is_platform_admin(p_user_id uuid) returns boolean language sql as $$ select false $$;
  create function can_read_course(p_course uuid, p_user uuid) returns boolean language sql as $$ select false $$;
  grant all on all tables in schema public to anon, authenticated;
  alter table cohorts enable row level security; create policy "Program members can view cohorts" on cohorts for select using (is_program_member(auth.uid(), program_id));
  alter table cohort_invites enable row level security; create policy cohort_invites_select_staff on cohort_invites for select using (true);
  create policy "Cohort managers can update cohorts" on cohorts for update using (can_manage_cohort(auth.uid(), id));
  alter table lesson_questions enable row level security; create policy lesson_questions_ask on lesson_questions for insert with check (user_id = auth.uid());
`

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const SCHOOL = id(100), OTHER = id(101), PROGRAM = id(110), CLASS = id(120), CLASS_B = id(121), COURSE = id(130), LESSON = id(131)
const [HEAD, MANAGER, FACI, TEACHER, A, B, C] = [1, 2, 3, 4, 5, 6, 7].map(id)

let pg: PGlite
const run = (q: string, v: unknown[] = []) => pg.query<Record<string, any>>(q, v).then((r) => r.rows)
const as = async (who: string, q: string) => {
  await pg.exec(`set app.uid = '${who}'; set role authenticated`)
  try {
    return await run(q)
  } finally {
    await pg.exec(`reset role; set app.uid = ''`)
  }
}
const place = (user: string, status = 'active', cohort = CLASS) =>
  run('insert into cohort_members (cohort_id, user_id, status) values ($1, $2, $3::cohort_member_status) returning id', [cohort, user, status])
const team = (user: string, role: string, school = SCHOOL) =>
  run(`insert into institution_members (institution_id, user_id, role, status) values ($1, $2, $3::institution_role, 'active')`, [school, user, role])
const claimClass = async (token: string, user: string) => (await run('select claim_cohort_invite($1, $2) r', [token, user]))[0].r
const claimStaff = async (token: string, user: string) => (await run('select claim_staff_invite($1, $2) r', [token, user]))[0].r
const runs = async (user: string, cohort = CLASS) => (await run('select can_manage_cohort($1, $2) r', [user, cohort]))[0].r

beforeEach(async () => {
  pg = new PGlite()
  await pg.exec(SCHEMA)
  await pg.exec(sql('20270101_role_access.sql'))
  await pg.exec(sql('20270103_class_seats.sql'))
  await pg.exec(sql('20270103_classes_and_invites.sql'))
  await pg.exec(sql('20270103_class_seats.sql'))
  await pg.exec(sql('20270103_classes_and_invites.sql'))
  for (const user of [HEAD, MANAGER, FACI, TEACHER, A, B, C]) {
    await run('insert into users (id) values ($1)', [user])
    await run('insert into auth.users values ($1, $2, now())', [user, `p${Number(user.slice(-3))}@school.test`])
  }
  await run(`insert into institutions (id, name) values ($1, 'Hilltop'), ($2, 'Other')`, [SCHOOL, OTHER])
  await run('insert into programs values ($1, $2)', [PROGRAM, SCHOOL])
  await run(`insert into cohorts (id, program_id, name, seat_limit) values ($1, $3, 'JSS 1A', 2), ($2, $3, 'JSS 1B', null)`, [CLASS, CLASS_B, PROGRAM])
  await team(HEAD, 'institution_admin')
  await team(MANAGER, 'program_manager')
  await team(FACI, 'facilitator')
}, 30_000)

describe('a class and its seats', () => {
  it('takes as many as it has seats, counting those who wait', async () => {
    await place(A)
    await place(B, 'pending_approval')
    await expect(place(C)).rejects.toThrow('class_full')
    await run(`update cohort_members set status = 'active' where user_id = $1`, [B])
    await run(`update cohort_members set status = 'removed' where user_id = $1`, [A])
    await place(C)
    await expect(run(`update cohort_members set status = 'active' where user_id = $1`, [A])).rejects.toThrow('class_full')
  })
  it('counts within one batch as well', async () => {
    await expect(
      run(`insert into cohort_members (cohort_id, user_id, status) values ($1, $2, 'active'), ($1, $3, 'active'), ($1, $4, 'active')`, [CLASS, A, B, C])
    ).rejects.toThrow('class_full')
  })
  it('the limit does not go below the pupils who are in', async () => {
    await place(A)
    await place(B, 'invited')
    await expect(run('update cohorts set seat_limit = 1 where id = $1', [CLASS])).rejects.toThrow('seats_taken')
    await run('update cohorts set seat_limit = 5 where id = $1', [CLASS])
    await run('update cohorts set seat_limit = 2 where id = $1', [CLASS])
  })
  it('a pupil with a school sign-in name is put back in their class, or told where they stand', async () => {
    await run('insert into class_accounts values ($1, $2)', [A, SCHOOL])
    const back = async () => (await run(`select add_class_account_to_cohort($1, $2, $3, $4, null) r`, [A, CLASS, SCHOOL, HEAD]))[0].r
    expect([await back(), await back()]).toEqual(['added', 'already_member'])
    await run(`update cohort_members set status = 'removed', removed_at = now()`)
    expect(await back()).toBe('added')
    expect((await run('select status, removed_at from cohort_members'))[0]).toEqual({ status: 'active', removed_at: null })
    await run(`update cohort_members set status = 'completed'`)
    expect(await back()).toBe('completed')
    await run('delete from cohort_members')
    await place(B)
    await place(C)
    expect(await back()).toBe('class_full')
  })
  it('has no limit when none was set', async () => {
    for (const user of [A, B, C]) await place(user, 'active', CLASS_B)
  })
})

describe('a class invite', () => {
  const invite = (max: number | null, cohort = CLASS) => run('insert into cohort_invites (cohort_id, token, max_uses) values ($1, $2, $3)', [cohort, 'invite', max])

  it('for one person admits one person, and the same person twice uses it once', async () => {
    await invite(1)
    expect((await claimClass('invite', A)).result).toBe('joined')
    expect((await claimClass('invite', A)).result).toBe('already_member')
    expect((await claimClass('invite', B)).result).toBe('invite_closed')
    expect((await run('select use_count from cohort_invites'))[0].use_count).toBe(1)
  })
  it('does not fill a class over its seats, and is not used up by trying', async () => {
    await invite(null)
    await claimClass('invite', A)
    await claimClass('invite', B)
    expect((await claimClass('invite', C)).result).toBe('class_full')
    expect((await run('select use_count from cohort_invites'))[0].use_count).toBe(2)
  })
  it('puts a pupil on the waiting list where the class approves its pupils', async () => {
    await run(`update cohorts set enrollment_mode = 'approval_required'`)
    await invite(null)
    const { member } = await claimClass('invite', A)
    expect(member).toMatchObject({ status: 'pending_approval', joined_at: null })
  })
  it('is closed with its class, when it has expired, and when it is unknown', async () => {
    await invite(null)
    await run(`update cohorts set status = 'closed'`)
    expect((await claimClass('invite', A)).result).toBe('class_closed')
    await run(`update cohort_invites set expires_at = now() - interval '1 minute'`)
    expect((await claimClass('invite', A)).result).toBe('invite_closed')
    expect((await claimClass('nothing', A)).result).toBe('not_found')
  })
})

describe('a staff invite', () => {
  const invite = (email: string | null, role = 'instructor') =>
    run('insert into institution_invites (institution_id, role, email, token, max_uses) values ($1, $2::institution_role, $3, $4, 1)', [SCHOOL, role, email, 'staff'])

  it('is for the address it was sent to', async () => {
    await invite('P5@school.test')
    expect((await claimStaff('staff', B)).result).toBe('other_address')
    expect(await claimStaff('staff', A)).toMatchObject({ result: 'joined', role: 'instructor' })
    expect((await run('select role from users where id = $1', [A]))[0].role).toBe('instructor')
    expect((await run('select status, use_count from institution_invites'))[0]).toEqual({ status: 'EXHAUSTED', use_count: 1 })
    expect((await claimStaff('staff', A)).result).toBe('already_member')
  })
  it('without an address is for nobody', async () => {
    await invite(null)
    expect((await claimStaff('staff', A)).result).toBe('invite_closed')
  })
  it('waits until the address is confirmed', async () => {
    await invite('p5@school.test')
    await run('update auth.users set email_confirmed_at = null where id = $1', [A])
    expect((await claimStaff('staff', A)).result).toBe('unconfirmed')
    expect(await run('select 1 from institution_members where user_id = $1', [A])).toEqual([])
  })
  it('does not change what somebody on the team does', async () => {
    await invite('p3@school.test', 'institution_admin')
    expect((await claimStaff('staff', FACI)).result).toBe('on_team')
  })
  it('brings a suspended person back, and is closed for a school that is not approved', async () => {
    await invite('p3@school.test', 'viewer')
    await run(`update institution_members set status = 'suspended' where user_id = $1`, [FACI])
    await run(`update institutions set status = 'pending' where id = $1`, [SCHOOL])
    expect((await claimStaff('staff', FACI)).result).toBe('school_closed')
    await run(`update institutions set status = 'approved' where id = $1`, [SCHOOL])
    expect(await claimStaff('staff', FACI)).toMatchObject({ result: 'joined', role: 'viewer' })
  })
})

describe("a facilitator's classes", () => {
  const give = (user: string, cohort = CLASS) => run('insert into cohort_facilitators (cohort_id, user_id) values ($1, $2)', [cohort, user])

  it('are those they were put on; the managers run them all', async () => {
    expect([await runs(HEAD), await runs(MANAGER), await runs(FACI)]).toEqual([true, true, false])
    await give(FACI)
    expect([await runs(FACI), await runs(FACI, CLASS_B)]).toEqual([true, false])
  })
  it('go to facilitators of that school only', async () => {
    await expect(give(MANAGER)).rejects.toThrow('not_a_facilitator_here')
    await team(A, 'facilitator', OTHER)
    await expect(give(A)).rejects.toThrow('not_a_facilitator_here')
  })
  it('end with the role and do not come back with it', async () => {
    await give(FACI)
    await run(`update institution_members set role = 'viewer' where user_id = $1`, [FACI])
    await run(`update institution_members set role = 'facilitator' where user_id = $1`, [FACI])
    expect(await runs(FACI)).toBe(false)
    await give(FACI)
    await run('delete from institution_members where user_id = $1', [FACI])
    expect(await run('select 1 from cohort_facilitators')).toEqual([])
  })
  it('are the only ones they can read, with their invites', async () => {
    await run(`insert into cohort_invites (cohort_id, token) values ($1, 'one'), ($2, 'two')`, [CLASS, CLASS_B])
    await team(TEACHER, 'instructor')
    await place(A)
    const reads = async (who: string) => [(await as(who, 'select name from cohorts order by name')).length, (await as(who, 'select token from cohort_invites')).length]
    expect([await reads(HEAD), await reads(FACI), await reads(TEACHER), await reads(A)]).toEqual([[2, 2], [0, 0], [0, 0], [1, 0]])
    await give(FACI)
    expect(await reads(FACI)).toEqual([1, 1])
  })
  it('can be worked with but not changed by them', async () => {
    await give(FACI)
    expect(await as(FACI, `update cohorts set seat_limit = 99 where id = '${CLASS}' returning id`)).toEqual([])
    expect(await as(MANAGER, `update cohorts set seat_limit = 99 where id = '${CLASS}' returning id`)).toHaveLength(1)
    await expect(as(FACI, 'select * from cohort_facilitators')).rejects.toThrow(/permission denied/)
  })
  it('the two claim functions are the server\'s only', async () => {
    await expect(as(A, `select claim_cohort_invite('x', '${A}')`)).rejects.toThrow(/permission denied/)
    await expect(as(A, `select claim_staff_invite('x', '${A}')`)).rejects.toThrow(/permission denied/)
  })
})

describe('courses and questions', () => {
  it('files a course under a school only for somebody on its team', async () => {
    const file = (user: string) => run(`insert into courses (title, institution_id, instructor_id) values ('x', $1, $2)`, [SCHOOL, user])
    await expect(file(TEACHER)).rejects.toThrow('cannot be filed')
    await team(TEACHER, 'instructor')
    await file(TEACHER)
    await run(`update courses set title = 'y'`)
  })
  it('takes a question from somebody learning the course, about one of its lessons', async () => {
    await run('insert into lessons values ($1, $2)', [LESSON, COURSE])
    const ask = (user: string, course = COURSE) =>
      as(user, `insert into lesson_questions (lesson_id, course_id, user_id, question) values ('${LESSON}', '${course}', '${user}', 'What is this?')`)
    await expect(ask(A)).rejects.toThrow(/row-level security/)
    await run('insert into course_enrollments values ($1, $2), ($3, $2)', [COURSE, A, OTHER])
    await ask(A)
    await expect(ask(A, OTHER)).rejects.toThrow(/row-level security/)
  })
})

it('can be undone, and done again', async () => {
  await pg.exec(sql('20270103_classes_and_invites_rollback.sql'))
  expect(await runs(FACI)).toBe(true)
  await pg.exec(sql('20270103_class_seats.sql'))
  await pg.exec(sql('20270103_classes_and_invites.sql'))
  expect(await runs(FACI)).toBe(false)
})
