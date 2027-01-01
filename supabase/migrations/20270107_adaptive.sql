-- =============================================================================
-- Pages that fit the person: what was chosen, and wishes already understood
-- =============================================================================
-- Run once; safe to run again. Undo with 20270107_adaptive_rollback.sql.
-- Run it before the code that uses it. Without it every page is its default.
--
-- adaptive_preferences  what somebody chose for one page, in one organisation and role
-- adaptive_defaults     what an organisation chose for everybody with a role
-- adaptive_answers      what a sentence meant, so that nobody pays for it twice.
--                       The sentence itself is not kept, only its fingerprint.
-- organisation_home     the figures of an organisation's home page, counted here in
--                       one go instead of row by row in the site.
-- The tables hold changes ("this first, that hidden"), never content, and are
-- read and written by the server only.
begin;
set local lock_timeout = '3s';

create table if not exists public.adaptive_preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  -- Empty for somebody who learns on their own.
  institution_id uuid references public.institutions (id) on delete cascade,
  screen text not null check (screen in ('home', 'report')),
  role text not null check (length(role) <= 40),
  preference jsonb not null check (jsonb_typeof(preference) = 'object' and length(preference::text) <= 4000),
  updated_at timestamptz not null default now(),
  constraint adaptive_preferences_one unique nulls not distinct (user_id, institution_id, screen, role)
);
create index if not exists adaptive_preferences_institution_idx on public.adaptive_preferences (institution_id);

create table if not exists public.adaptive_defaults (
  institution_id uuid not null references public.institutions (id) on delete cascade,
  screen text not null check (screen in ('home', 'report')),
  role text not null check (length(role) <= 40),
  preference jsonb not null check (jsonb_typeof(preference) = 'object' and length(preference::text) <= 4000),
  set_by uuid references public.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (institution_id, screen, role)
);
create index if not exists adaptive_defaults_set_by_idx on public.adaptive_defaults (set_by);

create table if not exists public.adaptive_answers (
  key text primary key check (key ~ '^[0-9a-f]{64}$'),
  answer jsonb not null check (jsonb_typeof(answer) = 'object' and length(answer::text) <= 1000),
  created_at timestamptz not null default now()
);
create index if not exists adaptive_answers_created_idx on public.adaptive_answers (created_at);

alter table public.adaptive_preferences enable row level security;
alter table public.adaptive_defaults enable row level security;
alter table public.adaptive_answers enable row level security;
revoke all on table public.adaptive_preferences, public.adaptive_defaults, public.adaptive_answers from anon, authenticated;
grant select, insert, update, delete on table public.adaptive_preferences, public.adaptive_defaults, public.adaptive_answers to service_role;

-- The figures of one organisation's home. With p_facilitator, only the cohorts
-- that person runs. The server decides who may ask, and for whom.
create or replace function public.organisation_home(p_institution uuid, p_since timestamptz, p_facilitator uuid default null)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $function$
  with programmes as (
    select p.id, p.name, p.status::text as status, p.start_date, p.end_date
      from public.programs p
     where p.institution_id = p_institution and p.status <> 'archived'
  ), teaches as (
    select pc.program_id, pc.course_id
      from public.program_courses pc join programmes p on p.id = pc.program_id
  ), groups as (
    select c.id, c.name, c.program_id, p.name as program, c.start_date,
           exists (select 1 from public.cohort_facilitators f where f.cohort_id = c.id) as led
      from public.cohorts c join programmes p on p.id = c.program_id
     where c.status in ('active', 'draft')
       and (p_facilitator is null
            or exists (select 1 from public.cohort_facilitators f where f.cohort_id = c.id and f.user_id = p_facilitator))
  ), places as (
    select m.cohort_id, m.user_id,
           exists (
             select 1 from public.user_progress u join teaches t on t.course_id = u.course_id
              where u.user_id = m.user_id and t.program_id = g.program_id and u.completed_at >= p_since
           ) as learned,
           exists (select 1 from public.class_accounts a where a.user_id = m.user_id and a.institution_id = p_institution) as class_login
      from public.cohort_members m join groups g on g.id = m.cohort_id
     where m.status in ('active', 'completed')
  ), held as (
    select cohort_id, count(*) as places, count(*) filter (where learned) as learned, count(*) filter (where class_login) as logins
      from places group by cohort_id
  ), waiting as (
    select m.cohort_id, count(*) as people, min(coalesce(m.applied_at, m.created_at)) as since
      from public.cohort_members m join groups g on g.id = m.cohort_id
     where m.status = 'pending_approval'
     group by m.cohort_id
  )
  select jsonb_build_object(
    'programmes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'name', p.name, 'status', p.status, 'start', p.start_date, 'end', p.end_date,
               'has_courses', exists (select 1 from teaches t where t.program_id = p.id),
               'has_cohort', exists (select 1 from groups g where g.program_id = p.id)
             ) order by p.end_date nulls last, p.name, p.id)
        from programmes p), '[]'::jsonb),
    -- Always the same order: a list that reshuffles has to be read again every time.
    'cohorts', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', g.id, 'name', g.name, 'program', g.program, 'start', g.start_date, 'led', g.led,
               'places', coalesce(h.places, 0), 'learned', coalesce(h.learned, 0), 'logins', coalesce(h.logins, 0),
               'waiting', coalesce(w.people, 0), 'waiting_since', w.since
             ) order by g.start_date nulls last, g.name, g.id)
        from groups g left join held h on h.cohort_id = g.id left join waiting w on w.cohort_id = g.id), '[]'::jsonb),
    -- People, each once however many cohorts they are in.
    'learners', (select count(distinct user_id) from places),
    'learned', (select count(distinct user_id) from places where learned)
  );
$function$;

revoke execute on function public.organisation_home(uuid, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.organisation_home(uuid, timestamptz, uuid) to service_role;

-- The switch. false: the page everybody knows. true: the new one for every
-- organisation. A list of organisation ids: the new one for those. It works
-- within half a minute, without a release.
insert into public.platform_settings (key, value, description, is_public)
values ('adaptive_home', 'false'::jsonb, 'New organisation home: false, true, or a list of organisation ids', false),
       ('adaptive_ai', 'false'::jsonb, 'May a wish about a page that the rules do not understand be sent to the AI: true or false', false)
on conflict (key) do nothing;

commit;

notify pgrst, 'reload schema';

-- After running, all three should say true:
-- select relname, relrowsecurity and not has_table_privilege('authenticated', oid, 'select') as closed
--   from pg_class where relname in ('adaptive_preferences', 'adaptive_defaults', 'adaptive_answers') and relkind = 'r';
