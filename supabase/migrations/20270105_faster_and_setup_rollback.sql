-- Undo 20270105_faster_and_setup.sql. Roll the code back first: the release
-- before it works out points by itself again. Points already given are kept.
begin;
set local lock_timeout = '3s';
drop trigger if exists points_for_lesson on public.user_progress;
drop trigger if exists points_for_quiz on public.quiz_attempts;
drop function if exists public.points_for_lesson();
drop function if exists public.points_for_quiz();
drop function if exists public.points_since(timestamptz, uuid[]);
drop function if exists public.reserve_ai_use(uuid, text, integer, integer, integer);
drop function if exists public.settle_ai_use(uuid, uuid, text, text, integer, integer, integer);
drop table if exists public.ai_reservations;
drop function if exists public.popular_courses(integer);
alter table public.institution_applications drop column if exists applicant_user_id;
commit;
notify pgrst, 'reload schema';
