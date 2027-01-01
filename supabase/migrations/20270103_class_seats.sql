-- =============================================================================
-- A class is never fuller than its seat limit, and the limit never lower than
-- its pupils
-- =============================================================================
-- Run BEFORE the code that goes with it is live, then 20270103_classes_and_invites.sql
-- as soon as it is. Needs 20261219_class_accounts.sql. Safe to run again.
-- Every way into a class counted first and wrote afterwards, so two pupils could
-- both take the last place.
begin;
-- Give up rather than hold everybody up: if this says "lock timeout", nothing
-- was changed. Run the file again.
set local lock_timeout = '3s';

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

commit;
