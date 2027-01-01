-- Undo 20270104_todays_lesson.sql. Roll the code back first.
begin;
set local lock_timeout = '3s';
drop function if exists public.note_lesson_opened(uuid, uuid);
drop table if exists public.cohort_today_opens;
drop table if exists public.cohort_today;
commit;
