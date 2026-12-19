/**
 * The database side of class-list accounts, run against a real Postgres (in
 * memory). It loads the sign-up gate exactly as the schema snapshot has it,
 * applies the migration file as written, and then creates accounts the way the
 * sign-in service does: the row first, the server's app metadata afterwards.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const snapshot = read('supabase/schema/schema_snapshot.sql')
/** One function's definition, copied out of the schema snapshot. */
function fromSnapshot(name: string): string {
  const match = snapshot.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\(\\)[\\s\\S]*?\\$function\\$\\s*;`))
  if (!match) throw new Error(`${name} is not in the schema snapshot`)
  return match[0]
}

const SCHEMA = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create role supabase_auth_admin nologin;

  create schema auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text unique,
    encrypted_password text,
    raw_app_meta_data jsonb,
    raw_user_meta_data jsonb,
    email_change text default '',
    last_sign_in_at timestamptz,
    created_at timestamptz default now()
  );
  grant usage on schema auth to supabase_auth_admin;
  grant all on auth.users to supabase_auth_admin;

  create type public.user_role as enum ('learner', 'instructor', 'admin');
  create type public.user_status as enum ('active', 'suspended');
  create type public.sponsorship_type as enum ('institution_sponsored', 'self_paid', 'donor_sponsored', 'scholarship');
  create type public.cohort_member_status as enum ('pending_approval', 'invited', 'active', 'completed', 'removed', 'withdrawn');

  create table public.users (
    id uuid primary key references auth.users (id),
    email text,
    full_name text,
    role user_role not null default 'learner',
    bio text,
    profile_image_url text,
    avatar_url text,
    phone text,
    is_super_admin boolean not null default false,
    status user_status not null default 'active',
    preferred_language text,
    created_at timestamptz,
    updated_at timestamptz
  );
  create table public.platform_settings (key text primary key, value jsonb);
  create table public.institutions (id uuid primary key default gen_random_uuid(), name text, slug text, status text);
  create table public.programs (id uuid primary key default gen_random_uuid(), institution_id uuid references public.institutions (id));
  create table public.cohorts (
    id uuid primary key default gen_random_uuid(),
    program_id uuid references public.programs (id),
    seat_limit integer,
    status text default 'active'
  );
  create table public.cohort_invites (token text, cohort_id uuid, status text, expires_at timestamptz, max_uses integer, use_count integer default 0);
  create table public.institution_invites (token text, institution_id uuid, status text, expires_at timestamptz, max_uses integer, use_count integer default 0);
  create table public.cohort_members (
    id uuid primary key default gen_random_uuid(),
    cohort_id uuid not null references public.cohorts (id),
    user_id uuid not null references public.users (id) on delete cascade,
    status cohort_member_status not null default 'invited',
    sponsorship sponsorship_type not null default 'institution_sponsored',
    invited_by uuid,
    joined_at timestamptz,
    unique (cohort_id, user_id)
  );
  insert into public.platform_settings (key, value) values ('public_signup_enabled', 'false');
`

const TRIGGERS = `
  create trigger on_auth_user_signup_gate before insert on auth.users for each row execute function enforce_signup_gate();
  create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();
`

let db: PGlite
let school: { institution: string; cohort: string; small: string; other: string; otherCohort: string }
let staff: string

const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await db.query<T>(sql, params)).rows[0]

/**
 * Create an account the way the sign-in service's admin API does, as its own
 * database role: insert the row with only the provider in its app metadata,
 * then write the caller's app metadata in the same transaction.
 */
async function adminCreate(email: string, appMetadata: object = {}, userMetadata: object = {}): Promise<string> {
  await db.exec('begin; set local role supabase_auth_admin;')
  try {
    const row = await one<{ id: string }>(
      `insert into auth.users (email, raw_app_meta_data, raw_user_meta_data)
       values ($1, '{"provider":"email","providers":["email"]}'::jsonb, $2::jsonb) returning id`,
      [email, JSON.stringify(userMetadata)]
    )
    await db.query(`update auth.users set raw_app_meta_data = raw_app_meta_data || $2::jsonb where id = $1`, [
      row.id,
      JSON.stringify(appMetadata),
    ])
    await db.exec('commit;')
    return row.id
  } catch (error) {
    await db.exec('rollback;')
    throw error
  }
}

