-- =============================================================================
-- Places in a class, invites, and which classes a facilitator runs
-- =============================================================================
-- Run once, after 20261219_class_accounts.sql and 20270101_role_access.sql.
-- Safe to run again. Undo with 20270103_classes_and_invites_rollback.sql.
--
-- 1. A class is never fuller than its seat limit, and the limit is never lower than
--    its pupils. Every way in counted first and wrote afterwards, so two pupils
--    could both take the last place.
-- 2. An invite is used and the place given in one step, so an invite for one
--    person admits one person.
-- 3. A staff invite sent to an address is accepted by somebody who has shown the
--    address is theirs (confirmed it by email), whoever the link was forwarded to.
-- 4. A facilitator runs the classes they have been put on, not every class of
--    the school.
-- 5. A course filed under a school belongs to somebody who is on its team at that
--    moment (the check hand-over already had).
-- 6. A question about a lesson is asked by somebody learning that course.
begin;
-- Give up rather than hold everybody up: if this says "lock timeout", nothing
-- was changed. Run the file again.
set local lock_timeout = '3s';

-- 1 ---------------------------------------------------------------------------
create or replace function public.cohort_keeps_its_seats()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_limit integer;
  v_used integer;
begin
  -- The same three states as enroll_class_account and the app's own counts.
  if new.status::text not in ('active', 'pending_approval', 'invited') then
    return new;
  end if;
  -- Already holding a seat here: approving somebody who waits takes no new one.
  if tg_op = 'UPDATE' and old.cohort_id = new.cohort_id
     and old.status::text in ('active', 'pending_approval', 'invited') then
    return new;
  end if;

  -- One at a time for each class.
  select seat_limit into v_limit from public.cohorts where id = new.cohort_id for no key update;
  if v_limit is null then
    return new;
  end if;
  select count(*) into v_used
    from public.cohort_members
   where cohort_id = new.cohort_id
     and id <> new.id
     and status::text in ('active', 'pending_approval', 'invited');
  if v_used >= v_limit then
    raise exception 'class_full' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

revoke execute on function public.cohort_keeps_its_seats() from public, anon, authenticated;
drop trigger if exists cohort_keeps_its_seats on public.cohort_members;
create trigger cohort_keeps_its_seats before insert or update of status, cohort_id on public.cohort_members
  for each row execute function public.cohort_keeps_its_seats();

-- The limit itself cannot go below the pupils who are in.
create or replace function public.cohort_seats_cover_its_members()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_used integer;
begin
  -- The class's row is held from here on, and a pupil joining waits for it.
  if new.seat_limit is null or (old.seat_limit is not null and new.seat_limit >= old.seat_limit) then
    return new;
  end if;
  select count(*) into v_used
    from public.cohort_members
   where cohort_id = new.id and status::text in ('active', 'pending_approval', 'invited');
  if new.seat_limit < v_used then
    raise exception 'seats_taken' using errcode = 'P0001', detail = v_used::text;
  end if;
  return new;
end;
$function$;

revoke execute on function public.cohort_seats_cover_its_members() from public, anon, authenticated;
drop trigger if exists cohort_seats_cover_its_members on public.cohorts;
create trigger cohort_seats_cover_its_members before update of seat_limit on public.cohorts
  for each row execute function public.cohort_seats_cover_its_members();

-- Putting a pupil who was here before back in their class: as it was, with the
-- locks taken in the order a pupil joining by themselves takes them.
create or replace function public.add_class_account_to_cohort(
  p_user_id uuid,
  p_cohort_id uuid,
  p_institution_id uuid,
  p_actor uuid,
  p_sponsorship text
)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_limit integer;
  v_used integer;
  v_status text;
