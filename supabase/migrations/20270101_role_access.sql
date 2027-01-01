-- =============================================================================
-- Who may read and change what, brought in line with lib/permissions.ts
-- =============================================================================
-- Run once. Undo with 20270101_role_access_rollback.sql. Nobody's data changes.
--
-- 1. Approved schools' contact details and our review notes were readable by
--    anybody, signed in or not: the row rule says "approved schools are public"
--    and every column came with the row. The site reads schools through its
--    server, so the browser's roles keep the public columns only. The same for
--    the join codes of cohorts.
-- 2. "Platform admin" in the database means an ACTIVE super admin. The unused
--    platform_role values (support, partnerships ...) no longer count as one.
-- 3. A school's own course is read by the people who run the school and its
--    cohorts, its author, and learners in a cohort that has it. Not by every
--    viewer and instructor on the team.
-- 4. A course can be filed under a school only by somebody who teaches there
--    or runs it.
begin;

-- 1 ---------------------------------------------------------------------------
revoke select on public.institutions from anon, authenticated;
grant select (
  id, name, slug, type, description, logo_url, banner_url, accent_color, website,
  country, state, lga, status, verified_at, terminology_pack, created_at, updated_at, created_by
) on public.institutions to anon, authenticated;

-- A cohort's join code was readable by every learner in it and every viewer on
-- the team. It goes through the server, to those who run the cohort.
revoke select on public.cohorts from anon, authenticated;
grant select (
  id, program_id, name, slug, description, enrollment_mode, seat_limit, access_code_expires_at,
  access_code_max_uses, access_code_uses, start_date, end_date, enrollment_start_date, enrollment_end_date,
  status, default_sponsorship, allow_late_enrollment, send_welcome_email, send_reminder_emails, created_by,
  created_at, updated_at, code_expires_at, code_max_uses
) on public.cohorts to anon, authenticated;
-- (A column added to either table later is not readable by browsers until it is granted.)

-- 2 ---------------------------------------------------------------------------
create or replace function public.is_platform_admin(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1 from public.users
    where id = p_user_id
      and is_super_admin is true
      and status = 'active'::public.user_status
  );
$function$;

-- 3 ---------------------------------------------------------------------------
create or replace function public.can_read_course(p_course uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1 from public.courses co
    where co.id = p_course
      and (
        co.instructor_id = p_user
        or public.is_platform_admin(p_user)
        or (co.status = 'published'::public.course_status and co.institution_id is null)
        or (
          co.status = 'published'::public.course_status
          and (
            exists (
              select 1 from public.institution_members im
              where im.institution_id = co.institution_id
                and im.user_id = p_user
                and im.status::text = 'active'
                and im.role::text in ('institution_admin', 'program_manager', 'facilitator')
            )
            or exists (
              select 1
              from public.cohort_members cm
              join public.cohorts c on c.id = cm.cohort_id
              join public.program_courses pc on pc.program_id = c.program_id
              where pc.course_id = co.id
                and cm.user_id = p_user
                and cm.status::text in ('active', 'completed')
            )
          )
        )
      )
  );
$function$;

-- 4 ---------------------------------------------------------------------------
create or replace function public.courses_check_school()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  -- The server's own key, and a change that leaves the school as it was.
  if (select auth.uid()) is null
     or new.institution_id is null
     or (tg_op = 'UPDATE' and new.institution_id is not distinct from old.institution_id) then
    return new;
  end if;
  if public.is_platform_admin((select auth.uid())) or exists (
    select 1 from public.institution_members im
    where im.institution_id = new.institution_id
      and im.user_id = (select auth.uid())
      and im.status::text = 'active'
      and im.role::text in ('institution_admin', 'program_manager', 'instructor')
  ) then
    return new;
  end if;
  raise exception 'This course cannot be filed under that school' using errcode = '42501';
end;
$function$;

revoke execute on function public.courses_check_school() from public, anon, authenticated;
drop trigger if exists courses_check_school on public.courses;
create trigger courses_check_school before insert or update of institution_id on public.courses
  for each row execute function public.courses_check_school();

commit;

-- Check afterwards:
--   as anon:  select contact_email from institutions limit 1;   -> permission denied
--   as anon:  select name from institutions limit 1;            -> a name