const pass = (email: string, purpose: string, lifetime = '2 minutes') =>
  db.query(
    `insert into public.signup_passes (email, purpose, expires_at) values ($1, $2, now() + $3::interval)
     on conflict (email) do update set purpose = excluded.purpose, expires_at = excluded.expires_at`,
    [email, purpose, lifetime]
  )

const publicSignup = (open: boolean) =>
  db.query(`update public.platform_settings set value = $1::jsonb where key = 'public_signup_enabled'`, [String(open)])

/** A class account, made properly: pass, then the account. */
async function classAccount(email: string, name = 'Amina Bello'): Promise<string> {
  await pass(email, 'class_account')
  return adminCreate(email, { provisioned_by: 'server', class_account: true }, { full_name: name })
}

const enroll = async (
  userId: string,
  options: { cohort?: string; institution?: string; key?: string; name?: string; allowSameName?: boolean } = {}
) =>
  (
    await one<{ result: string }>(
      `select public.enroll_class_account($1, $2, $3, $4, $5, $6, $7, null) as result`,
      [
        userId,
        options.cohort ?? school.cohort,
        options.institution ?? school.institution,
        options.key ?? crypto.randomUUID(),
        options.name ?? `name-${userId}`,
        options.allowSameName ?? false,
        staff,
      ]
    )
  ).result

let counter = 0
const fresh = (name = 'pupil') => `${name}${++counter}@gss-wuse.class.sabitek.app`

beforeAll(async () => {
  db = new PGlite()
  await db.exec(SCHEMA)
  // The functions as they are in production today.
  await db.exec(fromSnapshot('enforce_signup_gate'))
  await db.exec(fromSnapshot('handle_new_user'))
  await db.exec(TRIGGERS)
}, 60_000)

describe('before the migration', () => {
  it('the gate refuses an account the server makes, because the server mark is not on the row yet', async () => {
    // This is what breaks team-invite registration and organisation approval today.
    await expect(adminCreate('staff@example.org', { provisioned_by: 'server' }, { full_name: 'New Staff' })).rejects.toThrow(
      /Sign up is by invite only/
    )
    // Only a row that already carries the mark gets through, and the sign-in service never sends one.
    await db.query(
      `insert into auth.users (email, raw_app_meta_data) values ('direct@example.org', '{"provisioned_by":"server"}'::jsonb)`
    )
    await db.query(`delete from public.users where email = 'direct@example.org'`)
    await db.query(`delete from auth.users where email = 'direct@example.org'`)
  })
})

