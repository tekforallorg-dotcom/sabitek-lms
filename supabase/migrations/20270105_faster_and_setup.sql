-- =============================================================================
-- Points when work is saved, AI use held back before it is spent, and whose school it is
-- =============================================================================
-- Safe to run more than once. Undo with 20270105_faster_and_setup_rollback.sql.
-- Run it BEFORE the release that needs it: without it that release gives no AI
-- answers and sets up no schools. The release before it works with it as well.
--
-- 1. Points. A pupil's points were worked out again from all their lessons and
--    quizzes each time a home page opened. They are now given when the work is
--    saved, here in the database, because the lesson page marks a lesson done
--    straight from the browser. The same points as before, once for each lesson
--    and quiz, dated by this clock and not the browser's. Everybody's work so
--    far is filled in once.
-- 2. AI. What a request could cost at most is set aside before it is made, and
--    replaced by what it did cost afterwards, so forty at once cannot pass the
--    day's limit together. What is never settled is charged in full after ten
--    minutes: nobody knows that it cost less.
-- 3. The ten most popular courses are counted here, not by reading every
--    enrolment there has ever been.
-- 4. An approved application keeps the account its school is for, so that a
--    second try can never give the school to whoever has the address by then.
begin;
-- Nobody can finish a lesson or a quiz while this runs (a moment), so none is
-- missed. Give up instead of waiting: if this says "lock timeout", nothing was
-- changed. Run the file again.
set local lock_timeout = '3s';

-- 1 ---------------------------------------------------------------------------
-- Keep the points in step with XP_VALUES in lib/gamification/xp.ts.
-- A pupil's work is never lost over points: if they cannot be written, the work
-- is saved all the same, and running this file again gives them.
create or replace function public.points_for_lesson()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  insert into public.xp_events (user_id, source, points, ref_id, created_at)
  values (new.user_id, 'lesson_complete', 20, new.lesson_id::text, now())
  on conflict (user_id, source, ref_id) do nothing;
  return null;
exception when others then
  raise warning 'points for a lesson were not written: %', sqlerrm;
  return null;
end;
$function$;

create or replace function public.points_for_quiz()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  insert into public.xp_events (user_id, source, points, ref_id, created_at)
  select new.user_id, given.source, given.points, new.lesson_id::text, new.created_at
    from (values ('quiz_pass', 30, 0), ('quiz_perfect', 20, 100)) as given (source, points, from_score)
   where new.score_percentage >= given.from_score
  on conflict (user_id, source, ref_id) do nothing;
  return null;
exception when others then
  raise warning 'points for a quiz were not written: %', sqlerrm;
  return null;
end;
$function$;

revoke execute on function public.points_for_lesson() from public, anon, authenticated;
revoke execute on function public.points_for_quiz() from public, anon, authenticated;

drop trigger if exists points_for_lesson on public.user_progress;
create trigger points_for_lesson after insert or update of completed_at on public.user_progress
  for each row when (new.completed_at is not null)
  execute function public.points_for_lesson();

drop trigger if exists points_for_quiz on public.quiz_attempts;
create trigger points_for_quiz after insert or update of passed, score_percentage on public.quiz_attempts
  for each row when (new.passed)
  execute function public.points_for_quiz();

-- Everybody's work so far, dated when it was done, and never in the future.
insert into public.xp_events (user_id, source, points, ref_id, created_at)
select user_id, 'lesson_complete', 20, lesson_id::text, least(completed_at, now())
  from public.user_progress
 where completed_at is not null
union all
select user_id, 'quiz_pass', 30, lesson_id::text, min(created_at)
  from public.quiz_attempts
 where passed
 group by user_id, lesson_id
union all
select user_id, 'quiz_perfect', 20, lesson_id::text, min(created_at)
  from public.quiz_attempts
 where passed and score_percentage = 100
 group by user_id, lesson_id
on conflict (user_id, source, ref_id) do nothing;
-- A future date would count in every week until then.
update public.xp_events set created_at = now() where created_at > now();

-- Points since a moment, as {"<person>": points}: for these people, or everybody.
create or replace function public.points_since(p_since timestamptz, p_user_ids uuid[] default null)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $function$
  select coalesce(jsonb_object_agg(t.user_id, t.points), '{}'::jsonb)
    from (
      select user_id, sum(points) as points
        from public.xp_events
       where created_at >= p_since
         and (p_user_ids is null or user_id = any (p_user_ids))
       group by user_id
    ) t;
$function$;

revoke execute on function public.points_since(timestamptz, uuid[]) from public, anon, authenticated;
grant execute on function public.points_since(timestamptz, uuid[]) to service_role;

-- 2 ---------------------------------------------------------------------------
create table if not exists public.ai_reservations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  feature text not null,
  tokens integer not null check (tokens >= 0),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes'
);
create index if not exists ai_reservations_user_idx on public.ai_reservations (user_id);

alter table public.ai_reservations enable row level security;
revoke all on table public.ai_reservations from anon, authenticated;
grant select, insert, update, delete on table public.ai_reservations to service_role;

