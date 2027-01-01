-- Undo 20270102_teachers.sql. The app goes on working without it: modules are
-- put in order step by step, and only the page checks a course before publishing.
begin;
set local lock_timeout = '3s';

drop trigger if exists courses_check_publish on public.courses;
drop function if exists public.courses_check_publish();

drop trigger if exists lessons_mark_revision on public.lessons;
drop function if exists public.lessons_mark_revision();

drop function if exists public.reorder_modules(uuid, uuid[]);

-- As it was in 20261218_pilot_access_fixes.sql.
create or replace function public.cohorts_keep_program()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if current_user in ('authenticated', 'anon')
     and new.program_id is distinct from old.program_id then
    raise exception 'A cohort cannot be moved to another program'
      using errcode = '42501';
  end if;
  return new;
end
$function$;

commit;
