-- Undo 20261219_class_accounts.sql.
--
-- Class-list accounts that already exist keep working as accounts (they can
-- sign in), but the app code that lists them and replaces their passwords
-- needs "class_accounts", so roll the code back first.
--
-- THIS DROPS "class_accounts": the record of which accounts are class
-- accounts, for which school, and their keys. Once pupils have been created,
-- copy that table somewhere first (it cannot be rebuilt from anything else),
-- or their passwords can no longer be replaced by their teachers. Accounts made by the
-- server (team-invite registration, organisation approval) go back to being
-- refused by the gate while public sign-up is off, as they were before.

drop function if exists public.account_id_for_email(text);
drop function if exists public.begin_class_password_attempt(uuid, uuid, integer);
drop function if exists public.remove_unenrolled_class_account(uuid);
drop function if exists public.enroll_class_account(uuid, uuid, uuid, uuid, text, boolean, uuid, text);
drop trigger if exists institution_members_no_class_accounts on public.institution_members;
drop function if exists public.refuse_class_account_as_staff();
drop table if exists public.class_accounts;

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
