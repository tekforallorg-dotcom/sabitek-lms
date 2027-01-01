-- =============================================================================
-- Pages that fit the person: what was chosen, and wishes already understood
-- =============================================================================
-- Run once; safe to run again. Undo with 20270107_adaptive_rollback.sql.
-- Run it before the code that uses it. Without it every page is its default.
--
-- adaptive_preferences  what somebody chose for one page of one of their roles
-- adaptive_defaults     what an organisation chose for everybody with a role
-- adaptive_answers      what a sentence meant, so that nobody pays for it twice.
--                       The sentence itself is not kept, only its fingerprint.
-- All three hold changes ("this first, that hidden"), never content, and are
-- read and written by the server only.
begin;
set local lock_timeout = '3s';

create table if not exists public.adaptive_preferences (
  user_id uuid not null references public.users (id) on delete cascade,
  screen text not null check (screen in ('home', 'report')),
  role text not null check (length(role) <= 40),
  preference jsonb not null check (jsonb_typeof(preference) = 'object' and length(preference::text) <= 4000),
  updated_at timestamptz not null default now(),
  primary key (user_id, screen, role)
);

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

-- The switch. false: the page everybody knows. true: the new one for every
-- organisation. A list of organisation ids: the new one for those. It works
-- within half a minute, without a release.
insert into public.platform_settings (key, value, description, is_public)
values ('adaptive_home', 'false'::jsonb, 'New organisation home: false, true, or a list of organisation ids', false)
on conflict (key) do nothing;

commit;

-- After running, all three should say true:
-- select relname, relrowsecurity and not has_table_privilege('authenticated', oid, 'select') as closed
--   from pg_class where relname in ('adaptive_preferences', 'adaptive_defaults', 'adaptive_answers') and relkind = 'r';
