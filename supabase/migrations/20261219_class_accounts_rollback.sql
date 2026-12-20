-- Undo 20261219_class_accounts.sql.
--
-- Class-list accounts that already exist keep working as accounts (they can
-- sign in), but the app code that lists them and replaces their passwords
-- needs "class_accounts", so roll the code back first.
--
-- "class_accounts" is the record of which accounts are class accounts, for
-- which school, and their keys. It cannot be rebuilt from anything else, so it
-- is NOT thrown away: its rows are kept in "class_accounts_kept" (readable by
-- the server only), and applying the migration again puts them back. Without
-- them a pupil's working account would look like one nobody owns. Accounts made
-- by the server (team-invite registration, organisation approval) go back to
-- being refused by the gate while public sign-up is off, as they were before.

drop function if exists public.account_id_for_email(text);
drop function if exists public.begin_class_password_attempt(uuid, uuid, integer);
drop function if exists public.confirm_class_password_attempt(uuid, uuid, integer);
drop trigger if exists on_auth_user_class_password on auth.users;
drop function if exists public.count_class_password_change();
drop function if exists public.add_class_account_to_cohort(uuid, uuid, uuid, uuid, text);
drop function if exists public.class_same_name(uuid, uuid, text);
drop function if exists public.class_same_name_people(uuid, uuid, text);
drop function if exists public.class_name_key(text);
drop function if exists public.remove_unenrolled_class_account(uuid);
drop function if exists public.enroll_class_account(uuid, uuid, uuid, uuid, text, text, uuid, text, uuid);
drop trigger if exists institution_members_no_class_accounts on public.institution_members;
drop function if exists public.refuse_class_account_as_staff();

-- Keep the records (see above), then drop the table.
do $keep$
begin
  if to_regclass('public.class_accounts') is not null then
    if to_regclass('public.class_accounts_kept') is null then
      create table public.class_accounts_kept (
        user_id uuid primary key,
        institution_id uuid not null,
        cohort_id uuid,
        import_key uuid not null,
        name_key text not null,
        created_by uuid,
        created_at timestamptz not null,
        password_attempt uuid,
        password_attempt_at timestamptz,
        password_changes integer not null default 0,
        password_attempt_generation integer not null default 0
      );
      alter table public.class_accounts_kept enable row level security;
      revoke all on table public.class_accounts_kept from anon, authenticated;
      grant select, insert, update, delete on table public.class_accounts_kept to service_role;
    end if;
    -- Which password each account has is not kept: once the trigger that watches for changes is
    -- gone, it can no longer be known. The attempt in hand is, with how many turns it has been
    -- given, so that putting the records back can give no turn out twice.
    insert into public.class_accounts_kept (
      user_id, institution_id, cohort_id, import_key, name_key, created_by, created_at,
      password_attempt, password_attempt_at, password_changes, password_attempt_generation
    )
    select user_id, institution_id, cohort_id, import_key, name_key, created_by, created_at,
           password_attempt, password_attempt_at, password_changes, password_attempt_generation
      from public.class_accounts
    on conflict (user_id) do nothing;
    drop table public.class_accounts;
  end if;
end;
$keep$;

drop trigger if exists on_auth_user_class_email on auth.users;
drop function if exists public.protect_class_account_email();

-- The gate as it was in 20261217_pilot_role_lockdown.sql.
CREATE OR REPLACE FUNCTION public.enforce_signup_gate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_public_open boolean;
  v_token text;
begin
  -- Created by the server with the service role.
  if new.raw_app_meta_data->>'provisioned_by' = 'server' then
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
$function$
;

drop function if exists public.is_class_email(text);
drop table if exists public.signup_passes;
