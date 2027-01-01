-- =============================================================================
-- Answer keys out of failed attempts, and one certificate for one program
-- =============================================================================
-- Run once; safe to run again. Undo with 20270105_grades_and_certificates_rollback.sql.
-- The site works with or without it, and so does the site as it was before.
--
-- 1. A pupil can read their own quiz attempts. An attempt that did not pass had
--    the right answers and explanations in it, so a failed quiz could be passed
--    by copying. From here on the database leaves them out, and it takes them out
--    of the attempts already saved. Scores, and which questions were wrong, stay:
--    those are what the teacher's figures are counted from. The answers
--    themselves are still where they belong, in the quiz.
-- 2. Two runs of the nightly job at the same moment cannot give a pupil the same
--    program certificate twice.
--
-- Before running, this should give no rows. If it does, tell the developer: step
-- 2 would stop, and nothing would be changed.
--   select user_id, program_id, count(*) from public.certificates
--    where kind = 'program' group by 1, 2 having count(*) > 1;
begin;
-- Give up rather than hold everybody up: if this says "lock timeout", nothing
-- was changed. Run the file again.
set local lock_timeout = '3s';

-- 1 ---------------------------------------------------------------------------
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

-- The attempts saved before today.
update public.quiz_attempts
   set answers = public.without_answer_key(answers)
 where passed is not true
   and answers is distinct from public.without_answer_key(answers);

-- 2 ---------------------------------------------------------------------------
create unique index if not exists certificates_one_per_program
  on public.certificates (user_id, program_id)
  where kind = 'program';

commit;

-- Check afterwards: 0, then 1.
--   select count(*) from public.quiz_attempts where not passed and answers::text ~ '"(correct_answer|explanation)"';
--   select count(*) from pg_indexes where indexname = 'certificates_one_per_program';
