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
  create type public.institution_role as enum ('institution_admin', 'program_manager', 'facilitator', 'viewer', 'instructor');
  create table public.institution_members (
    id uuid primary key default gen_random_uuid(),
    institution_id uuid not null references public.institutions (id),
    user_id uuid not null references public.users (id) on delete cascade,
    role institution_role not null,
    status text not null default 'active'
  );
  create table public.cohort_members (
    id uuid primary key default gen_random_uuid(),
    cohort_id uuid not null references public.cohorts (id),
    user_id uuid not null references public.users (id) on delete cascade,
    status cohort_member_status not null default 'invited',
    sponsorship sponsorship_type not null default 'institution_sponsored',
    invited_by uuid,
    joined_at timestamptz,
    removed_at timestamptz,
    removed_by uuid,
    removal_reason text,
    withdrawn_at timestamptz,
    withdrawal_reason text,
    unique (cohort_id, user_id)
  );
  insert into public.platform_settings (key, value) values ('public_signup_enabled', 'false');
`

const TRIGGERS = `
  create trigger on_auth_user_signup_gate before insert on auth.users for each row execute function enforce_signup_gate();
  create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();
`

let db: PGlite
let school: { institution: string; cohort: string; small: string; small2: string; other: string; otherCohort: string }
let staff: string

const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await db.query<T>(sql, params)).rows[0]

/**
 * Create an account the way the sign-in service's admin API does, as its own
 * database role: insert the row with only the provider in its app metadata,
 * then write the caller's app metadata in the same transaction.
 */
async function adminCreate(
  email: string,
  appMetadata: object = {},
  userMetadata: object = {},
  id: string = crypto.randomUUID()
): Promise<string> {
  await db.exec('begin; set local role supabase_auth_admin;')
  try {
    const row = await one<{ id: string }>(
      `insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
       values ($1, $2, '{"provider":"email","providers":["email"]}'::jsonb, $3::jsonb) returning id`,
      [id, email, JSON.stringify(userMetadata)]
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

/**
 * Write a pass as the server does: with the service role, for an address and the id the account will have.
 * Returns that id, to hand to adminCreate.
 */
async function pass(email: string, purpose: string, lifetime = '2 minutes'): Promise<string> {
  const id = crypto.randomUUID()
  await db.exec('begin; set local role service_role;')
  try {
    await db.query(
      `insert into public.signup_passes (email, user_id, purpose, expires_at) values ($1, $2, $3, now() + $4::interval)`,
      [email, id, purpose, lifetime]
    )
    await db.exec('commit;')
  } catch (error) {
    await db.exec('rollback;')
    throw error
  }
  return id
}

const publicSignup = (open: boolean) =>
  db.query(`update public.platform_settings set value = $1::jsonb where key = 'public_signup_enabled'`, [String(open)])

/** A class account, made properly: pass, then the account. */
async function classAccount(email: string, name = 'Amina Bello'): Promise<string> {
  const id = await pass(email, 'class_account')
  return adminCreate(email, { provisioned_by: 'server', class_account: true }, { full_name: name }, id)
}

const enroll = async (
  userId: string,
  options: {
    cohort?: string
    institution?: string
    key?: string
    name?: string
    /** "They are different pupils", and the mark of the people of that name the teacher was shown. */
    sameNameSeen?: string | null
    /** The attempt the starting password counts as. */
    attempt?: string | null
  } = {}
) =>
  (
    await one<{ result: string }>(
      `select public.enroll_class_account($1, $2, $3, $4, $5, $6::text, $7, null, $8::uuid) as result`,
      [
        userId,
        options.cohort ?? school.cohort,
        options.institution ?? school.institution,
        options.key ?? crypto.randomUUID(),
        options.name ?? `name-${userId}`,
        options.sameNameSeen ?? null,
        staff,
        options.attempt ?? null,
      ]
    )
  ).result

const ROUND_TRIP_ATTEMPT = '22222222-2222-4222-8222-222222222222'
/** When that attempt began, as the database had it BEFORE the migration was undone. */
let roundTripBegan = ''
/** The turn (generation) a request under that attempt was given BEFORE the migration was undone. */
let roundTripGranted = 0
/** The people of a name a teacher adding it to a class is shown: how many, who, and the mark that stands for exactly them. */
const sameName = async (name: string, cohort = school.cohort, institution = school.institution) =>
  (await one<{ r: { count: number; mark: string; ids: string[] } }>(`select public.class_same_name($1, $2, $3) as r`, [institution, cohort, name])).r

/**
 * begin_class_password_attempt as a number, the way these tests read it: 0 when
 * the request was granted (its generation is kept in `granted`), the seconds to
 * wait otherwise, -1 when the account has no class record.
 */
let granted = 0
const beginAttempt = async (user: string, attempt: string): Promise<number> => {
  const { r } = await one<{ r: { wait?: number; generation?: number; missing?: boolean } }>(
    `select public.begin_class_password_attempt($1, $2, 75) as r`,
    [user, attempt]
  )
  if (r.missing) return -1
  if (typeof r.wait === 'number') return r.wait
  granted = r.generation as number
  return 0
}
/** confirm_class_password_attempt, for the request with this generation (the last one granted, unless said). */
const confirmAttempt = async (user: string, attempt: string, generation = granted) =>
  (await one<{ result: number | null }>(`select public.confirm_class_password_attempt($1, $2, $3) as result`, [user, attempt, generation])).result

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
    // A third class of the school, with room.
    const small2 = await one<{ id: string }>(`insert into public.cohorts (program_id) values ($1) returning id`, [program.id])
    school = { institution: institution.id, cohort: cohort.id, small: small.id, small2: small2.id, other: other.id, otherCohort: otherCohort.id }

    const headId = await pass('head@gss-wuse.example', 'institution_application')
    staff = await adminCreate('head@gss-wuse.example', { provisioned_by: 'server' }, { full_name: 'Head Teacher' }, headId)
  })

  describe('accounts the server makes', () => {
    it('a pass lets exactly one account through, for exactly that address and that account id', async () => {
      const id = await pass('new.staff@example.org', 'institution_application')
      expect(await adminCreate('new.staff@example.org', { provisioned_by: 'server' }, { full_name: 'New Staff' }, id)).toBe(id)
      const profile = await one(`select email, full_name, role::text from public.users where id = $1`, [id])
      expect(profile).toEqual({ email: 'new.staff@example.org', full_name: 'New Staff', role: 'learner' })
      // Used up.
      expect((await db.query(`select 1 from public.signup_passes where email = 'new.staff@example.org'`)).rows).toHaveLength(0)
      // It does not cover another address, even with the right id.
      const other = await pass('one@example.org', 'institution_application')
      await expect(adminCreate('two@example.org', { provisioned_by: 'server' }, {}, other)).rejects.toThrow(/Sign up is by invite only/)
    })

    it('someone signing up in the ordinary way at the same moment cannot use the pass: they do not choose the account id', async () => {
      const id = await pass('raced@example.org', 'institution_application')
      // An ordinary sign-up for the same address arrives first. The sign-in service gives it an id of its own.
      await expect(adminCreate('raced@example.org', {}, { role: 'instructor' })).rejects.toThrow(/Sign up is by invite only/)
      // The pass is still there for the server's own request.
      expect(await adminCreate('raced@example.org', { provisioned_by: 'server' }, {}, id)).toBe(id)
    })

    it('a pass is matched whatever the capitals in the address the sign-in service stores', async () => {
      const id = await pass('mixed.case@example.org', 'institution_application')
      await adminCreate('Mixed.Case@Example.org', { provisioned_by: 'server' }, {}, id)
    })

    it('a pass that has run out is refused, and is cleared away the next time an account is made', async () => {
      const id = await pass('late@example.org', 'institution_application', '-1 second')
      await expect(adminCreate('late@example.org', { provisioned_by: 'server' }, {}, id)).rejects.toThrow(/Sign up is by invite only/)
      const good = await pass('ontime@example.org', 'institution_application')
      await adminCreate('ontime@example.org', { provisioned_by: 'server' }, {}, good)
      expect((await db.query(`select 1 from public.signup_passes where user_id = $1`, [id])).rows).toHaveLength(0)
    })

    it('two requests for the same address each hold their own pass: the second does not undo the first', async () => {
      const first = await pass('same.name@example.org', 'institution_application')
      const second = await pass('same.name@example.org', 'institution_application')
      expect(await adminCreate('same.name@example.org', { provisioned_by: 'server' }, {}, first)).toBe(first)
      // The second request now finds the address taken; its pass is still its own, unused.
      expect((await db.query(`select 1 from public.signup_passes where user_id = $1`, [second])).rows).toHaveLength(1)
    })

    it('the server mark alone still opens nothing', async () => {
      await expect(adminCreate('nopass@example.org', { provisioned_by: 'server' })).rejects.toThrow(/Sign up is by invite only/)
    })

    it('a failed creation leaves the pass for the retry', async () => {
      const id = await pass('retry@example.org', 'institution_application')
      await db.exec('begin; set local role supabase_auth_admin;')
      await db.query(`insert into auth.users (id, email, raw_app_meta_data) values ($1, 'retry@example.org', '{}'::jsonb)`, [id])
      await db.exec('rollback;')
      await adminCreate('retry@example.org', { provisioned_by: 'server' }, {}, id)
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

    it('only the server can write or read a pass, and the server can', async () => {
      for (const role of ['anon', 'authenticated']) {
        await db.exec(`begin; set local role ${role};`)
        await expect(
          db.query(`insert into public.signup_passes (email, user_id, purpose) values ('me@example.org', gen_random_uuid(), 'class_account')`)
        ).rejects.toThrow(/permission denied/)
        await db.exec('rollback;')
        await db.exec(`begin; set local role ${role};`)
        await expect(db.query(`select * from public.signup_passes`)).rejects.toThrow(/permission denied/)
        await db.exec('rollback;')
      }
      // The server's own role: write, read, replace and withdraw a pass, and read the class records.
      await db.exec('begin; set local role service_role;')
      await db.query(`insert into public.signup_passes (email, user_id, purpose) values ('server@example.org', gen_random_uuid(), 'class_account')`)
      await db.query(`insert into public.signup_passes (email, user_id, purpose) values ('server@example.org', gen_random_uuid(), 'class_account')`)
      expect((await db.query(`select 1 from public.signup_passes where email = 'server@example.org'`)).rows).toHaveLength(2)
      await db.query(`delete from public.signup_passes where email = 'server@example.org'`)
      await db.query(`select user_id from public.class_accounts limit 1`)
      await db.exec('commit;')
    })

    it('a pass can only be for a class account or an approved organisation', async () => {
      await expect(
        db.query(`insert into public.signup_passes (email, user_id, purpose) values ('x@example.org', gen_random_uuid(), 'team_invite')`)
      ).rejects.toThrow(/check constraint/)
    })
  })

  describe('school sign-in names are reserved', () => {
    it('a class pass makes a class account, always a learner', async () => {
      const email = fresh('amina.bello')
      const passId = await pass(email, 'class_account')
      const id = await adminCreate(
        email,
        { provisioned_by: 'server', class_account: true },
        { full_name: 'Amina Bello', role: 'instructor' },
        passId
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
      const wrongKind = await pass(email, 'institution_application')
      await expect(adminCreate(email, { provisioned_by: 'server' }, {}, wrongKind)).rejects.toThrow(reserved)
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
      // The teacher was shown one pupil of that name and said this is another.
      const shownOne = await sameName('chidi okafor')
      expect(shownOne.count).toBe(1)
      expect(await enroll(second, { name: 'chidi okafor', sameNameSeen: shownOne.mark })).toBe('enrolled')
      // The same name in ANOTHER class of the school is asked about too: it may be the same pupil,
      // who should keep one account. The teacher is shown both, and says this is a third pupil.
      const third = await classAccount(fresh('chidi'))
      expect(await enroll(third, { name: 'chidi okafor', cohort: school.small })).toBe('same_name')
      expect(await enroll(third, { name: 'chidi okafor', cohort: school.small, sameNameSeen: shownOne.mark })).toBe('same_name')
      const shownTwo = await sameName('chidi okafor', school.small)
      expect(shownTwo.count).toBe(2)
      expect(await enroll(third, { name: 'chidi okafor', cohort: school.small, sameNameSeen: shownTwo.mark })).toBe('enrolled')
    })

    it('the people of a name are counted the same way for the question and for the check: school accounts, and members of this class', async () => {
      const count = async (name: string, cohort = school.cohort, institution = school.institution) => (await sameName(name, cohort, institution)).count
      expect(await count('zara musa')).toBe(0)
      const zara = await classAccount(fresh('zara'), 'Zara Musa')
      expect(await enroll(zara, { name: 'zara musa', cohort: school.small2 })).toBe('enrolled')
      // A class account made in another class of the school counts here: she may be the same pupil.
      expect(await count('zara musa')).toBe(1)
      expect(await count('zara musa', school.small2)).toBe(1)
      // Another school's pupils are another matter.
      expect(await count('zara musa', school.otherCohort, school.other)).toBe(0)
      // Someone in this class under the name with an ordinary account counts too, written how they like.
      await publicSignup(true)
      const member = await adminCreate('zara.own@example.org', {}, { full_name: '  ZARA   Musa ' })
      await publicSignup(false)
      await db.query(`insert into public.cohort_members (cohort_id, user_id, status) values ($1, $2, 'active')`, [school.cohort, member])
      expect(await count('zara musa')).toBe(2)
      // Not in a class they do not belong to, and not once they have left this one.
      expect(await count('zara musa', school.small2)).toBe(1)
      await db.query(`update public.cohort_members set status = 'removed' where user_id = $1`, [member])
      expect(await count('zara musa')).toBe(1)
      // A pupil who is in two classes with one account is one person.
      await db.query(`insert into public.cohort_members (cohort_id, user_id, status) values ($1, $2, 'active')`, [school.cohort, zara])
      expect(await count('zara musa')).toBe(1)
    })

    it('the database compares names the way the app does', async () => {
      const { nameKey } = await import('@/lib/class-accounts')
      for (const name of [
        'Amina Bello',
        '  amina   BELLO ',
        'Jose\u0301 Silva',
        'Jos\u00e9 Silva',
        'Mary O\u2019Neil',
        "Mary O'Neil",
        'Mary\u2011Jane Obi',
        'Mary-Jane Obi',
        '\u00c5ge Holm',
        'No\u00e9',
        '\u1ecc l\u00e1 Ad\u00e9b\u00e1y\u00f2',
        // Spaces as a word processor or a web page writes them, and tabs and line ends.
        'Amina\u00a0Bello',
        'Amina\u202fBello',
        'Amina\u2003\u2009Bello',
        '\ufeffAmina\tBello\r\n',
        // The two letters whose lower case depends on the engine.
        '\u0130brahim Musa',
        'IBRAHIM MUSA',
        '\u039f\u0394\u03a5\u03a3\u03a3\u0395\u03a5\u03a3',
        '\u00c9LODIE N\u2019DIAYE',
      ]) {
        const inDatabase = (await one<{ k: string }>(`select public.class_name_key($1) as k`, [name])).k
        expect(inDatabase, name).toBe(nameKey(name))
      }
      // And they are the names they look like.
      expect(nameKey('Amina\u00a0Bello')).toBe('amina bello')
      expect(nameKey('\u0130brahim Musa')).toBe('ibrahim musa')
    })

    it('a pupil who corrected the spelling of their name is still found, under the old name and the new', async () => {
      // Made from a list that spelt her "Belo"; she has since put her profile right.
      const amina = await classAccount(fresh('belo'), 'Amina Belo')
      expect(await enroll(amina, { name: 'amina belo', cohort: school.small2 })).toBe('enrolled')
      await db.query(`update public.users set full_name = 'Amina  Bello-Musa' where id = $1`, [amina])
      // A teacher adds "Amina Bello-Musa" to another class: she is one of the people to think about.
      expect((await sameName('amina bello-musa')).ids).toEqual([amina])
      // And under the name the list first gave her.
      expect((await sameName('amina belo')).ids).toEqual([amina])
      const another = await classAccount(fresh('bellomusa'), 'Amina Bello-Musa')
      expect(await enroll(another, { name: 'amina bello-musa' })).toBe('same_name')
    })

    it('"a different pupil" is about the PEOPLE shown: as many others is not the same people', async () => {
      // One Ngozi Eze in the class, with her own email account. The teacher is shown her, and says the
      // Ngozi being added is someone else.
      await publicSignup(true)
      const withEmail = await adminCreate('ngozi.own@example.org', {}, { full_name: 'Ngozi Eze' })
      await publicSignup(false)
      await db.query(`insert into public.cohort_members (cohort_id, user_id, status) values ($1, $2, 'active')`, [school.cohort, withEmail])
      const shown = await sameName('ngozi eze')
      expect(shown).toMatchObject({ count: 1, ids: [withEmail] })

      // Before the new account is enrolled, she leaves the class, and another teacher makes a school
      // account for "Ngozi Eze" in another class. Still ONE person of that name, but not the one shown.
      await db.query(`update public.cohort_members set status = 'removed' where user_id = $1`, [withEmail])
      const elsewhere = await classAccount(fresh('ngozi'), 'Ngozi Eze')
      expect(await enroll(elsewhere, { name: 'ngozi eze', cohort: school.small2 })).toBe('enrolled')
      const now = await sameName('ngozi eze')
      expect(now).toMatchObject({ count: 1, ids: [elsewhere] })
      expect(now.mark).not.toBe(shown.mark)

      // The first teacher's confirmation does not cover her: nothing is enrolled, and the teacher is asked again.
      const incoming = await classAccount(fresh('ngozi'), 'Ngozi Eze')
      expect(await enroll(incoming, { name: 'ngozi eze', sameNameSeen: shown.mark })).toBe('same_name')
      expect(await enroll(incoming, { name: 'ngozi eze', sameNameSeen: now.mark })).toBe('enrolled')
    })

    it('"this is the same pupil": the account they have goes into another class of the school, and nothing else changes', async () => {
      const add = async (user: string, cohort: string, institution = school.institution) =>
        (await one<{ result: string }>(`select public.add_class_account_to_cohort($1, $2, $3, $4, null) as result`, [user, cohort, institution, staff])).result
      const pupil = await classAccount(fresh('twoclasses'), 'Two Classes')
      expect(await enroll(pupil, { name: 'two classes', attempt: crypto.randomUUID() })).toBe('enrolled')
      const before = await one(`select password_attempt, password_changes, password_known_change from public.class_accounts where user_id = $1`, [pupil])

      expect(await add(pupil, school.small2)).toBe('added')
      const seats = await db.query<{ cohort_id: string; status: string; invited_by: string }>(
        `select cohort_id, status::text, invited_by from public.cohort_members where user_id = $1 order by cohort_id`,
        [pupil]
      )
      expect(seats.rows.map((row) => row.cohort_id).sort()).toEqual([school.cohort, school.small2].sort())
      expect(seats.rows.every((row) => row.status === 'active')).toBe(true)
      // Still one class record, untouched: the same account, the same password.
      expect(await one(`select password_attempt, password_changes, password_known_change from public.class_accounts where user_id = $1`, [pupil])).toEqual(before)
      // Again: already there. After leaving: the same seat comes back.
      expect(await add(pupil, school.small2)).toBe('already_member')
      await db.query(
        `update public.cohort_members set status = 'removed', removed_at = now(), removed_by = $3, removal_reason = 'left the school' where user_id = $1 and cohort_id = $2`,
        [pupil, school.small2, staff]
      )
      expect(await add(pupil, school.small2)).toBe('added')
      // The same row, active again, with nothing left of the leaving.
      const returned = await db.query(
        `select status::text, removed_at, removed_by, removal_reason, withdrawn_at, withdrawal_reason from public.cohort_members where user_id = $1 and cohort_id = $2`,
        [pupil, school.small2]
      )
      expect(returned.rows).toEqual([{ status: 'active', removed_at: null, removed_by: null, removal_reason: null, withdrawn_at: null, withdrawal_reason: null }])
      // A pupil who has completed the class is not put back in it, and the answer says so: she is
      // not on the class's list of current pupils, so "already a member" would be untrue.
      await db.query(`update public.cohort_members set status = 'completed' where user_id = $1 and cohort_id = $2`, [pupil, school.small2])
      expect(await add(pupil, school.small2)).toBe('completed')
      expect((await one<{ status: string }>(`select status::text from public.cohort_members where user_id = $1 and cohort_id = $2`, [pupil, school.small2])).status).toBe('completed')
      await db.query(`update public.cohort_members set status = 'active' where user_id = $1 and cohort_id = $2`, [pupil, school.small2])

      // Never past the seat limit, never into another school's class, never someone who is not a class pupil of this school.
      const full = (
        await one<{ id: string }>(
          `insert into public.cohorts (program_id, seat_limit) select program_id, 1 from public.cohorts where id = $1 returning id`,
          [school.cohort]
        )
      ).id
      expect(await enroll(await classAccount(fresh('sitter')), { cohort: full })).toBe('enrolled')
      expect(await add(pupil, full)).toBe('class_full')
      expect(await add(pupil, school.otherCohort)).toBe('no_cohort')
      expect(await add(pupil, school.otherCohort, school.other)).toBe('not_class_account')
      expect(await add(staff, school.small2)).toBe('not_class_account')
      for (const role of ['anon', 'authenticated']) {
        for (const sql of [
          `select public.add_class_account_to_cohort('${pupil}', '${school.small2}', '${school.institution}', '${staff}', null)`,
          `select public.class_same_name('${school.institution}', '${school.cohort}', 'x')`,
          `select * from public.class_same_name_people('${school.institution}', '${school.cohort}', 'x')`,
        ]) {
          await db.exec(`begin; set local role ${role};`)
          await expect(db.query(sql)).rejects.toThrow(/permission denied/)
          await db.exec('rollback;')
        }
      }
    })

    it('"they are different pupils" covers the class as it was shown: if another was added since, the teacher is asked again', async () => {
      const first = await classAccount(fresh('amara'))
      const second = await classAccount(fresh('amara'))
      const third = await classAccount(fresh('amara'))
      expect(await enroll(first, { name: 'amara eze' })).toBe('enrolled')
      // Two requests, both confirmed against a class with ONE Amara (the page was reloaded in between).
      const one1 = await sameName('amara eze')
      expect(await enroll(second, { name: 'amara eze', sameNameSeen: one1.mark })).toBe('enrolled')
      // The class has two now. The second confirmation does not stretch to a third.
      expect(await enroll(third, { name: 'amara eze', sameNameSeen: one1.mark })).toBe('same_name')
      expect((await db.query(`select 1 from public.cohort_members where user_id = $1`, [third])).rows).toHaveLength(0)
      // Shown two, and confirmed again: that is a decision about this class.
      expect(await enroll(third, { name: 'amara eze', sameNameSeen: (await sameName('amara eze')).mark })).toBe('enrolled')
      // A number for a name nobody in the class has is no obstacle.
      const other = await classAccount(fresh('solo'))
      expect(await enroll(other, { name: 'solo pupil', sameNameSeen: 'a-mark-for-nobody' })).toBe('enrolled')
    })

    it('the starting password is recorded as an attempt with the enrolment, so nobody can replace it before it is handed over', async () => {
      const pupil = await classAccount(fresh('starting'))
      const starting = crypto.randomUUID()
      expect(await enroll(pupil, { attempt: starting })).toBe('enrolled')
      const record = await one<{ password_attempt: string; password_changes: number; password_known_change: number; recent: boolean }>(
        `select password_attempt, password_changes, password_known_change, password_attempt_at > now() - interval '5 seconds' as recent from public.class_accounts where user_id = $1`,
        [pupil]
      )
      // In hand, and known at revision 0: the account was made with this password a moment ago.
      expect(record).toEqual({ password_attempt: starting, password_changes: 0, password_known_change: 0, recent: true })
      const begin = (attempt: string) => beginAttempt(pupil, attempt)
      // A colleague asks for a new password while the import that made the account is still running.
      expect(await begin(crypto.randomUUID())).toBeGreaterThan(70)
      // An account picked up from an earlier attempt has no attempt: nobody holds its password, nothing to wait for.
      const adopted = await classAccount(fresh('adopted'))
      expect(await enroll(adopted)).toBe('enrolled')
      const none = await one<{ password_attempt: string | null; password_attempt_at: string | null; password_known_change: number | null }>(
        `select password_attempt, password_attempt_at, password_known_change from public.class_accounts where user_id = $1`,
        [adopted]
      )
      expect(none).toEqual({ password_attempt: null, password_attempt_at: null, password_known_change: null })
    })

    it('which password an account is KNOWN to have: a revision the server hands out, lost on any other change', async () => {
      const pupil = await classAccount(fresh('known'))
      expect(await enroll(pupil, { attempt: crypto.randomUUID() })).toBe('enrolled')
      /** The revision the class would name for the pupil: the count of changes, while the password is known at it. */
      const revision = async () =>
        (
          await one<{ r: number | null }>(
            `select case when password_known_change = password_changes then password_changes end as r from public.class_accounts where user_id = $1`,
            [pupil]
          )
        ).r
      const asAuth = async (sql: string) => {
        await db.exec('begin; set local role supabase_auth_admin;')
        await db.query(sql, [pupil])
        await db.exec('commit;')
      }
      const changePassword = (hash: string) => asAuth(`update auth.users set encrypted_password = '${hash}' where id = $1`)
      const later = () => db.query(`update public.class_accounts set password_attempt_at = now() - interval '80 seconds' where user_id = $1`, [pupil])
      const begin = (attempt: string) => beginAttempt(pupil, attempt)
      const confirm = (attempt: string, generation?: number) => confirmAttempt(pupil, attempt, generation)
      expect(await revision()).toBe(0)

      // The sign-in service writes the row without changing the password (a sign-in): nothing changes.
      await asAuth(`update auth.users set last_sign_in_at = now(), encrypted_password = encrypted_password where id = $1`)
      expect(await revision()).toBe(0)

      // A replacement begins, and the sign-in service refuses it: the attempt in hand has changed, but
      // the password has not. The teacher's slip with the starting password is still good.
      await later()
      const failed = crypto.randomUUID()
      expect(await begin(failed)).toBe(0)
      expect(await revision()).toBe(0)
      // An attempt whose password was never set cannot claim anything.
      expect(await confirm(failed)).toBeNull()
      expect(await revision()).toBe(0)

      // A replacement that goes through: the password changes (it is unknown from that moment), and
      // then the server says so and is given the new revision.
      await later()
      const replaced = crypto.randomUUID()
      expect(await begin(replaced)).toBe(0)
      await changePassword('hash-of-replacement')
      expect(await revision()).toBeNull()
      expect(await confirm(replaced)).toBe(1)
      expect(await revision()).toBe(1)
      // An attempt that is not the one in hand cannot claim the account; nor can the same one twice
      // change what is known.
      expect(await confirm(failed)).toBeNull()
      expect(await revision()).toBe(1)

      // The pupil changes their own password from their profile: no slip is good any more.
      await changePassword('hash-the-pupil-chose')
      expect(await revision()).toBeNull()

      // THE PUPIL CHANGES THEIR PASSWORD IN THE SAME MOMENT AS A TEACHER'S REPLACEMENT. The sign-in
      // service takes the teacher's change, then the pupil's, and only then does the server ask to
      // confirm. Two changes since the attempt began, not one: nothing is confirmed, however often
      // the class is loaded afterwards.
      await later()
      const crossed = crypto.randomUUID()
      expect(await begin(crossed)).toBe(0)
      await changePassword('hash-of-the-teachers-replacement')
      await changePassword('hash-the-pupil-chose-at-that-moment')
      expect(await confirm(crossed)).toBeNull()
      expect(await revision()).toBeNull()
      // The other order (the pupil's change first, then the teacher's) is two changes as well.
      await later()
      const crossedAgain = crypto.randomUUID()
      expect(await begin(crossedAgain)).toBe(0)
      await changePassword('hash-the-pupil-chose-first')
      await changePassword('hash-of-the-teachers-replacement-after')
      expect(await confirm(crossedAgain)).toBeNull()
      expect(await revision()).toBeNull()

      // A lost answer, asked again under the same attempt while the first request is still running.
      // Each request is given a generation of its own, and only the LATEST request to have begun may
      // confirm, and only for exactly one change since it began.
      await later()
      const same = crypto.randomUUID()
      expect(await begin(same)).toBe(0) // the first request begins
      const firstRequest = granted
      await changePassword('hash-of-same-attempt') // the first request's change
      expect(await begin(same)).toBe(0) // the retry begins (the same attempt may ask again)
      const retry = granted
      expect(retry).toBe(firstRequest + 1)
      expect(await confirm(same, firstRequest)).toBeNull() // the first request is no longer the latest
      await changePassword('hash-of-same-attempt-again') // the retry sets the same password
      const settled = await confirm(same, retry) // the retry: the latest, and exactly one change since it began
      expect(settled).toBe((await one<{ n: number }>(`select password_changes as n from public.class_accounts where user_id = $1`, [pupil])).n)
      expect(await revision()).toBe(settled)

      // THE CASE THAT NEEDS THE GENERATION. The retry begins and sets the teacher's password; the
      // delayed first request then begins too; the pupil changes their password; and only then does
      // the retry ask to confirm. Counting changes alone would let it (one change since the LAST
      // begin), and the class would name the teacher's password as the one the pupil has. It is the
      // pupil's. The retry is not the latest request, so nothing is confirmed.
      await later()
      const raced = crypto.randomUUID()
      expect(await begin(raced)).toBe(0) // the retry begins
      const racedRetry = granted
      await changePassword('hash-of-the-teachers-password') // the retry's change
      expect(await begin(raced)).toBe(0) // the delayed first request begins
      const racedFirst = granted
      await changePassword('hash-the-pupil-chose-just-then') // the pupil's own change
      expect(await confirm(raced, racedRetry)).toBeNull()
      expect(await revision()).toBeNull()
      // The delayed request sets the teacher's password again and asks: two changes since it began.
      await changePassword('hash-of-the-teachers-password-again')
      expect(await confirm(raced, racedFirst)).toBeNull()
      expect(await revision()).toBeNull()
      // The page asks once more under the same attempt, with nothing else going on: settled.
      expect(await begin(raced)).toBe(0)
      await changePassword('hash-of-the-teachers-password-once-more')
      expect(await confirm(raced)).toBe((await one<{ n: number }>(`select password_changes as n from public.class_accounts where user_id = $1`, [pupil])).n)
      const afterRace = await revision()
      expect(afterRace).not.toBeNull()

      // Only the server may say an attempt went through, and it can.
      for (const role of ['anon', 'authenticated']) {
        await db.exec(`begin; set local role ${role};`)
        await expect(db.query(`select public.confirm_class_password_attempt('${pupil}', gen_random_uuid(), 1)`)).rejects.toThrow(/permission denied/)
        await db.exec('rollback;')
      }
      await later()
      const asServer = crypto.randomUUID()
      await db.exec('begin; set local role service_role;')
      expect(await begin(asServer)).toBe(0)
      await db.exec('commit;')
      await changePassword('hash-set-by-the-server')
      await db.exec('begin; set local role service_role;')
      expect(await confirm(asServer)).toBe(Number(afterRace) + 1)
      await db.exec('commit;')

      // Someone who is not a class pupil changing their password touches nothing and is not held up.
      await db.exec('begin; set local role supabase_auth_admin;')
      await db.query(`update auth.users set encrypted_password = 'staff-hash' where id = $1`, [staff])
      await db.exec('commit;')
    })

    it('never goes past the seat limit', async () => {
      // A class of its own with two seats, so this does not lean on what other tests left behind.
      const two = (
        await one<{ id: string }>(
          `insert into public.cohorts (program_id, seat_limit) select program_id, 2 from public.cohorts where id = $1 returning id`,
          [school.cohort]
        )
      ).id
      const first = await classAccount(fresh('seat'))
      const second = await classAccount(fresh('seat'))
      const third = await classAccount(fresh('seat'))
      expect(await enroll(first, { cohort: two })).toBe('enrolled')
      expect(await enroll(second, { cohort: two })).toBe('enrolled')
      expect(await enroll(third, { cohort: two })).toBe('class_full')
      const seats = await one<{ n: number }>(`select count(*)::int as n from public.cohort_members where cohort_id = $1`, [two])
      expect(seats.n).toBe(2)
      // A pupil who has left frees the seat.
      await db.query(`update public.cohort_members set status = 'removed' where user_id = $1`, [second])
      expect(await enroll(third, { cohort: two })).toBe('enrolled')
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

    it('a class account can never be given a staff role, whichever way the row is written', async () => {
      const pupil = await classAccount(fresh('nostaff'))
      expect(await enroll(pupil)).toBe('enrolled')
      const refused = /cannot be given a staff role/
      await expect(
        db.query(`insert into public.institution_members (institution_id, user_id, role) values ($1, $2, 'institution_admin')`, [school.other, pupil])
      ).rejects.toThrow(refused)
      // Moving an existing staff row onto the pupil is refused too.
      const row = await one<{ id: string }>(
        `insert into public.institution_members (institution_id, user_id, role) values ($1, $2, 'facilitator') returning id`,
        [school.institution, staff]
      )
      await expect(db.query(`update public.institution_members set user_id = $1 where id = $2`, [pupil, row.id])).rejects.toThrow(refused)
      // An account under a school sign-in name whose class record is not written yet (it has just been made).
      const unrecorded = await classAccount(fresh('justmade'))
      await expect(
        db.query(`insert into public.institution_members (institution_id, user_id, role) values ($1, $2, 'viewer')`, [school.institution, unrecorded])
      ).rejects.toThrow(refused)
      // Ordinary staff rows are untouched by the rule.
      await db.query(`update public.institution_members set role = 'program_manager' where id = $1`, [row.id])
      await db.query(`delete from public.institution_members where id = $1`, [row.id])
    })

    it('an account is enrolled once: under another key it is "taken", and nothing is added', async () => {
      const pupil = await classAccount(fresh('once'))
      expect(await enroll(pupil)).toBe('enrolled')
      const seats = async () =>
        (await one<{ n: number }>(`select count(*)::int as n from public.cohort_members where user_id = $1`, [pupil])).n
      // The same account again, under a new key, in this cohort and in another.
      expect(await enroll(pupil, { name: 'someone else' })).toBe('taken')
      expect(await enroll(pupil, { name: 'someone else', cohort: school.small })).toBe('taken')
      expect(await seats()).toBe(1)
      const record = await one<{ name_key: string }>(`select name_key from public.class_accounts where user_id = $1`, [pupil])
      expect(record.name_key).toBe(`name-${pupil}`)
    })

    it('an account that holds a seat anywhere is in use, whatever its records say: it is never enrolled as if it were new', async () => {
      const pupil = await classAccount(fresh('seated'))
      // It holds a seat in another cohort already, with no class record (another route put it there).
      await db.query(`insert into public.cohort_members (cohort_id, user_id, status) values ($1, $2, 'active')`, [school.small, pupil])
      expect(await enroll(pupil)).toBe('taken')
      expect(await enroll(pupil, { cohort: school.small })).toBe('taken')
      // Also when that seat has been given up: the account has been someone's.
      await db.query(`update public.cohort_members set status = 'removed' where user_id = $1`, [pupil])
      expect(await enroll(pupil)).toBe('taken')
      expect((await db.query(`select 1 from public.class_accounts where user_id = $1`, [pupil])).rows).toHaveLength(0)
    })

    it('one attempt at a new password is in hand for a pupil at a time', async () => {
      const pupil = await classAccount(fresh('attempts'))
      expect(await enroll(pupil)).toBe('enrolled')
      const begin = (attempt: string, user = pupil) => beginAttempt(user, attempt)
      const first = crypto.randomUUID()
      const second = crypto.randomUUID()

      // Nothing in hand: the first attempt takes the pupil. Asked again (a lost answer), it still holds her.
      expect(await begin(first)).toBe(0)
      expect(await begin(first)).toBe(0)
      // Another attempt is told to wait, and changes nothing.
      const wait = await begin(second)
      expect(wait).toBeGreaterThan(70)
      expect(wait).toBeLessThanOrEqual(75)
      const held = await one<{ password_attempt: string }>(`select password_attempt from public.class_accounts where user_id = $1`, [pupil])
      expect(held.password_attempt).toBe(first)
      // Asking again under the first attempt starts its time afresh: that request may run as long as any.
      await db.query(`update public.class_accounts set password_attempt_at = now() - interval '74 seconds' where user_id = $1`, [pupil])
      expect(await begin(second)).toBe(1)
      expect(await begin(first)).toBe(0)
      expect(await begin(second)).toBeGreaterThan(70)
      // Once the attempt in hand can no longer be running, another takes over.
      await db.query(`update public.class_accounts set password_attempt_at = now() - interval '76 seconds' where user_id = $1`, [pupil])
      expect(await begin(second)).toBe(0)
      expect(await begin(first)).toBeGreaterThan(70)
      // An account with no class record is not this function's business.
      expect(await begin(first, staff)).toBe(-1)

      // Only the server may call it.
      for (const role of ['anon', 'authenticated']) {
        await db.exec(`begin; set local role ${role};`)
        await expect(db.query(`select public.begin_class_password_attempt('${pupil}', gen_random_uuid(), 75)`)).rejects.toThrow(/permission denied/)
        await db.exec('rollback;')
      }
      await db.exec('begin; set local role service_role;')
      expect(await begin(second)).toBe(0)
      await db.exec('commit;')
    })

    it('taking back an account that was not enrolled: one step, and never an enrolled pupil or anyone who is not a class account', async () => {
      const remove = async (id: string) =>
        (await one<{ result: string }>(`select public.remove_unenrolled_class_account($1) as result`, [id])).result

      // Made, never enrolled: the profile goes, and then the account can go.
      const loose = await classAccount(fresh('loose'))
      expect(await remove(loose)).toBe('removed')
      expect((await db.query(`select 1 from public.users where id = $1`, [loose])).rows).toHaveLength(0)
      await db.query(`delete from auth.users where id = $1`, [loose])
      expect(await remove(loose)).toBe('missing')

      // Enrolled through the class list: left exactly as it is.
      const enrolled = await classAccount(fresh('kept'))
      expect(await enroll(enrolled)).toBe('enrolled')
      expect(await remove(enrolled)).toBe('enrolled')
      // Given a seat by some other route, with no class record: also left.
      const seated = await classAccount(fresh('seated'))
      await db.query(`insert into public.cohort_members (cohort_id, user_id, status) values ($1, $2, 'invited')`, [school.small, seated])
      expect(await remove(seated)).toBe('enrolled')
      for (const id of [enrolled, seated]) {
        expect((await db.query(`select 1 from public.users where id = $1`, [id])).rows).toHaveLength(1)
        expect((await db.query(`select 1 from public.cohort_members where user_id = $1`, [id])).rows).toHaveLength(1)
      }
      await db.query(`delete from public.cohort_members where user_id = $1`, [seated])

      // Never anyone who is not a school sign-in account, even with no seat anywhere.
      expect(await remove(staff)).toBe('not_class_account')
      expect((await db.query(`select 1 from public.users where id = $1`, [staff])).rows).toHaveLength(1)

      for (const role of ['anon', 'authenticated']) {
        await db.exec(`begin; set local role ${role};`)
        await expect(db.query(`select public.remove_unenrolled_class_account('${staff}')`)).rejects.toThrow(/permission denied/)
        await db.exec('rollback;')
      }
    })

    it('an account is found by the address it signs in with now, whatever its profile still says', async () => {
      const find = async (email: string) =>
        (await one<{ id: string | null }>(`select public.account_id_for_email($1) as id`, [email])).id
      await publicSignup(true)
      const id = await adminCreate('before.change@example.org')
      await publicSignup(false)
      await db.exec('begin; set local role supabase_auth_admin;')
      await db.query(`update auth.users set email = 'After.Change@example.org' where id = $1`, [id])
      await db.exec('commit;')
      // The profile is a copy from when the account was made.
      expect((await one<{ email: string }>(`select email from public.users where id = $1`, [id])).email).toBe('before.change@example.org')
      expect(await find(' after.change@EXAMPLE.org ')).toBe(id)
      expect(await find('before.change@example.org')).toBeNull()
      expect(await find('nobody@example.org')).toBeNull()
      for (const role of ['anon', 'authenticated']) {
        await db.exec(`begin; set local role ${role};`)
        await expect(db.query(`select public.account_id_for_email('after.change@example.org')`)).rejects.toThrow(/permission denied/)
        await db.exec('rollback;')
      }
      await db.exec('begin; set local role service_role;')
      expect(await find('after.change@example.org')).toBe(id)
      await db.exec('commit;')
    })

    it('signed-out and signed-in visitors cannot enrol anyone, read the records, or use the helper', async () => {
      const id = await classAccount(fresh('private'))
      for (const role of ['anon', 'authenticated']) {
        for (const sql of [
          `select public.enroll_class_account('${id}', '${school.cohort}', '${school.institution}', gen_random_uuid(), 'x', null, '${staff}', null, null)`,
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
    it('the rollback file puts the gate back as it was and removes everything this added, but keeps the records', async () => {
      // A pupil with a starting password that is in hand and known, to follow through the round trip.
      const followed = await classAccount(fresh('roundtrip'))
      expect(await enroll(followed, { attempt: ROUND_TRIP_ATTEMPT })).toBe('enrolled')
      await db.query(`update public.class_accounts set password_changes = 3, password_known_change = 3 where user_id = $1`, [followed])
      // A request for a new password is given its turn and writes its password. Its answer, and its
      // request to confirm, are still on their way when the migration is undone.
      expect(await beginAttempt(followed, ROUND_TRIP_ATTEMPT)).toBe(0)
      roundTripGranted = granted
      expect(roundTripGranted).toBeGreaterThan(0)
      await db.query(`update auth.users set encrypted_password = 'the-request-wrote-this' where id = $1`, [followed])
      expect((await one<{ n: number }>(`select password_changes as n from public.class_accounts where user_id = $1`, [followed])).n).toBe(4)
      roundTripBegan = (await one<{ at: string }>(`select password_attempt_at::text as at from public.class_accounts where user_id = $1`, [followed])).at
      expect(roundTripBegan).toMatch(/^20\d\d-/)
      const before = (await one<{ n: number }>(`select count(*)::int as n from public.class_accounts`)).n
      expect(before).toBeGreaterThan(5)
      await db.exec(read('supabase/migrations/20261219_class_accounts_rollback.sql'))
      // Which account is which pupil's cannot be rebuilt from anything else: the records are kept.
      const kept = (await one<{ n: number }>(`select count(*)::int as n from public.class_accounts_kept`)).n
      expect(kept).toBe(before)
      for (const role of ['anon', 'authenticated']) {
        await db.exec(`begin; set local role ${role};`)
        await expect(db.query(`select * from public.class_accounts_kept`)).rejects.toThrow(/permission denied/)
        await db.exec('rollback;')
      }
      const gate = await one<{ body: string }>(
        `select prosrc as body from pg_proc where proname = 'enforce_signup_gate'`
      )
      expect(gate.body).not.toContain('signup_passes')
      expect(gate.body).toContain(`new.raw_app_meta_data->>'provisioned_by' = 'server'`)
      const left = await db.query(
        `select 1 from pg_class where relname in ('signup_passes', 'class_accounts') and relnamespace = 'public'::regnamespace
         union all select 1 from pg_proc where proname in ('is_class_email', 'protect_class_account_email', 'enroll_class_account', 'refuse_class_account_as_staff', 'remove_unenrolled_class_account', 'account_id_for_email', 'begin_class_password_attempt', 'confirm_class_password_attempt', 'count_class_password_change', 'add_class_account_to_cohort', 'class_same_name', 'class_same_name_people', 'class_name_key')
         union all select 1 from pg_trigger where tgname in ('on_auth_user_class_email', 'on_auth_user_class_password', 'institution_members_no_class_accounts')`
      )
      expect(left.rows).toHaveLength(0)
      // And sign-up still works as before.
      await publicSignup(true)
      await adminCreate('after-rollback@example.org')
      await publicSignup(false)
    })

    it('applying the migration again puts the records back, so a pupil\'s account is never taken for one nobody owns', async () => {
      const kept = await db.query<{ user_id: string; import_key: string; password_attempt: string | null; at: string | null }>(
        `select user_id, import_key, password_attempt, password_attempt_at::text as at from public.class_accounts_kept order by user_id`
      )
      expect(kept.rows.filter((row) => row.password_attempt === ROUND_TRIP_ATTEMPT)).toHaveLength(1)
      // The turn that was given out is kept with the attempt.
      expect(
        (await one<{ g: number }>(`select password_attempt_generation as g from public.class_accounts_kept where password_attempt = $1`, [ROUND_TRIP_ATTEMPT])).g
      ).toBe(roundTripGranted)
      // One of the accounts has since been deleted altogether: its record has nothing to go back to.
      const gone = kept.rows.find((row) => row.password_attempt !== ROUND_TRIP_ATTEMPT)!.user_id
      await db.query(`delete from public.cohort_members where user_id = $1`, [gone])
      await db.query(`delete from public.users where id = $1`, [gone])
      await db.exec(read('supabase/migrations/20261219_class_accounts.sql'))
      const back = await db.query<{ user_id: string; import_key: string; password_attempt: string | null; at: string | null }>(
        `select user_id, import_key, password_attempt, password_attempt_at::text as at from public.class_accounts order by user_id`
      )
      // Every record is back, with the attempt that was in hand and when: the 75 seconds still count.
      expect(back.rows).toEqual(kept.rows.filter((row) => row.user_id !== gone))
      // Which password each account has was not watched while the migration was undone, so it is not
      // claimed to be known: a slip still on a page is unverified, never called good on a guess.
      const known = await db.query(`select 1 from public.class_accounts where password_known_change is not null`)
      expect(known.rows).toHaveLength(0)
      // The pupil followed through: the attempt in hand and the moment it began are what they were
      // before the undo, and the count of changes has moved on, so no slip made before can match.
      const followed = await one<{ user_id: string; at: string; password_changes: number; generation: number }>(
        `select user_id, password_attempt_at::text as at, password_changes, password_attempt_generation as generation
           from public.class_accounts where password_attempt = $1`,
        [ROUND_TRIP_ATTEMPT]
      )
      // The turn comes back one higher than any that was given out, so no turn is given out twice.
      expect(followed).toEqual({ user_id: followed.user_id, at: roundTripBegan, password_changes: 5, generation: roundTripGranted + 1 })
      // The request from before the undo tries again and is given a NEW turn. Then the pupil changes
      // her own password, and only then does the first request's "confirm" arrive, with the turn it
      // was given before the undo. One change since the retry began, and the attempt is in hand: if
      // turns started again from nothing, the retry's turn would be the old one, and the pupil's own
      // password would be confirmed as the teacher's. It is not.
      expect(await beginAttempt(followed.user_id, ROUND_TRIP_ATTEMPT)).toBe(0)
      expect(granted).toBe(roundTripGranted + 2)
      await db.query(`update auth.users set encrypted_password = 'the-pupil-chose-this' where id = $1`, [followed.user_id])
      expect(await confirmAttempt(followed.user_id, ROUND_TRIP_ATTEMPT, roundTripGranted)).toBeNull()
      expect(await confirmAttempt(followed.user_id, ROUND_TRIP_ATTEMPT, roundTripGranted + 1)).toBeNull()
      expect((await one<{ known: number | null }>(`select password_known_change as known from public.class_accounts where user_id = $1`, [followed.user_id])).known).toBeNull()
      expect((await db.query(`select 1 from pg_class where relname = 'class_accounts_kept' and relnamespace = 'public'::regnamespace`)).rows).toHaveLength(0)
      // A restored pupil is still a pupil: their account cannot be enrolled again as someone else.
      expect(await enroll(back.rows[0].user_id, { name: 'someone else' })).toBe('taken')
      // And the trigger that watches for password changes is back.
      expect((await db.query(`select 1 from pg_trigger where tgname = 'on_auth_user_class_password'`)).rows).toHaveLength(1)
    })
  })
})
