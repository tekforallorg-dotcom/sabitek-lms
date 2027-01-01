-- Undo 20270102_lesson_and_quiz.sql. The site goes on working: it notices that
-- the column is gone. Attempts stay; only the ids of their submissions go.
begin;
set local lock_timeout = '3s';

drop index if exists public.quiz_attempts_one_per_submission;
alter table public.quiz_attempts drop column if exists submission_id;
drop index if exists public.idx_lessons_course_order;
drop index if exists public.idx_quizzes_lesson_id;

commit;

notify pgrst, 'reload schema';
