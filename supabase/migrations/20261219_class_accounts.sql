-- Class-list accounts, and accounts made by the server in general (2026-12-19).
--
-- NOT YET APPLIED when this file was written. It must be applied before the
-- code that uses it is deployed. Applying it without that code changes nothing
-- anyone can see, except point 1, which repairs two things that are broken now.
--
-- 1. Accounts made by the server were being refused by the sign-up gate.
--    "enforce_signup_gate" runs before a row is added to auth.users and lets
--    through a row whose app metadata says provisioned_by = 'server'. But the
--    sign-in service adds the row first, with only the provider in its app
--    metadata, and writes the caller's app metadata in a second step of the
--    same transaction (supabase/auth, internal/api/admin.go, adminUserCreate).
--    So the gate never sees the mark. With public sign-up off, every account
--    the server tries to make is refused: a staff member registering from a
--    team invite, and the account made when an organisation is approved. On
--    the day this was written, no account in the database carried that mark.
--
--    The server now writes a pass a moment before it asks for the account
--    ("signup_passes"): the exact address AND the id the new account will
--    have, which the server chooses and hands to the sign-in service. The gate
--    uses up the pass and lets that one row through. Someone signing up in the
--    ordinary way at the same moment cannot use it: they do not choose their
--    account's id. A pass lasts two minutes, works once, and can only be
--    written with the service role.
--
-- 2. School sign-in names (addresses under class.sabitek.app) are reserved.
--    They have no mailbox. Only a pass of the kind 'class_account' can make
--    one, whatever the public sign-up switch or an invite says, and such an
--    account is always a learner. Nobody can change an account's address to
--    one, and a class account's address cannot be changed or put up for
--    change, so the sign-in service never mails a confirmation to a mailbox
--    that does not exist.
--
-- 3. "class_accounts" records which accounts were made from a class list, for
--    which institution, by whom, and under which key the browser sent the
--    pupil. That record, not the look of an address, decides who appears in a
--    class list and whose password staff may replace. The key makes creation
--    safe to repeat: sending the same pupil again finds the first account.
--    A class account is a pupil's, and staff of its school can replace its
--    password, so it may never hold a staff role: "institution_members"
--    refuses one, whichever way the row is written.
--
-- 4. "enroll_class_account" puts a new class account in its cohort. It holds
--    the cohort's row while it checks the seat limit and the name, so two
--    people adding pupils at the same moment cannot overfill the class or
--    create the same pupil twice.
--
-- 5. Two small helpers for the server only. "remove_unenrolled_class_account"
--    takes back a class account that was made but could not be enrolled, and
--    does it in one step: it holds the profile's row, looks for a seat or a
--    class record, and removes the profile only if there is none. Checking in
--    one request and deleting in another could remove a pupil that something
--    else enrolled in between. "account_id_for_email" finds an account by the
--    address it signs in with NOW (a profile's address is a copy taken when
--    the account was made, and can be out of date).
--
-- To undo: 20261219_class_accounts_rollback.sql.

-- ── 1. Passes ──

create table public.signup_passes (
  -- The id the server chose for the account. The gate lets through only a row with this id
  -- and this address. Two requests for the same address each hold their own pass.
  user_id uuid primary key,
  email text not null,
  purpose text not null check (purpose in ('class_account', 'institution_application')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '2 minutes')
);

comment on table public.signup_passes is
  'A short-lived, single-use permission for the server to create one account. Written with the service role, used up by enforce_signup_gate.';

alter table public.signup_passes enable row level security;
revoke all on table public.signup_passes from anon, authenticated;
grant select, insert, update, delete on table public.signup_passes to service_role;

-- ── 2. School sign-in names ──

create function public.is_class_email(p_email text)
 returns boolean
 language sql
 immutable
 set search_path to ''
as $function$
  select coalesce(lower(p_email) ~ '@([a-z0-9-]+\.)*class\.sabitek\.app$', false);
$function$;

revoke execute on function public.is_class_email(text) from public, anon, authenticated;
grant execute on function public.is_class_email(text) to service_role;

create or replace function public.enforce_signup_gate()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_public_open boolean;
  v_token text;
  v_pass text;
