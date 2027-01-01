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
--    cohorts, its author, learners in a cohort that has it, and who bought it.
--    Not by every viewer and instructor on the team.
-- 4. A course can be filed under a school only by somebody who teaches there
--    or runs it.
-- 5. A school always has an admin. Two who remove each other at the same moment
--    are taken one after the other, and the second is refused.
-- 6. Being made an instructor by a school opens the instructor's area, and losing
--    that place closes it again, in the same step. Somebody who was an
--    instructor before keeps it. Their courses at the school are handed over first.
-- 7. A certificate keeps the name of who taught the course when it was earned.
begin;
-- One of the steps waits for everybody reading the team table, and everybody
-- after it waits behind it. Give up instead: if this says "lock timeout",
-- nothing was changed. Run the file again.
set local lock_timeout = '3s';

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
              select 1 from public.course_purchases cp
              where cp.course_id = co.id
                and cp.user_id = p_user
                and cp.status::text = 'successful'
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
declare
  filed boolean := tg_op = 'INSERT' or new.institution_id is distinct from old.institution_id;
  handed_over boolean := tg_op = 'UPDATE' and new.instructor_id is distinct from old.instructor_id;
begin
  if new.institution_id is null or not (filed or handed_over) then
    return new;
  end if;

  -- Handed over, by anybody: to somebody who teaches there, and who is not
  -- leaving at this moment (see teaching_follows_place, which takes the same lock).
  if handed_over then
    perform 1 from public.users where id = new.instructor_id for update;
    if not exists (
      select 1 from public.institution_members im
      where im.institution_id = new.institution_id
        and im.user_id = new.instructor_id
        and im.status::text = 'active'
        and im.role::text = 'instructor'
    ) then
      raise exception 'not_an_instructor_here' using errcode = 'P0001';
    end if;
  end if;

  -- Filed under a school from a browser: by somebody who teaches there or runs
  -- it. (Nobody signed in: the server's own key.)
  if filed and (select auth.uid()) is not null
     and not public.is_platform_admin((select auth.uid()))
     and not exists (
       select 1 from public.institution_members im
       where im.institution_id = new.institution_id
         and im.user_id = (select auth.uid())
         and im.status::text = 'active'
         and im.role::text in ('institution_admin', 'program_manager', 'instructor')
     ) then
    raise exception 'This course cannot be filed under that school' using errcode = '42501';
  end if;
  return new;
end;
$function$;

revoke execute on function public.courses_check_school() from public, anon, authenticated;
drop trigger if exists courses_check_school on public.courses;
create trigger courses_check_school before insert or update of institution_id, instructor_id on public.courses
  for each row execute function public.courses_check_school();

-- 5 ---------------------------------------------------------------------------
create or replace function public.institution_keeps_an_admin()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  still_admin boolean := false;
begin
  if old.role::text <> 'institution_admin' or old.status::text <> 'active' then
    return coalesce(new, old);
  end if;
  if tg_op = 'UPDATE' then
    still_admin := new.role::text = 'institution_admin' and new.status::text = 'active'
                   and new.institution_id = old.institution_id;
  end if;
  if still_admin then
    return new;
  end if;
  -- One at a time for each school. No row: the school itself is being deleted.
  perform 1 from public.institutions where id = old.institution_id for update;
  if not found then
    return coalesce(new, old);
  end if;
  -- The person's whole account is being deleted: that is not stopped here.
  if tg_op = 'DELETE' and not exists (select 1 from public.users where id = old.user_id) then
    return old;
  end if;
  -- Somebody whose account is closed cannot run a school.
  if not exists (
    select 1
    from public.institution_members m
    join public.users u on u.id = m.user_id
    where m.institution_id = old.institution_id
      and m.id <> old.id
      and m.role::text = 'institution_admin'
      and m.status::text = 'active'
      and u.status = 'active'::public.user_status
  ) then
    raise exception 'last_admin' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$function$;

revoke execute on function public.institution_keeps_an_admin() from public, anon, authenticated;
drop trigger if exists institution_keeps_an_admin on public.institution_members;
create trigger institution_keeps_an_admin before update or delete on public.institution_members
  for each row execute function public.institution_keeps_an_admin();

-- 6 ---------------------------------------------------------------------------
alter table public.institution_members add column if not exists opened_teaching boolean not null default false;
comment on column public.institution_members.opened_teaching is
  'This place made the person an instructor (users.role). It is undone when the place ends.';

create or replace function public.teaching_follows_place()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  teaches boolean := false;
  taught boolean := false;
  next_place uuid;
begin
  -- One change at a time for each person, whichever schools it is about.
  perform 1 from public.users where id = coalesce(new.user_id, old.user_id) for update;

  if tg_op <> 'DELETE' then
    teaches := new.role::text = 'instructor' and new.status::text = 'active';
  end if;
  if tg_op <> 'INSERT' then
    taught := old.opened_teaching;
  end if;

  -- Only its instructor can change a course, so the school's are handed over
  -- before they leave. (Not when the account or the school itself is deleted.)
  if (tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.role::text = 'instructor' and not teaches))
     and exists (select 1 from public.users where id = old.user_id)
     and exists (select 1 from public.institutions where id = old.institution_id)
     and exists (
       select 1 from public.courses
       where institution_id = old.institution_id and instructor_id = old.user_id
     ) then
    raise exception 'has_courses' using errcode = 'P0001';
  end if;

  if teaches then
    update public.users set role = 'instructor'::public.user_role
     where id = new.user_id and role = 'learner'::public.user_role;
    -- Kept as it was, whoever writes it; only the hand-over below sets it from outside.
    new.opened_teaching := found or taught or (pg_trigger_depth() > 1 and new.opened_teaching);
    return new;
  end if;

  -- (When the whole account is being deleted there is nobody left to change.)
  if taught and exists (select 1 from public.users where id = old.user_id) then
    -- Teaching somewhere else as well: that place carries it from now on.
    select id into next_place from public.institution_members
     where user_id = old.user_id and id <> old.id and role::text = 'instructor' and status::text = 'active'
     limit 1;
    if next_place is not null then
      update public.institution_members set opened_teaching = true where id = next_place;
    else
      update public.users set role = 'learner'::public.user_role
       where id = old.user_id and role = 'instructor'::public.user_role;
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  new.opened_teaching := false;
  return new;
