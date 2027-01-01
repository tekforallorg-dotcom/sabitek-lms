-- =============================================================================
-- One attempt for one set of quiz answers, and two missing indexes
-- =============================================================================
-- Safe to run more than once. Undo with 20270102_lesson_and_quiz_rollback.sql.
-- Nobody's data changes. The site works with or without it: until it is run, a
-- quiz sent twice on a slow line can still be saved as two attempts.
--
-- 1. The quiz page makes an id for each set of answers and sends it again with
--    every retry. The index lets the database refuse a second copy. It is per
--    pupil and lesson, so nobody can use up, or be answered with, an id that
--    belongs to somebody else. Attempts saved before this have no id.
-- 2. The list of a course's lessons was found by reading every lesson on the
--    site, and a lesson's quiz by reading every quiz.
begin;
-- Each step waits for whoever is writing to the table, and everybody after it
-- waits behind it. Give up instead: if this says "lock timeout", nothing was
-- changed. Run the file again.
set local lock_timeout = '3s';

alter table public.quiz_attempts add column if not exists submission_id uuid;

create unique index if not exists quiz_attempts_one_per_submission
  on public.quiz_attempts (user_id, lesson_id, submission_id)
  where submission_id is not null;

create index if not exists idx_lessons_course_order on public.lessons (course_id, lesson_order);
create index if not exists idx_quizzes_lesson_id on public.quizzes (lesson_id);

commit;

-- The data API has to notice the new column before the site can use it.
notify pgrst, 'reload schema';

-- Check afterwards: three rows.
--   select indexname from pg_indexes where indexname in
--     ('quiz_attempts_one_per_submission', 'idx_lessons_course_order', 'idx_quizzes_lesson_id');
