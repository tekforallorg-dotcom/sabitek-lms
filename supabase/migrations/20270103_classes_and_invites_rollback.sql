-- Undo 20270103_classes_and_invites.sql and 20270103_class_seats.sql. Roll the code back first: it calls the
-- two claim functions and reads cohort_facilitators.
-- Which facilitator runs which class is lost: after this every facilitator runs
-- every class of their school again.
begin;
set local lock_timeout = '3s';

drop policy if exists lesson_questions_ask on public.lesson_questions;
create policy lesson_questions_ask on public.lesson_questions for insert
  with check (
    user_id = auth.uid()
    and char_length(question) >= 5 and char_length(question) <= 1000
    and answer is null
  );
drop function if exists public.may_ask_about(uuid, uuid);

drop policy if exists "Program members can view cohorts" on public.cohorts;
create policy "Program members can view cohorts" on public.cohorts for select
  using (
    exists (select 1 from public.programs p where p.id = cohorts.program_id and public.is_program_member(auth.uid(), p.id))
    or public.is_cohort_member(auth.uid(), id)
  );
drop policy if exists cohort_invites_select_staff on public.cohort_invites;
create policy cohort_invites_select_staff on public.cohort_invites for select
  using (public.can_manage_cohort(auth.uid(), cohort_id));

drop policy if exists "Cohort managers can update cohorts" on public.cohorts;
create policy "Cohort managers can update cohorts" on public.cohorts for update
  using (public.can_manage_cohort(auth.uid(), id));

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
      and im.role::text in ('institution_admin', 'program_manager', 'facilitator')
  );
$function$;

drop trigger if exists classes_follow_facilitator on public.institution_members;
drop function if exists public.classes_follow_facilitator();
drop table if exists public.cohort_facilitators;
drop function if exists public.cohort_facilitators_check();
drop function if exists public.claim_staff_invite(text, uuid);
drop function if exists public.claim_cohort_invite(text, uuid);
drop trigger if exists cohort_keeps_its_seats on public.cohort_members;
drop function if exists public.cohort_keeps_its_seats();
drop trigger if exists cohort_seats_cover_its_members on public.cohorts;
drop function if exists public.cohort_seats_cover_its_members();

commit;

-- courses_check_school keeps its extra check: to go back to the earlier one, run
-- part 4 of 20270101_role_access.sql again.
-- (add_class_account_to_cohort keeps its new order of locks; it does the same work.)
