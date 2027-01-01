-- Undo 20270101_role_access.sql: the rules exactly as they were, with the gaps
-- it closed. Use only if the new rules stop something legitimate.
begin;

grant select on public.institutions to anon, authenticated;
grant select on public.cohorts to anon, authenticated;

create or replace function public.is_platform_admin(p_user_id uuid)
returns boolean
language plpgsql
security definer
as $function$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM users
    WHERE id = p_user_id
    AND (is_super_admin = true OR platform_role IS NOT NULL)
  );
END;
$function$;

create or replace function public.can_read_course(p_course uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
SELECT EXISTS (
  SELECT 1 FROM courses co
  WHERE co.id = p_course
    AND (
      (co.status = 'published' AND co.institution_id IS NULL)
      OR co.instructor_id = p_user
      OR EXISTS (SELECT 1 FROM users u WHERE u.id = p_user AND u.is_super_admin = true)
      OR (
        co.status = 'published'
        AND co.institution_id IS NOT NULL
        AND (
          EXISTS (
            SELECT 1 FROM institution_members im
            WHERE im.institution_id = co.institution_id
              AND im.user_id = p_user
              AND im.status = 'active'
          )
          OR EXISTS (
            SELECT 1
            FROM cohort_members cm
            JOIN cohorts c ON c.id = cm.cohort_id
            JOIN program_courses pc ON pc.program_id = c.program_id
            WHERE pc.course_id = co.id
              AND cm.user_id = p_user
              AND cm.status = 'active'
          )
        )
      )
    )
);
$function$;

drop trigger if exists institution_keeps_an_admin on public.institution_members;
drop function if exists public.institution_keeps_an_admin();
drop trigger if exists teaching_follows_place on public.institution_members;
drop function if exists public.teaching_follows_place();
drop trigger if exists certificate_keeps_instructor on public.certificates;
drop function if exists public.certificate_keeps_instructor();
-- The columns opened_teaching and certificates.instructor_name stay: they do no
-- harm, and the names on certificates would be lost.

drop trigger if exists courses_check_school on public.courses;
drop function if exists public.courses_check_school();

commit;
