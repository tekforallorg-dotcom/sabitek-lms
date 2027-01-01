-- =============================================================================
-- Answer keys out of failed attempts, and one certificate for one program
-- =============================================================================
-- Run BEFORE the code that goes with it. The site as it was before goes on
-- working. Safe to run again. Undo with
-- 20270105_grades_and_certificates_rollback.sql.
--
-- 1. A pupil can read their own quiz attempts. An attempt that did not pass had
--    the right answers and explanations in it, so a failed quiz could be passed
--    by copying. From here on the database leaves them out.
-- 2. They are taken out of the attempts already saved. Scores, and which
--    questions were wrong, stay: those are what the teacher's figures are
--    counted from. The answers are still where they belong, in the quiz.
-- 3. Two runs of the nightly job at the same moment cannot give a pupil the same
--    program certificate twice, and it notes who has been emailed about it.
--
-- Each step is saved by itself. Step 1 waits for whoever is handing in a quiz,
-- and holds up the others for a moment only. Step 2 does not hold up anybody: it
-- locks old failed attempts, one by one, and nothing else ever changes those. It
-- is one statement because there are few of them today. Step 3 cannot undo the
-- first two.
--
-- "lock timeout" means that step changed nothing. Run the file again.

-- 1 ---------------------------------------------------------------------------
begin;
set local lock_timeout = '3s';

create or replace function public.without_answer_key(p_answers jsonb)
returns jsonb
language sql
immutable
set search_path to ''
as $function$
  select case
    when jsonb_typeof(p_answers) is distinct from 'array' then p_answers
    else coalesce(
      (select jsonb_agg(case when jsonb_typeof(a.answer) = 'object' then a.answer - 'correct_answer' - 'explanation' else a.answer end order by a.place)
         from jsonb_array_elements(p_answers) with ordinality as a (answer, place)),
      '[]'::jsonb)
  end;
$function$;

create or replace function public.quiz_attempts_hide_answer_key()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if new.passed is not true then
    new.answers := public.without_answer_key(new.answers);
  end if;
  return new;
end;
$function$;

revoke execute on function public.without_answer_key(jsonb) from public, anon, authenticated;
revoke execute on function public.quiz_attempts_hide_answer_key() from public, anon, authenticated;

drop trigger if exists quiz_attempts_hide_answer_key on public.quiz_attempts;
create trigger quiz_attempts_hide_answer_key
  before insert or update of answers, passed on public.quiz_attempts
  for each row execute function public.quiz_attempts_hide_answer_key();

commit;

-- 2 ---------------------------------------------------------------------------
begin;
set local lock_timeout = '3s';

update public.quiz_attempts
   set answers = public.without_answer_key(answers)
 where passed is not true
   and answers is distinct from public.without_answer_key(answers);

commit;

-- 3 ---------------------------------------------------------------------------
begin;
set local lock_timeout = '3s';

alter table public.cohort_members add column if not exists completion_emailed_at timestamptz;
comment on column public.cohort_members.completion_emailed_at is
  'When the learner was told by email that they finished the program. Empty: not yet, and tried again for a week.';

create unique index if not exists certificates_one_per_program
  on public.certificates (user_id, program_id)
  where kind = 'program';

commit;

-- The data API has to notice the new column before the site can use it.
notify pgrst, 'reload schema';

-- Check afterwards: 0, 1, 1.
--   select count(*) from public.quiz_attempts where not passed and answers::text ~ '"(correct_answer|explanation)"';
--   select count(*) from pg_indexes where indexname = 'certificates_one_per_program';
--   select count(*) from information_schema.columns where table_name = 'cohort_members' and column_name = 'completion_emailed_at';
-- If step 3 says "could not create unique index", somebody has two certificates
-- for one program. Nothing of step 3 was changed. Find them, then run it again:
--   select user_id, program_id, count(*) from public.certificates
--    where kind = 'program' group by 1, 2 having count(*) > 1;
