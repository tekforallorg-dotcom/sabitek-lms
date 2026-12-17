-- Rollback for 20261217_pilot_role_lockdown.sql.
--
-- Restores the rules exactly as they were on 2026-12-17, including the holes
-- the migration closed. Use only if the new rules block something legitimate.

-- 1. Sign-up gate as it was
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

  -- A valid invite.
  v_token := nullif(new.raw_user_meta_data->>'invite_token', '');

  if v_token is not null and (
       exists (
         select 1
         from cohort_invites ci
         where ci.token = v_token
           and ci.status::text = 'ACTIVE'
           and (ci.expires_at is null or ci.expires_at > now())
           and (ci.max_uses is null or ci.use_count < ci.max_uses)
       )
       or exists (
         select 1
         from institution_invites ii
         where ii.token = v_token
           and ii.status::text = 'ACTIVE'
           and (ii.expires_at is null or ii.expires_at > now())
           and (ii.max_uses is null or ii.use_count < ii.max_uses)
       )
     ) then
    -- Checked; do not keep the token in the account's metadata.
    new.raw_user_meta_data := new.raw_user_meta_data - 'invite_token';
    return new;
  end if;

  raise exception 'Sign up is by invite only'
    using errcode = 'P0001',
          hint = 'Use a valid invite link, or ask a platform admin to enable public sign-up.';
end;
$function$
;

-- 2. Learners may update their own cohort membership row again
drop policy if exists "Users can update own membership (limited)" on public.cohort_members;
create policy "Users can update own membership (limited)" on public.cohort_members
  as permissive
  for update
  to authenticated
  using ((user_id = auth.uid()))
  with check ((user_id = auth.uid()));

-- 3. Any signed-in user may create a course again
drop policy if exists courses_insert_authors_only on public.courses;
drop function if exists public.can_author_courses(uuid);