-- May this person make this request today? If so the most it can use is set
-- aside in the same step. {"ok": true, "id", "used"} or {"ok": false, "reason", "used"}:
--   feature_limit, daily_budget   the day's allowance is used up
--   busy                          it would be, if what is under way uses all it may
create or replace function public.reserve_ai_use(
  p_user_id uuid, p_feature text, p_tokens integer, p_call_limit integer, p_token_budget integer
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  -- The same day as in lib/ai/quota.ts: it starts at midnight UTC.
  today timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  spent bigint;
  calls integer;
  held bigint;
  held_calls integer;
  reserved uuid;
begin
  -- One at a time for each person, settling included: otherwise a request that
  -- is settled between the two sums below would be in neither.
  perform pg_advisory_xact_lock(hashtextextended('ai:' || p_user_id::text, 0));

  -- What ran out unsettled is charged as it was set aside, on the day it was made.
  with gone as (
    delete from public.ai_reservations where user_id = p_user_id and expires_at <= now() returning *
  )
  insert into public.ai_usage (id, user_id, feature, model, input_tokens, created_at)
  select id, user_id, feature, 'unsettled', tokens, created_at from gone
  on conflict (id) do nothing;

  select coalesce(sum(input_tokens + cache_read_tokens + output_tokens), 0), count(*) filter (where feature = p_feature)
    into spent, calls
    from public.ai_usage where user_id = p_user_id and created_at >= today;
  select coalesce(sum(tokens), 0), count(*) filter (where feature = p_feature)
    into held, held_calls
    from public.ai_reservations where user_id = p_user_id;

  if spent + p_tokens > p_token_budget then
    return jsonb_build_object('ok', false, 'reason', 'daily_budget', 'used', spent);
  end if;
  if calls >= p_call_limit then
    return jsonb_build_object('ok', false, 'reason', 'feature_limit', 'used', calls);
  end if;
  if spent + held + p_tokens > p_token_budget or calls + held_calls >= p_call_limit then
    return jsonb_build_object('ok', false, 'reason', 'busy', 'used', calls);
  end if;

  insert into public.ai_reservations (user_id, feature, tokens)
  values (p_user_id, p_feature, p_tokens) returning id into reserved;
  return jsonb_build_object('ok', true, 'id', reserved, 'used', calls);
end;
$function$;

-- What the request did use, in place of what was set aside. The record takes the
-- reservation's own id, so settling twice counts once, and one that ran out
-- before it was settled is put right.
create or replace function public.settle_ai_use(
  p_id uuid, p_user_id uuid, p_feature text, p_model text, p_input integer, p_cached integer, p_output integer
)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
begin
  perform pg_advisory_xact_lock(hashtextextended('ai:' || p_user_id::text, 0));
  insert into public.ai_usage as u (id, user_id, feature, model, input_tokens, cache_read_tokens, output_tokens)
  values (p_id, p_user_id, p_feature, p_model, p_input, p_cached, p_output)
  on conflict (id) do update
    set model = excluded.model, input_tokens = excluded.input_tokens,
        cache_read_tokens = excluded.cache_read_tokens, output_tokens = excluded.output_tokens
    where u.model = 'unsettled';
  delete from public.ai_reservations where id = p_id;
end;
$function$;

revoke execute on function public.reserve_ai_use(uuid, text, integer, integer, integer) from public, anon, authenticated;
revoke execute on function public.settle_ai_use(uuid, uuid, text, text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.reserve_ai_use(uuid, text, integer, integer, integer) to service_role;
grant execute on function public.settle_ai_use(uuid, uuid, text, text, integer, integer, integer) to service_role;

-- 3 ---------------------------------------------------------------------------
create or replace function public.popular_courses(p_limit integer)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $function$
  with counted as (
    select e.course_id, count(*) as enrollments
      from public.course_enrollments e
     group by e.course_id
  )
  select jsonb_build_object(
    'courses_with_enrollments', (select count(*) from counted),
    'courses', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'title', t.title, 'thumbnail', coalesce(t.thumbnail_url, ''), 'enrollments', t.enrollments
             ) order by t.enrollments desc, t.title, t.id)
        from (
          select c.id, c.title, c.thumbnail_url, n.enrollments
            from counted n join public.courses c on c.id = n.course_id
           order by n.enrollments desc, c.title, c.id
           limit p_limit
        ) t
    ), '[]'::jsonb)
  );
$function$;

revoke execute on function public.popular_courses(integer) from public, anon, authenticated;
grant execute on function public.popular_courses(integer) to service_role;

-- 4 ---------------------------------------------------------------------------
alter table public.institution_applications add column if not exists applicant_user_id uuid;
comment on column public.institution_applications.applicant_user_id is
  'The account the school is for, written down before the school is made and never looked up again. Kept when the account is deleted: the school then waits for a person to decide.';

commit;

-- The data API has to notice the new functions before the site can use them.
notify pgrst, 'reload schema';

-- Check afterwards: both numbers are 0.
--   select count(*) from user_progress p where completed_at is not null and not exists
--     (select 1 from xp_events x where x.user_id = p.user_id and x.source = 'lesson_complete' and x.ref_id = p.lesson_id::text);
--   select count(*) from quiz_attempts q where passed and not exists
--     (select 1 from xp_events x where x.user_id = q.user_id and x.source = 'quiz_pass' and x.ref_id = q.lesson_id::text);
