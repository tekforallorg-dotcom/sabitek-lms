-- =============================================================================
-- Today's lesson: one lesson a teacher puts on every pupil's home screen
-- =============================================================================
-- Run once; safe to run again. Undo with 20270104_todays_lesson_rollback.sql.
--
-- cohort_today        the lesson a class is on today. It is for that day only
--                     (Nigerian time) and is replaced, not collected.
-- cohort_today_opens  who has opened it, so the teacher can see "27 of 40 have
--                     it open". Counts only are shown, never names.
-- Both are written and read by the server only.
begin;
set local lock_timeout = '3s';

create table if not exists public.cohort_today (
  cohort_id uuid primary key references public.cohorts (id) on delete cascade,
  lesson_id uuid not null references public.lessons (id) on delete cascade,
  course_id uuid not null references public.courses (id) on delete cascade,
  day date not null default ((now() at time zone 'Africa/Lagos')::date),
  set_by uuid references public.users (id) on delete set null,
  set_at timestamptz not null default now()
);
create index if not exists cohort_today_lesson_idx on public.cohort_today (lesson_id);

create table if not exists public.cohort_today_opens (
  id uuid not null default gen_random_uuid() unique,
  cohort_id uuid not null references public.cohorts (id) on delete cascade,
  lesson_id uuid not null references public.lessons (id) on delete cascade,
  day date not null,
  user_id uuid not null references public.users (id) on delete cascade,
  opened_at timestamptz not null default now(),
  primary key (cohort_id, lesson_id, day, user_id)
);
create index if not exists cohort_today_opens_user_idx on public.cohort_today_opens (user_id);
create index if not exists cohort_today_opens_lesson_idx on public.cohort_today_opens (lesson_id);

alter table public.cohort_today enable row level security;
alter table public.cohort_today_opens enable row level security;
revoke all on table public.cohort_today, public.cohort_today_opens from anon, authenticated;
grant select, insert, update, delete on table public.cohort_today, public.cohort_today_opens to service_role;

-- A pupil opened a lesson. Counted for each of their classes that is on it today.
create or replace function public.note_lesson_opened(p_user_id uuid, p_lesson_id uuid)
returns void
language sql
security definer
set search_path to ''
as $function$
  insert into public.cohort_today_opens (cohort_id, lesson_id, day, user_id)
  select t.cohort_id, t.lesson_id, t.day, p_user_id
    from public.cohort_today t
    join public.cohort_members m on m.cohort_id = t.cohort_id
   where t.lesson_id = p_lesson_id
     and t.day = (now() at time zone 'Africa/Lagos')::date
     and m.user_id = p_user_id
     and m.status::text in ('active', 'completed')
  on conflict do nothing;
$function$;

revoke execute on function public.note_lesson_opened(uuid, uuid) from public, anon, authenticated;
grant execute on function public.note_lesson_opened(uuid, uuid) to service_role;

commit;