begin
  -- A pass the server wrote a moment ago for exactly this address and this
  -- account id. It is used up here, so it lets one account through. (The app
  -- metadata the server sends is not on the row yet at this point, so it
  -- cannot be what is trusted. The id is: only the server's own request to
  -- the sign-in service can choose it.)
  delete from signup_passes
   where user_id = new.id
     and email = lower(new.email)
     and expires_at > now()
  returning purpose into v_pass;

  -- Passes that ran out unused are cleared as accounts are made. There are never many.
  delete from signup_passes where expires_at <= now();

  -- School sign-in names are reserved for class lists, whatever else is open.
  if is_class_email(new.email) and v_pass is distinct from 'class_account' then
    raise exception 'This address is reserved for school sign-in names'
      using errcode = 'P0001';
  end if;

  if v_pass = 'class_account' then
    -- A class-list pupil is a learner, whatever the request said.
    new.raw_user_meta_data := coalesce(new.raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('role', 'learner');
    return new;
  end if;

  if v_pass is not null then
    return new;
  end if;

  -- Public sign-up switched on by a platform admin.
  select (ps.value = 'true'::jsonb)
    into v_public_open
    from platform_settings ps
   where ps.key = 'public_signup_enabled';

  if coalesce(v_public_open, false) then
    return new;
  end if;

  -- A valid invite from an institution a platform admin has approved.
  v_token := nullif(new.raw_user_meta_data->>'invite_token', '');

  if v_token is not null and (
       exists (
         select 1
         from cohort_invites ci
         join cohorts co on co.id = ci.cohort_id
         join programs p on p.id = co.program_id
         join institutions i on i.id = p.institution_id
         where ci.token = v_token
           and ci.status::text = 'ACTIVE'
           and (ci.expires_at is null or ci.expires_at > now())
           and (ci.max_uses is null or ci.use_count < ci.max_uses)
           and i.status::text = 'approved'
       )
       or exists (
         select 1
         from institution_invites ii
         join institutions i on i.id = ii.institution_id
         where ii.token = v_token
           and ii.status::text = 'ACTIVE'
           and (ii.expires_at is null or ii.expires_at > now())
           and (ii.max_uses is null or ii.use_count < ii.max_uses)
           and i.status::text = 'approved'
       )
     ) then
    -- Checked; do not keep the token in the account's metadata.
    new.raw_user_meta_data := new.raw_user_meta_data - 'invite_token';
    -- An invite link makes a learner. Staff roles are given by the server
    -- (team invites) or by a platform admin, never chosen by the person
    -- signing up.
    new.raw_user_meta_data := new.raw_user_meta_data || jsonb_build_object('role', 'learner');
    return new;
  end if;

  raise exception 'Sign up is by invite only'
    using errcode = 'P0001',
          hint = 'Use a valid invite link, or ask a platform admin to enable public sign-up.';
end;
$function$;

create function public.protect_class_account_email()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if is_class_email(old.email) then
    if new.email is distinct from old.email or coalesce(new.email_change, '') <> '' then
      raise exception 'A school sign-in name cannot be changed'
        using errcode = 'P0001';
    end if;
  elsif is_class_email(new.email) or is_class_email(new.email_change) then
    raise exception 'This address is reserved for school sign-in names'
      using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

revoke execute on function public.protect_class_account_email() from public, anon, authenticated;

create trigger on_auth_user_class_email
  before update of email, email_change on auth.users
  for each row execute function public.protect_class_account_email();

-- ── 3. Which accounts came from a class list ──

create table public.class_accounts (
  user_id uuid primary key references public.users (id) on delete cascade,
  institution_id uuid not null references public.institutions (id) on delete cascade,
  cohort_id uuid references public.cohorts (id) on delete set null,
  import_key uuid not null,
  name_key text not null,
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  password_attempt uuid,
  password_attempt_at timestamptz,
  password_attempt_changes integer not null default 0,
  password_changes integer not null default 0,
  password_known_change integer,
  constraint class_accounts_import_key_unique unique (institution_id, import_key)
);

comment on table public.class_accounts is
  'Accounts made from a class list for pupils with no email address. Written only by the server.';
comment on column public.class_accounts.import_key is
  'Chosen by the browser for one pupil in one upload. Sending the same key again finds this account instead of making another.';
comment on column public.class_accounts.name_key is
  'The pupil''s name as uploaded, lower-cased and tidied, used to spot the same pupil being added twice.';
comment on column public.class_accounts.password_attempt is
  'The attempt at a new password that is in hand for this pupil: it holds the pupil against other attempts while it may be running. It says nothing about which password the account has. See begin_class_password_attempt.';
comment on column public.class_accounts.password_changes is
  'How many times this account''s password has changed since it was enrolled, by any route. Kept by a trigger on the sign-in table.';
comment on column public.class_accounts.password_known_change is
  'The value of password_changes for which the server knows the password (it made the account, or changed the password and said so). The password is known only while the two are equal; that value is the password''s revision, and a slip is good only while it carries it.';

create index class_accounts_cohort_name_idx on public.class_accounts (cohort_id, name_key);
create index class_accounts_institution_name_idx on public.class_accounts (institution_id, name_key);
create index class_accounts_created_by_idx on public.class_accounts (created_by);

alter table public.class_accounts enable row level security;
revoke all on table public.class_accounts from anon, authenticated;
grant select, insert, update, delete on table public.class_accounts to service_role;

-- If this migration was applied before and then undone, the undo kept the
-- records (it cannot drop them: nothing else says which account is which
-- pupil's). Put back every record whose account and school still exist.
do $restore$
begin
  if to_regclass('public.class_accounts_kept') is not null then
    -- While the migration was undone nothing watched for password changes, so which password each
    -- account has now is not known: password_known_change comes back null, the count of changes
    -- comes back one higher than it was (no slip made before can match it), and any slip still on
    -- a page is treated as unverified. The attempt in hand comes back as it was.
    insert into public.class_accounts (
      user_id, institution_id, cohort_id, import_key, name_key, created_by, created_at,
      password_attempt, password_attempt_at, password_changes, password_attempt_changes, password_known_change
    )
    select k.user_id,
           k.institution_id,
           (select c.id from public.cohorts c where c.id = k.cohort_id),
           k.import_key,
           k.name_key,
           (select u.id from public.users u where u.id = k.created_by),
           k.created_at,
           k.password_attempt,
           k.password_attempt_at,
           k.password_changes + 1,
           k.password_changes + 1,
           null
      from public.class_accounts_kept k
     where exists (select 1 from public.users u where u.id = k.user_id)
       and exists (select 1 from public.institutions i where i.id = k.institution_id)
    on conflict do nothing;
    drop table public.class_accounts_kept;
  end if;
end;
$restore$;

-- A class account never holds a staff role, however the membership row is written
-- (a server route, or the data API under the members rules).
create function public.refuse_class_account_as_staff()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  -- By its record, or (for the moment between its account being made and its
  -- record being written) by its reserved address.
  if exists (select 1 from class_accounts ca where ca.user_id = new.user_id)
     or exists (select 1 from users u where u.id = new.user_id and is_class_email(u.email)) then
    raise exception 'A school sign-in account cannot be given a staff role'
      using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

revoke execute on function public.refuse_class_account_as_staff() from public, anon, authenticated;

create trigger institution_members_no_class_accounts
  before insert or update of user_id on public.institution_members
  for each row execute function public.refuse_class_account_as_staff();

-- ── 4. Putting a class account in its cohort ──

-- p_same_name_seen: null when the teacher has not said "this is a different
--   pupil". Otherwise the number of people of this name the teacher was shown
--   when saying so (class_same_name_count: every class account of the school
--   with the name, and everyone holding a seat in this class under it). If the
--   number is different now (someone added one in between, in this class or
--   another), the answer is 'same_name' again and the teacher is asked afresh:
--   a confirmation covers what was shown, not whatever it has become.
-- p_password_attempt: the attempt the account's starting password counts as
--   (see begin_class_password_attempt). Recording it here, in the same step as
--   the enrolment, keeps anyone from replacing the password before the request
--   that made the account has handed it to the teacher. Null for an account an
--   earlier attempt made: nobody holds its password.
create function public.enroll_class_account(
  p_user_id uuid,
  p_cohort_id uuid,
  p_institution_id uuid,
  p_import_key uuid,
  p_name_key text,
  p_same_name_seen integer,
  p_actor uuid,
  p_sponsorship text,
  p_password_attempt uuid
)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_limit integer;
  v_used integer;
  v_same integer;
  v_constraint text;
begin
  -- Hold the school's row: one pupil at a time is given an account in a school, so that two
  -- classes adding the same new pupil in the same moment cannot both make one. ("No key
  -- update": it holds nobody up who merely refers to the school.)
  perform 1 from institutions i where i.id = p_institution_id for no key update;

  -- Hold the cohort's row: one pupil at a time is added to a class.
  select c.seat_limit
    into v_limit
    from cohorts c
    join programs p on p.id = c.program_id
   where c.id = p_cohort_id
     and p.institution_id = p_institution_id
     for update of c;

  if not found then
    return 'no_cohort';
  end if;

  if exists (
    select 1 from class_accounts ca
     where ca.institution_id = p_institution_id and ca.import_key = p_import_key
  ) then
    return 'same_key';
  end if;

  -- An account belongs to one pupil. One that already has a class record was
  -- enrolled by another request, under that request's key. One that holds a
  -- seat anywhere is in use, whatever its records say.
  if exists (select 1 from class_accounts ca where ca.user_id = p_user_id)
     or exists (select 1 from cohort_members cm where cm.user_id = p_user_id) then
    return 'taken';
  end if;

  v_same := class_same_name_count(p_institution_id, p_cohort_id, p_name_key);
  if v_same > 0 and (p_same_name_seen is null or p_same_name_seen <> v_same) then
    return 'same_name';
  end if;

  if v_limit is not null then
    select count(*)
      into v_used
      from cohort_members cm
     where cm.cohort_id = p_cohort_id
       and cm.status in ('active', 'pending_approval', 'invited');
    if v_used >= v_limit then
      return 'class_full';
    end if;
  end if;

  insert into cohort_members (cohort_id, user_id, status, sponsorship, invited_by, joined_at)
  values (
    p_cohort_id,
    p_user_id,
    'active',
    coalesce(p_sponsorship, 'institution_sponsored')::sponsorship_type,
    p_actor,
    now()
  );

  insert into class_accounts (
    user_id, institution_id, cohort_id, import_key, name_key, created_by,
    password_attempt, password_attempt_at, password_known_change
  )
  values (
    p_user_id, p_institution_id, p_cohort_id, p_import_key, p_name_key, p_actor,
    p_password_attempt,
    case when p_password_attempt is null then null else clock_timestamp() end,
    -- The account was made with its starting password a moment ago, by the request enrolling
    -- it: known, at revision 0. For an account an earlier attempt made, nothing is known.
    case when p_password_attempt is null then null else 0 end
  );

  return 'enrolled';
exception
  when unique_violation then
    -- The same key arrived twice at once for two cohorts of the school. Both inserts
    -- above are undone. Any other clash is a fault, and is passed on as one.
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'class_accounts_import_key_unique' then
      return 'same_key';
    end if;
    -- Two requests enrolling the same account at once, in two cohorts.
    if v_constraint = 'class_accounts_pkey' then
      return 'taken';
    end if;
    raise;
end;
$function$;

revoke execute on function public.enroll_class_account(uuid, uuid, uuid, uuid, text, integer, uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.enroll_class_account(uuid, uuid, uuid, uuid, text, integer, uuid, text, uuid)
  to service_role;

-- ── 5. Helpers for the server ──

create function public.remove_unenrolled_class_account(p_user_id uuid)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  -- Hold the profile's row. A seat or a class record being written for this
  -- account at the same moment has to wait for this, or this for it.
  perform 1 from users u where u.id = p_user_id for update;
  if not found then
    return 'missing';
  end if;

  -- Only ever a school sign-in account: this must not be a way to delete anyone else.
  if not exists (select 1 from users u where u.id = p_user_id and is_class_email(u.email)) then
    return 'not_class_account';
  end if;

  if exists (select 1 from cohort_members cm where cm.user_id = p_user_id)
     or exists (select 1 from class_accounts ca where ca.user_id = p_user_id) then
    return 'enrolled';
  end if;

  delete from users u where u.id = p_user_id;
  return 'removed';
end;
$function$;

revoke execute on function public.remove_unenrolled_class_account(uuid) from public, anon, authenticated;
grant execute on function public.remove_unenrolled_class_account(uuid) to service_role;

-- One attempt at a new password is in hand for a pupil at a time.
--
-- The server sets a pupil's password through the sign-in service, outside any
-- database transaction, so two requests for one pupil could land in either
-- order, and the slip a teacher holds could carry a password a slower request
-- has since replaced. This function orders them.
--
-- Returns 0 when this attempt now holds the pupil: either nothing was in hand,
-- or what was in hand is older than the window (it can no longer be running),
-- or it IS this attempt (the page asking again after a lost answer; the server
-- gives one attempt one password, so both set the same one). Otherwise it
-- returns the seconds left before another attempt may start, and changes
-- nothing. Returns -1 when the account has no class record.
create function public.begin_class_password_attempt(p_user_id uuid, p_attempt uuid, p_window_seconds integer)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_attempt uuid;
  v_at timestamptz;
  v_until timestamptz;
begin
  -- Hold the pupil's record: two calls for one pupil go one after the other.
  select ca.password_attempt, ca.password_attempt_at
    into v_attempt, v_at
    from class_accounts ca
   where ca.user_id = p_user_id
     for update;

  if not found then
    return -1;
  end if;

  if v_attempt is not null and v_attempt <> p_attempt and v_at is not null then
    v_until := v_at + make_interval(secs => greatest(p_window_seconds, 0));
    if v_until > clock_timestamp() then
      return greatest(1, ceil(extract(epoch from (v_until - clock_timestamp())))::integer);
    end if;
  end if;

  update class_accounts
     set password_attempt = p_attempt,
         password_attempt_at = clock_timestamp(),
         -- How many times the password had changed when this attempt (or this asking of it) began.
         password_attempt_changes = password_changes
   where user_id = p_user_id;
  return 0;
end;
$function$;

revoke execute on function public.begin_class_password_attempt(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.begin_class_password_attempt(uuid, uuid, integer) to service_role;

-- The password an account is KNOWN to have.
--
-- begin_class_password_attempt (above) only orders attempts: it records the
-- attempt in hand BEFORE the sign-in service has been asked, so it cannot say
-- which password the account has. That is kept by a count of password changes:
--
--  * password_changes goes up by one EVERY time the account's password changes,
--    by any route (the pupil changing it in their profile, the sign-in
--    service's own recovery, the server). A trigger on the sign-in table does it.
--  * password_known_change is the value of that count for which the server
--    knows the password: it made the account (0), or it changed the password
--    for an attempt and says so here. The password is known only while the two
--    are equal. Any later change makes them differ, with nothing to clear.
--  * An attempt remembers the count when it began (password_attempt_changes).
--    It may claim the password only if EXACTLY ONE change has happened since
--    and it is still the attempt in hand. If the pupil changed their password
--    in the same moment, that is two changes, and nothing is claimed.
--
-- The count at which a password is known is its REVISION: the server hands it
-- out with the password, the class names the current one for each pupil, and a
-- slip is good only while it carries it. A revision is the server's, not the
-- page's: an attempt id sent by a page cannot stand for two passwords.
create function public.count_class_password_change()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  update class_accounts
     set password_changes = password_changes + 1
   where user_id = new.id;
  return null;
end;
$function$;

revoke execute on function public.count_class_password_change() from public, anon, authenticated;

create trigger on_auth_user_class_password
  after update on auth.users
  for each row
  when (old.encrypted_password is distinct from new.encrypted_password)
  execute function public.count_class_password_change();

-- Returns the revision the password now has, or null when this attempt cannot
-- claim it (it is no longer the one in hand, or the password changed more or
-- less than once since it began).
create function public.confirm_class_password_attempt(p_user_id uuid, p_attempt uuid)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_revision integer;
begin
  update class_accounts
     set password_known_change = password_changes
   where user_id = p_user_id
     and password_attempt = p_attempt
     and password_changes = password_attempt_changes + 1
  returning password_changes into v_revision;
  return v_revision;
end;
$function$;

revoke execute on function public.confirm_class_password_attempt(uuid, uuid) from public, anon, authenticated;
grant execute on function public.confirm_class_password_attempt(uuid, uuid) to service_role;

-- ── 6. One pupil, one account, across the school ──

-- A name as names are compared: the same rule as nameKey in lib/class-accounts.ts
-- (one way of writing each letter, apostrophe and hyphen; single spaces; lower case).
create function public.class_name_key(p_name text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select lower(btrim(regexp_replace(
    translate(
      normalize(coalesce(p_name, ''), NFC),
      U&'\2019\2018\02BC\0060\00B4\2010\2011\2012\2013\2014',
      '''''''''''-----'
    ),
    '\s+', ' ', 'g'
  )));
$function$;

revoke execute on function public.class_name_key(text) from public, anon, authenticated;
grant execute on function public.class_name_key(text) to service_role;

-- How many people of this name a teacher adding a pupil to this class has to
-- think about: every class account of the school with the name (the same pupil
-- may already have an account from another class), and everyone who holds a
-- seat in this class under the name, whatever kind of account they have. This
-- is the number shown to the teacher and checked again when the pupil is enrolled.
create function public.class_same_name_count(p_institution_id uuid, p_cohort_id uuid, p_name_key text)
 returns integer
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select count(*)::integer
    from (
      select ca.user_id
        from class_accounts ca
       where ca.institution_id = p_institution_id and ca.name_key = p_name_key
      union
      select cm.user_id
        from cohort_members cm
        join users u on u.id = cm.user_id
       where cm.cohort_id = p_cohort_id
         and cm.status in ('active', 'pending_approval', 'invited')
         and class_name_key(u.full_name) = p_name_key
    ) people;
$function$;

revoke execute on function public.class_same_name_count(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.class_same_name_count(uuid, uuid, text) to service_role;

-- Put a pupil who ALREADY has a class account of this school into another of
-- its classes, with that account: the teacher said "this is the same pupil".
-- No account is made and no password is touched.
create function public.add_class_account_to_cohort(
  p_user_id uuid,
  p_cohort_id uuid,
  p_institution_id uuid,
  p_actor uuid,
  p_sponsorship text
)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_limit integer;
  v_used integer;
  v_status text;
begin
  -- The same order of locks as enroll_class_account: the school, then the class.
  perform 1 from institutions i where i.id = p_institution_id for no key update;

  select c.seat_limit
    into v_limit
    from cohorts c
    join programs p on p.id = c.program_id
   where c.id = p_cohort_id
     and p.institution_id = p_institution_id
     for update of c;
  if not found then
    return 'no_cohort';
  end if;

  if not exists (
    select 1 from class_accounts ca where ca.user_id = p_user_id and ca.institution_id = p_institution_id
  ) then
    return 'not_class_account';
  end if;

  select cm.status::text
    into v_status
    from cohort_members cm
   where cm.cohort_id = p_cohort_id and cm.user_id = p_user_id
     for update;
  if found and v_status in ('active', 'pending_approval', 'invited') then
    return 'already_member';
  end if;

  if v_limit is not null then
    select count(*)
      into v_used
      from cohort_members cm
     where cm.cohort_id = p_cohort_id
       and cm.status in ('active', 'pending_approval', 'invited');
    if v_used >= v_limit then
      return 'class_full';
    end if;
  end if;

  if v_status is not null then
    -- They were in this class before and left: the same row comes back.
    update cohort_members
       set status = 'active', joined_at = now(), invited_by = p_actor
     where cohort_id = p_cohort_id and user_id = p_user_id;
  else
    insert into cohort_members (cohort_id, user_id, status, sponsorship, invited_by, joined_at)
    values (
      p_cohort_id,
      p_user_id,
      'active',
      coalesce(p_sponsorship, 'institution_sponsored')::sponsorship_type,
      p_actor,
      now()
    );
  end if;
  return 'added';
end;
$function$;

revoke execute on function public.add_class_account_to_cohort(uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.add_class_account_to_cohort(uuid, uuid, uuid, uuid, text) to service_role;

create function public.account_id_for_email(p_email text)
 returns uuid
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select u.id from auth.users u where lower(u.email) = lower(btrim(p_email)) limit 1;
$function$;

revoke execute on function public.account_id_for_email(text) from public, anon, authenticated;
grant execute on function public.account_id_for_email(text) to service_role;