describe('after the migration', () => {
  beforeAll(async () => {
    await db.exec(read('supabase/migrations/20261219_class_accounts.sql'))

    const institution = await one<{ id: string }>(
      `insert into public.institutions (name, slug, status) values ('GSS Wuse', 'gss-wuse', 'approved') returning id`
    )
    const other = await one<{ id: string }>(
      `insert into public.institutions (name, slug, status) values ('Other School', 'other', 'approved') returning id`
    )
    const program = await one<{ id: string }>(`insert into public.programs (institution_id) values ($1) returning id`, [
      institution.id,
    ])
    const otherProgram = await one<{ id: string }>(`insert into public.programs (institution_id) values ($1) returning id`, [
      other.id,
    ])
    const cohort = await one<{ id: string }>(`insert into public.cohorts (program_id) values ($1) returning id`, [program.id])
    const small = await one<{ id: string }>(`insert into public.cohorts (program_id, seat_limit) values ($1, 2) returning id`, [
      program.id,
    ])
    const otherCohort = await one<{ id: string }>(`insert into public.cohorts (program_id) values ($1) returning id`, [
      otherProgram.id,
    ])
    school = { institution: institution.id, cohort: cohort.id, small: small.id, other: other.id, otherCohort: otherCohort.id }

    await pass('head@gss-wuse.example', 'team_invite')
    staff = await adminCreate('head@gss-wuse.example', { provisioned_by: 'server' }, { full_name: 'Head Teacher' })
  })

  describe('accounts the server makes', () => {
    it('a pass lets exactly one account through, for exactly that address', async () => {
      await pass('new.staff@example.org', 'team_invite')
      const id = await adminCreate('new.staff@example.org', { provisioned_by: 'server' }, { full_name: 'New Staff' })
      const profile = await one(`select email, full_name, role::text from public.users where id = $1`, [id])
      expect(profile).toEqual({ email: 'new.staff@example.org', full_name: 'New Staff', role: 'learner' })
      // Used up.
      expect((await db.query(`select 1 from public.signup_passes where email = 'new.staff@example.org'`)).rows).toHaveLength(0)
      // It does not cover another address.
      await pass('one@example.org', 'institution_application')
      await expect(adminCreate('two@example.org', { provisioned_by: 'server' })).rejects.toThrow(/Sign up is by invite only/)
    })

    it('a pass is matched whatever the capitals in the address the sign-in service stores', async () => {
      await pass('mixed.case@example.org', 'team_invite')
      await adminCreate('Mixed.Case@Example.org', { provisioned_by: 'server' })
    })

    it('a pass that has run out is refused', async () => {
      await pass('late@example.org', 'team_invite', '-1 second')
      await expect(adminCreate('late@example.org', { provisioned_by: 'server' })).rejects.toThrow(/Sign up is by invite only/)
    })

    it('the server mark alone still opens nothing', async () => {
      await expect(adminCreate('nopass@example.org', { provisioned_by: 'server' })).rejects.toThrow(/Sign up is by invite only/)
    })

    it('a failed creation leaves the pass for the retry', async () => {
      await pass('retry@example.org', 'team_invite')
      await db.exec('begin; set local role supabase_auth_admin;')
      await db.query(`insert into auth.users (email, raw_app_meta_data) values ('retry@example.org', '{}'::jsonb)`)
      await db.exec('rollback;')
      await adminCreate('retry@example.org', { provisioned_by: 'server' })
    })

    it('the public switch and invite links work as before', async () => {
      await expect(adminCreate('closed@example.org')).rejects.toThrow(/Sign up is by invite only/)
      await publicSignup(true)
      await adminCreate('open@example.org')
      await publicSignup(false)

      await db.query(
        `insert into public.cohort_invites (token, cohort_id, status) values ('class-invite-token', $1, 'ACTIVE')`,
        [school.cohort]
      )
      const id = await adminCreate('invited@example.org', {}, { invite_token: 'class-invite-token', role: 'instructor' })
      const profile = await one<{ role: string }>(`select role::text from public.users where id = $1`, [id])
      expect(profile.role).toBe('learner')
      await expect(adminCreate('guess@example.org', {}, { invite_token: 'not-a-token' })).rejects.toThrow(/invite only/)
    })

    it('only the server can write or read a pass', async () => {
      for (const role of ['anon', 'authenticated']) {
        await db.exec(`begin; set local role ${role};`)
        await expect(
          db.query(`insert into public.signup_passes (email, purpose) values ('me@example.org', 'team_invite')`)
        ).rejects.toThrow(/permission denied/)
        await db.exec('rollback;')
        await db.exec(`begin; set local role ${role};`)
        await expect(db.query(`select * from public.signup_passes`)).rejects.toThrow(/permission denied/)
        await db.exec('rollback;')
      }
    })
  })

  describe('school sign-in names are reserved', () => {
    it('a class pass makes a class account, always a learner', async () => {
      const email = fresh('amina.bello')
      await pass(email, 'class_account')
      const id = await adminCreate(
        email,
        { provisioned_by: 'server', class_account: true },
        { full_name: 'Amina Bello', role: 'instructor' }
      )
      const profile = await one(`select full_name, role::text, is_super_admin from public.users where id = $1`, [id])
      expect(profile).toEqual({ full_name: 'Amina Bello', role: 'learner', is_super_admin: false })
    })

    it('nobody else can take a school sign-in name: not with public sign-up open, an invite, or another kind of pass', async () => {
      const reserved = /reserved for school sign-in names/
      await publicSignup(true)
      await expect(adminCreate(fresh('squatter'))).rejects.toThrow(reserved)
      await expect(adminCreate('squatter@class.sabitek.app')).rejects.toThrow(reserved)
      await expect(adminCreate('Squatter@GSS-Wuse.Class.Sabitek.App')).rejects.toThrow(reserved)
      await publicSignup(false)

      await expect(adminCreate(fresh('invited'), {}, { invite_token: 'class-invite-token' })).rejects.toThrow(reserved)

      const email = fresh('wrongpass')
      await pass(email, 'team_invite')
      await expect(adminCreate(email, { provisioned_by: 'server' })).rejects.toThrow(reserved)
    })

    it('the app and the database agree on what a school sign-in name is', async () => {
      const { isClassEmail } = await import('@/lib/class-accounts')
      for (const address of [
        'amina.bello@gss-wuse.class.sabitek.app',
        'Amina.Bello@GSS-Wuse.Class.Sabitek.App',
        'x@class.sabitek.app',
        'x@a.b.class.sabitek.app',
        'x@notclass.sabitek.app',
        'x@class.sabitek.app.example.org',
        'class.sabitek.app@example.org',
        'x@sabitek.app',
        'x@gss_wuse.class.sabitek.app',
        '',
      ]) {
        const inDatabase = await one<{ is: boolean }>('select public.is_class_email($1) as is', [address])
        expect(inDatabase.is, address).toBe(isClassEmail(address))
      }
      expect((await one<{ is: boolean }>('select public.is_class_email(null) as is')).is).toBe(false)
    })

    it('an address that only looks similar is an ordinary address', async () => {
      await publicSignup(true)
      await adminCreate('amina@class.sabitek.app.example.org')
      await adminCreate('class.sabitek.app@example.org')
      await adminCreate('amina@notclass.sabitek.app')
      await publicSignup(false)
    })

    it('a class account cannot change its address or put a new one up for confirmation', async () => {
      const id = await classAccount(fresh('fixed'))
      const frozen = /school sign-in name cannot be changed/
      await db.exec('begin; set local role supabase_auth_admin;')
      await expect(db.query(`update auth.users set email = 'real@example.org' where id = $1`, [id])).rejects.toThrow(frozen)
      await db.exec('rollback;')
      await db.exec('begin; set local role supabase_auth_admin;')
      await expect(db.query(`update auth.users set email_change = 'real@example.org' where id = $1`, [id])).rejects.toThrow(
        frozen
      )
      await db.exec('rollback;')
    })

    it('a class account can still sign in and have its password replaced', async () => {
      const id = await classAccount(fresh('signsin'))
      await db.exec('begin; set local role supabase_auth_admin;')
      await db.query(`update auth.users set last_sign_in_at = now(), encrypted_password = 'new-hash' where id = $1`, [id])
      // The sign-in service sometimes writes every column back, unchanged ones included.
      await db.query(
        `update auth.users set email = email, email_change = email_change, raw_app_meta_data = raw_app_meta_data where id = $1`,
        [id]
      )
      await db.exec('commit;')
    })

    it('an ordinary account cannot move to a school sign-in name, and can still change to an ordinary address', async () => {
      await publicSignup(true)
      const id = await adminCreate('ordinary@example.org')
      await publicSignup(false)
      const reserved = /reserved for school sign-in names/
      for (const column of ['email', 'email_change']) {
        await db.exec('begin; set local role supabase_auth_admin;')
        await expect(
          db.query(`update auth.users set ${column} = 'ordinary@gss-wuse.class.sabitek.app' where id = $1`, [id])
        ).rejects.toThrow(reserved)
        await db.exec('rollback;')
      }
      await db.exec('begin; set local role supabase_auth_admin;')
      await db.query(`update auth.users set email_change = 'moved@example.org' where id = $1`, [id])
      await db.query(`update auth.users set email = 'moved@example.org', email_change = '' where id = $1`, [id])
      await db.exec('commit;')
    })
  })

  describe('putting a class account in its cohort', () => {
    it('enrols the pupil and records where the account came from', async () => {
      const id = await classAccount(fresh('enrolled'))
      const key = crypto.randomUUID()
      expect(await enroll(id, { key, name: 'enrolled pupil' })).toBe('enrolled')
      const member = await one(`select status::text, sponsorship::text, invited_by from public.cohort_members where user_id = $1`, [id])
      expect(member).toEqual({ status: 'active', sponsorship: 'institution_sponsored', invited_by: staff })
      const record = await one(`select institution_id, cohort_id, import_key, name_key, created_by from public.class_accounts where user_id = $1`, [id])
      expect(record).toEqual({
        institution_id: school.institution,
        cohort_id: school.cohort,
        import_key: key,
        name_key: 'enrolled pupil',
        created_by: staff,
      })
    })

    it('the same key again adds nothing', async () => {
      const key = crypto.randomUUID()
      const first = await classAccount(fresh('twice'))
      const second = await classAccount(fresh('twice'))
      expect(await enroll(first, { key })).toBe('enrolled')
      expect(await enroll(second, { key })).toBe('same_key')
      expect((await db.query(`select 1 from public.cohort_members where user_id = $1`, [second])).rows).toHaveLength(0)
      // Also when the second arrives for a different cohort of the school.
      expect(await enroll(second, { key, cohort: school.small })).toBe('same_key')
      expect((await db.query(`select 1 from public.cohort_members where user_id = $1`, [second])).rows).toHaveLength(0)
    })

    it('the same name in the same class is refused unless the teacher says they are different pupils', async () => {
      const first = await classAccount(fresh('chidi'))
      const second = await classAccount(fresh('chidi'))
      expect(await enroll(first, { name: 'chidi okafor' })).toBe('enrolled')
      expect(await enroll(second, { name: 'chidi okafor' })).toBe('same_name')
      expect(await enroll(second, { name: 'chidi okafor', allowSameName: true })).toBe('enrolled')
      // The same name in another class is a different pupil.
      const third = await classAccount(fresh('chidi'))
      expect(await enroll(third, { name: 'chidi okafor', cohort: school.small })).toBe('enrolled')
    })

    it('never goes past the seat limit', async () => {
      // One seat of two was taken in the test above.
      const second = await classAccount(fresh('seat'))
      const third = await classAccount(fresh('seat'))
      expect(await enroll(second, { cohort: school.small })).toBe('enrolled')
      expect(await enroll(third, { cohort: school.small })).toBe('class_full')
      const seats = await one<{ n: number }>(`select count(*)::int as n from public.cohort_members where cohort_id = $1`, [
        school.small,
      ])
      expect(seats.n).toBe(2)
      // A pupil who has left frees the seat.
      await db.query(`update public.cohort_members set status = 'removed' where user_id = $1`, [second])
      expect(await enroll(third, { cohort: school.small })).toBe('enrolled')
    })

    it('refuses a cohort that is not this institution\'s', async () => {
      const id = await classAccount(fresh('wrongschool'))
      expect(await enroll(id, { cohort: school.otherCohort })).toBe('no_cohort')
      expect(await enroll(id, { cohort: crypto.randomUUID() })).toBe('no_cohort')
    })

    it('removing the account\'s profile removes its record and its seat, and then the account can be deleted', async () => {
      const id = await classAccount(fresh('cleanup'))
      expect(await enroll(id)).toBe('enrolled')
      // The profile refers to the account with no cascade, so the account cannot go first.
      await expect(db.query(`delete from auth.users where id = $1`, [id])).rejects.toThrow(/foreign key/)
      await db.query(`delete from public.users where id = $1`, [id])
      await db.query(`delete from auth.users where id = $1`, [id])
      expect((await db.query(`select 1 from public.class_accounts where user_id = $1`, [id])).rows).toHaveLength(0)
      expect((await db.query(`select 1 from public.cohort_members where user_id = $1`, [id])).rows).toHaveLength(0)
    })

    it('signed-out and signed-in visitors cannot enrol anyone, read the records, or use the helper', async () => {
      const id = await classAccount(fresh('private'))
      for (const role of ['anon', 'authenticated']) {
        for (const sql of [
          `select public.enroll_class_account('${id}', '${school.cohort}', '${school.institution}', gen_random_uuid(), 'x', false, '${staff}', null)`,
          `select * from public.class_accounts`,
          `select public.is_class_email('a@b.class.sabitek.app')`,
        ]) {
          await db.exec(`begin; set local role ${role};`)
          await expect(db.query(sql)).rejects.toThrow(/permission denied/)
          await db.exec('rollback;')
        }
      }
      await db.exec('begin; set local role service_role;')
      expect(await enroll(id)).toBe('enrolled')
      await db.exec('commit;')
    })
  })

  describe('undoing it', () => {
    it('the rollback file puts the gate back as it was and removes everything this added', async () => {
      await db.exec(read('supabase/migrations/20261219_class_accounts_rollback.sql'))
      const gate = await one<{ body: string }>(
        `select prosrc as body from pg_proc where proname = 'enforce_signup_gate'`
      )
      expect(gate.body).not.toContain('signup_passes')
      expect(gate.body).toContain(`new.raw_app_meta_data->>'provisioned_by' = 'server'`)
      const left = await db.query(
        `select 1 from pg_class where relname in ('signup_passes', 'class_accounts') and relnamespace = 'public'::regnamespace
         union all select 1 from pg_proc where proname in ('is_class_email', 'protect_class_account_email', 'enroll_class_account')
         union all select 1 from pg_trigger where tgname = 'on_auth_user_class_email'`
      )
      expect(left.rows).toHaveLength(0)
      // And sign-up still works as before.
      await publicSignup(true)
      await adminCreate('after-rollback@example.org')
      await publicSignup(false)
    })
  })
})