begin
  -- The school, their own row if they were here before, then the class: a pupil who
  -- comes back by the class link at this moment holds their row and waits for the class.
  perform 1 from institutions i where i.id = p_institution_id for no key update;
  select cm.status::text
    into v_status
    from cohort_members cm
   where cm.cohort_id = p_cohort_id and cm.user_id = p_user_id
     for update;

  select c.seat_limit
    into v_limit
    from cohorts c
    join programs p on p.id = c.program_id
   where c.id = p_cohort_id
     and p.institution_id = p_institution_id
     for update of c;
  if not found then
    return 'no_cohort';
  end if;

  if not exists (
    select 1 from class_accounts ca where ca.user_id = p_user_id and ca.institution_id = p_institution_id
  ) then
    return 'not_class_account';
  end if;

  -- Holding a seat: nothing to add.
  if v_status in ('active', 'pending_approval', 'invited') then
    return 'already_member';
  end if;
  -- Finished with the class: they stay on its completed list, and the caller is told so.
  if v_status = 'completed' then
    return 'completed';
  end if;

  if v_limit is not null then
    select count(*)
      into v_used
      from cohort_members cm
     where cm.cohort_id = p_cohort_id
       and cm.status in ('active', 'pending_approval', 'invited');
    if v_used >= v_limit then
      return 'class_full';
    end if;
  end if;

  if v_status is not null then
    -- They were taken out of this class, or left it: the same row comes back, without what was
    -- written down about their leaving.
    update cohort_members
       set status = 'active',
           joined_at = now(),
           invited_by = p_actor,
           removed_at = null,
           removed_by = null,
           removal_reason = null,
           withdrawn_at = null,
           withdrawal_reason = null
     where cohort_id = p_cohort_id and user_id = p_user_id;
  else
    insert into cohort_members (cohort_id, user_id, status, sponsorship, invited_by, joined_at)
    values (
      p_cohort_id,
      p_user_id,
      'active',
      coalesce(p_sponsorship, 'institution_sponsored')::sponsorship_type,
      p_actor,
      now()
    );
  end if;
  return 'added';
end;
$function$;