end;
$function$;

revoke execute on function public.teaching_follows_place() from public, anon, authenticated;
drop trigger if exists teaching_follows_place on public.institution_members;
create trigger teaching_follows_place before insert or update or delete on public.institution_members
  for each row execute function public.teaching_follows_place();

-- 7 ---------------------------------------------------------------------------
-- A certificate keeps the name of who taught the course when it was earned,
-- whoever looks after the course later.
alter table public.certificates add column if not exists instructor_name text;

create or replace function public.certificate_keeps_instructor()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if tg_op = 'UPDATE' then
    new.instructor_name := old.instructor_name;
  elsif new.course_id is not null then
    new.instructor_name := (
      select u.full_name from public.courses c join public.users u on u.id = c.instructor_id where c.id = new.course_id
    );
  end if;
  return new;
end;
$function$;

revoke execute on function public.certificate_keeps_instructor() from public, anon, authenticated;
drop trigger if exists certificate_keeps_instructor on public.certificates;
-- The ones earned so far: no course has changed hands yet.
update public.certificates ce
   set instructor_name = u.full_name
  from public.courses c join public.users u on u.id = c.instructor_id
 where c.id = ce.course_id and ce.instructor_name is null;
create trigger certificate_keeps_instructor before insert or update on public.certificates
  for each row execute function public.certificate_keeps_instructor();

-- Instructors who joined between the new code going live and this file being
-- run: writing the row once lets the trigger do its work.
update public.institution_members m set role = m.role
 where m.role::text = 'instructor' and m.status::text = 'active'
   and exists (select 1 from public.users u where u.id = m.user_id and u.role = 'learner'::public.user_role);

commit;

-- Check afterwards:
--   as anon:  select contact_email from institutions limit 1;   -> permission denied
--   as anon:  select name from institutions limit 1;            -> a name
