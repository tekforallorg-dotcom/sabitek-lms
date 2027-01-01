-- Undo 20270105_grades_and_certificates.sql. The site goes on working.
-- The answers taken out of old failed attempts are not put back: nothing reads
-- them there, and they are still in the quizzes.
begin;
set local lock_timeout = '3s';

drop trigger if exists quiz_attempts_hide_answer_key on public.quiz_attempts;
drop function if exists public.quiz_attempts_hide_answer_key();
drop function if exists public.without_answer_key(jsonb);
drop index if exists public.certificates_one_per_program;

commit;