-- 2 ---------------------------------------------------------------------------
-- A pupil takes a place with a class invite. The answer is in "result":
--   joined, already_member, not_found, invite_closed, class_closed, class_full
create or replace function public.claim_cohort_invite(p_token text, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_invite public.cohort_invites%rowtype;
  v_cohort public.cohorts%rowtype;
  v_member public.cohort_members%rowtype;
  v_waits boolean;
begin
  select * into v_invite from public.cohort_invites where token = p_token for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  -- Opening the link a second time changes nothing and uses nothing up.
  select * into v_member from public.cohort_members where cohort_id = v_invite.cohort_id and user_id = p_user_id;
  if found then
    return jsonb_build_object('result', 'already_member', 'member', to_jsonb(v_member));
  end if;

  if v_invite.status::text <> 'ACTIVE'
     or (v_invite.expires_at is not null and v_invite.expires_at <= now())
     or (v_invite.max_uses is not null and v_invite.use_count >= v_invite.max_uses) then
    return jsonb_build_object('result', 'invite_closed');
  end if;

  select * into v_cohort from public.cohorts where id = v_invite.cohort_id for no key update;
  if v_cohort.status::text <> 'active' or not exists (
    select 1 from public.programs p join public.institutions i on i.id = p.institution_id
    where p.id = v_cohort.program_id and i.status::text = 'approved'
  ) then
    return jsonb_build_object('result', 'class_closed');
  end if;
  v_waits := v_cohort.enrollment_mode::text = 'approval_required';

  insert into public.cohort_members (cohort_id, user_id, status, sponsorship, applied_at, joined_at)
  values (
    v_cohort.id,
    p_user_id,
    (case when v_waits then 'pending_approval' else 'active' end)::public.cohort_member_status,
    coalesce(v_cohort.default_sponsorship, 'institution_sponsored'::public.sponsorship_type),
    case when v_waits then now() end,
    case when v_waits then null else now() end
  )
  returning * into v_member;

  update public.cohort_invites set use_count = use_count + 1 where id = v_invite.id;
  return jsonb_build_object('result', 'joined', 'member', to_jsonb(v_member), 'invite_id', v_invite.id);
exception
  when unique_violation then
    -- They came in another way at the same moment.
    select * into v_member from public.cohort_members where cohort_id = v_invite.cohort_id and user_id = p_user_id;
    return jsonb_build_object('result', 'already_member', 'member', to_jsonb(v_member));
  when raise_exception then
    if sqlerrm = 'class_full' then
      -- Full because they themselves took the last seat another way.
      select * into v_member from public.cohort_members where cohort_id = v_invite.cohort_id and user_id = p_user_id;
      if found then
        return jsonb_build_object('result', 'already_member', 'member', to_jsonb(v_member));
      end if;
      return jsonb_build_object('result', 'class_full');
    end if;
    raise;
end;
$function$;

revoke execute on function public.claim_cohort_invite(text, uuid) from public, anon, authenticated;
grant execute on function public.claim_cohort_invite(text, uuid) to service_role;

-- 3 ---------------------------------------------------------------------------
-- Somebody takes their place on a school's team. The answer is in "result":
--   joined, already_member, on_team, not_found, invite_closed, school_closed,
--   other_address, unconfirmed
create or replace function public.claim_staff_invite(p_token text, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_invite public.institution_invites%rowtype;
  v_member public.institution_members%rowtype;
  v_email text;
  v_confirmed timestamptz;
begin
  select * into v_invite from public.institution_invites where token = p_token for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  select * into v_member from public.institution_members
   where institution_id = v_invite.institution_id and user_id = p_user_id for update;
  if found and v_member.status::text = 'active' then
    return jsonb_build_object(
      'result', case when v_member.role = v_invite.role then 'already_member' else 'on_team' end,
      'role', v_member.role
    );
  end if;

  -- (An old invite without an address would admit whoever holds the link.)
  if v_invite.status::text <> 'ACTIVE'
     or v_invite.email is null
     or (v_invite.expires_at is not null and v_invite.expires_at <= now())
     or (v_invite.max_uses is not null and v_invite.use_count >= v_invite.max_uses) then
    return jsonb_build_object('result', 'invite_closed');
  end if;
  if not exists (
    select 1 from public.institutions where id = v_invite.institution_id and status::text = 'approved'
  ) then
    return jsonb_build_object('result', 'school_closed');
  end if;

  -- The address they sign in with now, not the copy on the profile.
  select lower(email), email_confirmed_at into v_email, v_confirmed from auth.users where id = p_user_id;
  if v_email is distinct from lower(btrim(v_invite.email)) then
    return jsonb_build_object('result', 'other_address');
  end if;
  if v_confirmed is null then
    return jsonb_build_object('result', 'unconfirmed');
  end if;

  if v_member.id is not null then
    update public.institution_members
       set status = 'active', role = v_invite.role, accepted_at = now(),
           suspended_at = null, suspended_by = null, suspension_reason = null
     where id = v_member.id
    returning * into v_member;
  else
    insert into public.institution_members (institution_id, user_id, role, status, invited_by, invited_at, accepted_at)
    values (v_invite.institution_id, p_user_id, v_invite.role, 'active', v_invite.created_by, v_invite.created_at, now())
    returning * into v_member;
  end if;

  update public.institution_invites
     set use_count = use_count + 1,
         status = case when max_uses is not null and use_count + 1 >= max_uses
                       then 'EXHAUSTED'::public.cohort_invite_status else status end
   where id = v_invite.id;
  return jsonb_build_object(
    'result', 'joined', 'role', v_member.role, 'member_id', v_member.id, 'institution_id', v_invite.institution_id
  );
end;
$function$;

revoke execute on function public.claim_staff_invite(text, uuid) from public, anon, authenticated;
grant execute on function public.claim_staff_invite(text, uuid) to service_role;

-- 4 ---------------------------------------------------------------------------
create table if not exists public.cohort_facilitators (
  cohort_id uuid not null references public.cohorts (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  added_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (cohort_id, user_id)
);
comment on table public.cohort_facilitators is
  'The classes each facilitator runs. Written only by the server; admins and programme managers run every class without a row here.';
create index if not exists cohort_facilitators_user_idx on public.cohort_facilitators (user_id);

alter table public.cohort_facilitators enable row level security;
revoke all on table public.cohort_facilitators from anon, authenticated;
grant select, insert, update, delete on table public.cohort_facilitators to service_role;

-- Only a facilitator of the school that has the class.
create or replace function public.cohort_facilitators_check()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  -- Waits for somebody who is being taken off the team at this moment.
  perform 1 from public.users where id = new.user_id for update;
  if not exists (
    select 1
    from public.cohorts c
    join public.programs p on p.id = c.program_id
    join public.institution_members im on im.institution_id = p.institution_id
    where c.id = new.cohort_id
      and im.user_id = new.user_id
      and im.status::text = 'active'
      and im.role::text = 'facilitator'
  ) then
    raise exception 'not_a_facilitator_here' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

revoke execute on function public.cohort_facilitators_check() from public, anon, authenticated;
drop trigger if exists cohort_facilitators_check on public.cohort_facilitators;
create trigger cohort_facilitators_check before insert or update on public.cohort_facilitators
  for each row execute function public.cohort_facilitators_check();

-- Somebody who stops being a facilitator of the school stops running its classes,
-- and does not get them back by being made one again.
create or replace function public.classes_follow_facilitator()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if old.role::text <> 'facilitator' then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.role::text = 'facilitator' and new.status::text = 'active'
     and new.institution_id = old.institution_id and new.user_id = old.user_id then
    return null;
  end if;
  delete from public.cohort_facilitators cf
   using public.cohorts c, public.programs p
   where cf.user_id = old.user_id
     and c.id = cf.cohort_id
     and p.id = c.program_id
     and p.institution_id = old.institution_id;
  return null;
end;
$function$;

revoke execute on function public.classes_follow_facilitator() from public, anon, authenticated;
drop trigger if exists classes_follow_facilitator on public.institution_members;
create trigger classes_follow_facilitator after update or delete on public.institution_members
  for each row execute function public.classes_follow_facilitator();

-- The database's own rule for who works with a class's members.
create or replace function public.can_manage_cohort(p_user_id uuid, p_cohort_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1
    from public.institution_members im
    join public.programs p on p.institution_id = im.institution_id
    join public.cohorts c on c.program_id = p.id
    where im.user_id = p_user_id
      and c.id = p_cohort_id
      and im.status::text = 'active'
      and (
        im.role::text in ('institution_admin', 'program_manager')
        or (
          im.role::text = 'facilitator'
          and exists (
            select 1 from public.cohort_facilitators cf where cf.cohort_id = c.id and cf.user_id = p_user_id
          )
        )
      )
  );
$function$;

-- Changing the class itself (its seats, its code, whether it is open) is for
-- those who manage the programme, as on the page.
drop policy if exists "Cohort managers can update cohorts" on public.cohorts;
create policy "Cohort managers can update cohorts" on public.cohorts for update
  using (public.can_manage_program((select auth.uid()), program_id));

-- Reading, the same: whoever works with the class, and who is in it. Invites hold
-- the key to the class, so they are for those who run it.
drop policy if exists "Program members can view cohorts" on public.cohorts;
create policy "Program members can view cohorts" on public.cohorts for select
  using (public.can_manage_cohort((select auth.uid()), id) or public.is_cohort_member((select auth.uid()), id));
drop policy if exists cohort_invites_select_staff on public.cohort_invites;
create policy cohort_invites_select_staff on public.cohort_invites for select
  using (public.can_manage_cohort((select auth.uid()), cohort_id));

-- 5 ---------------------------------------------------------------------------
create or replace function public.courses_check_school()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  filed boolean := tg_op = 'INSERT' or new.institution_id is distinct from old.institution_id;
  handed_over boolean := tg_op = 'UPDATE' and new.instructor_id is distinct from old.instructor_id;
begin
  if new.institution_id is null or not (filed or handed_over) then
    return new;
  end if;

  -- The school, then the person: the order a change of the team takes them in.
  perform 1 from public.institutions where id = new.institution_id for key share;
  -- Not somebody who is leaving at this moment (teaching_follows_place takes the same lock).
  perform 1 from public.users where id = new.instructor_id for update;

  -- Handed over, by anybody: to somebody who teaches there.
  if handed_over and not exists (
    select 1 from public.institution_members im
    where im.institution_id = new.institution_id
      and im.user_id = new.instructor_id
      and im.status::text = 'active'
      and im.role::text = 'instructor'
  ) then
    raise exception 'not_an_instructor_here' using errcode = 'P0001';
  end if;

  -- Filed under a school: it belongs to somebody who teaches there or runs it,
  -- and from a browser it is filed by such a person.
  if filed and not public.is_platform_admin(new.instructor_id) and not exists (
    select 1 from public.institution_members im
    where im.institution_id = new.institution_id
      and im.user_id = new.instructor_id
      and im.status::text = 'active'
      and im.role::text in ('institution_admin', 'program_manager', 'instructor')
  ) then
    raise exception 'This course cannot be filed under that school' using errcode = '42501';
  end if;
  if filed and (select auth.uid()) is not null
     and not public.is_platform_admin((select auth.uid()))
     and not exists (
       select 1 from public.institution_members im
       where im.institution_id = new.institution_id
         and im.user_id = (select auth.uid())
         and im.status::text = 'active'
         and im.role::text in ('institution_admin', 'program_manager', 'instructor')
     ) then
    raise exception 'This course cannot be filed under that school' using errcode = '42501';
  end if;
  return new;
end;
$function$;

-- 6 ---------------------------------------------------------------------------
-- A question is asked about a lesson of a course the pupil is learning. (The
-- rule let anybody write one on any course.)
create or replace function public.may_ask_about(p_lesson uuid, p_course uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (select 1 from public.lessons l where l.id = p_lesson and l.course_id = p_course)
     and exists (
       select 1 from public.course_enrollments ce where ce.course_id = p_course and ce.user_id = (select auth.uid())
     );
$function$;

revoke execute on function public.may_ask_about(uuid, uuid) from public, anon;
grant execute on function public.may_ask_about(uuid, uuid) to authenticated;

drop policy if exists lesson_questions_ask on public.lesson_questions;
create policy lesson_questions_ask on public.lesson_questions for insert
  with check (
    user_id = (select auth.uid())
    and char_length(question) between 5 and 1000
    and answer is null
    and answered_at is null
    and public.may_ask_about(lesson_id, course_id)
  );

commit;
