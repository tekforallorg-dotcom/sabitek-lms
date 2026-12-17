-- Role lockdown before the schools pilot (found by the GPT-6.3 Astra and
-- Claude audit of 2026-12-17, each confirmed against the live database).
--
-- 1. An invited learner could make themselves an instructor.
--    handle_new_user() copies "role" from the sign-up metadata, which the
--    person signing up controls. The sign-up form sends "learner" for invite
--    links, but the API accepts anything. Invited sign-ups are now always
--    learners. Team invites are created by the server and set the role
--    themselves; they are not affected.
--
-- 2. A learner could move themselves into another school's cohort, or approve
--    their own pending membership. "Users can update own membership (limited)"
--    checked only user_id, so status and cohort_id were writable. Membership
--    in an active cohort is what gives access to that program's courses.
--    Every membership change the app makes goes through server routes with the
--    service role, so the policy is removed.
--
-- 3. Any signed-in user could create a course. The insert rules checked only
--    instructor_id = auth.uid(). Creating a course now needs the same standing
--    as the /instructor area: an instructor account, an active instructor
--    membership of an institution, or a platform admin.
--
-- Nothing here changes or removes data.

-- 1. Invited sign-ups are learners ---------------------------------------------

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

-- 2. Cohort membership is changed by the server only ---------------------------

drop policy if exists "Users can update own membership (limited)" on public.cohort_members;

-- 3. Only instructors create courses -------------------------------------------

create or replace function public.can_author_courses(p_user_id uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select exists (
           select 1 from public.users u
           where u.id = p_user_id
             and (u.role = 'instructor'::public.user_role or u.is_super_admin is true)
         )
      or exists (
           select 1 from public.institution_members m
           where m.user_id = p_user_id
             and m.status::text = 'active'
             and m.role::text = 'instructor'
         );
$function$;

revoke all on function public.can_author_courses(uuid) from public;
grant execute on function public.can_author_courses(uuid) to anon, authenticated, service_role;

drop policy if exists courses_insert_authors_only on public.courses;

-- Restrictive: it is ANDed with the existing "own course" insert rules.
create policy courses_insert_authors_only on public.courses
  as restrictive
  for insert
  to public
  with check (public.can_author_courses((select auth.uid())));
