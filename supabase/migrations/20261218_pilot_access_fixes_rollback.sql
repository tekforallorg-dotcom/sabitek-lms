-- Rollback for 20261218_pilot_access_fixes.sql.
--
-- Restores the rules exactly as they were on 2026-12-18, including the gaps
-- the migration closed. Use only if the new rules block something legitimate.

-- 1. Anyone who can see a course can read all of its lessons again
drop policy if exists lessons_select_can_open on public.lessons;
drop policy if exists lessons_select_tenancy on public.lessons;
create policy lessons_select_tenancy on public.lessons
  as permissive
  for select
  to authenticated
  using (can_read_course(course_id, auth.uid()));

drop function if exists public.can_open_lesson(uuid, uuid);
drop function if exists public.is_course_program_locked(uuid, uuid);

-- 2. A person can update their own pending team membership again
drop policy if exists "Users can accept own invitations" on public.institution_members;
create policy "Users can accept own invitations" on public.institution_members
  as permissive
  for update
  to public
  using (((user_id = auth.uid()) AND (status = 'invited'::institution_member_status)));

-- 3. Course files can be listed by anyone and uploaded by any signed-in account
drop policy if exists course_materials_select_own on storage.objects;
drop policy if exists "Anyone can view course materials" on storage.objects;
create policy "Anyone can view course materials" on storage.objects
  as permissive
  for select
  to public
  using ((bucket_id = 'course-materials'::text));

drop policy if exists course_materials_insert_scoped on storage.objects;
drop policy if exists "Instructors can upload course materials" on storage.objects;
create policy "Instructors can upload course materials" on storage.objects
  as permissive
  for insert
  to public
  with check (((bucket_id = 'course-materials'::text) AND (auth.role() = 'authenticated'::text)));

drop policy if exists "Instructors can update their materials" on storage.objects;
create policy "Instructors can update their materials" on storage.objects
  as permissive
  for update
  to public
  using (((bucket_id = 'course-materials'::text) AND (auth.uid() = owner)));

-- 4. Every signed-in account can read cached summaries and all answered questions
drop policy if exists lesson_artifacts_read on public.lesson_ai_artifacts;
create policy lesson_artifacts_read on public.lesson_ai_artifacts
  as permissive
  for select
  to authenticated
  using (true);

drop policy if exists lesson_questions_select on public.lesson_questions;
create policy lesson_questions_select on public.lesson_questions
  as permissive
  for select
  to authenticated
  using (((user_id = auth.uid()) OR (answered_at IS NOT NULL)));

-- 5. Any account can enrol itself in any free course
CREATE OR REPLACE FUNCTION public.can_self_enroll(p_course uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    exists (
      select 1 from courses c
      where c.id = p_course
        and (coalesce(c.is_free, false) or coalesce(c.price, 0) = 0)
    )
    or exists (
      select 1 from course_purchases cp
      where cp.course_id = p_course
        and cp.user_id = (select auth.uid())
        and cp.status = 'successful'
    )
    or exists (
      select 1
      from cohort_members cm
      join cohorts co on co.id = cm.cohort_id
      join program_courses pc on pc.program_id = co.program_id
      where cm.user_id = (select auth.uid())
        and cm.status in ('active', 'completed')
        and co.status = 'active'
        and pc.course_id = p_course
    );
$function$
;

-- 6. An unapproved institution's instructor membership and invites count again
CREATE OR REPLACE FUNCTION public.can_author_courses(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
           select 1 from public.users u
           where u.id = p_user_id
             and (u.role = 'instructor'::public.user_role or u.is_super_admin is true)
         )
      or exists (
           select 1 from public.institution_members m
           where m.user_id = p_user_id
             and m.status::text = 'active'
             and m.role::text = 'instructor'
         );
$function$
;

CREATE OR REPLACE FUNCTION public.enforce_signup_gate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_public_open boolean;
  v_token text;
begin
  -- Created by the server with the service role.
  if new.raw_app_meta_data->>'provisioned_by' = 'server' then
    return new;
  end if;

  -- Public sign-up switched on by a platform admin.
  select (ps.value = 'true'::jsonb)
    into v_public_open
    from platform_settings ps
   where ps.key = 'public_signup_enabled';

  if coalesce(v_public_open, false) then
    return new;
  end if;

  -- A valid invite.
  v_token := nullif(new.raw_user_meta_data->>'invite_token', '');

  if v_token is not null and (
       exists (
         select 1
         from cohort_invites ci
         where ci.token = v_token
           and ci.status::text = 'ACTIVE'
           and (ci.expires_at is null or ci.expires_at > now())
           and (ci.max_uses is null or ci.use_count < ci.max_uses)
       )
       or exists (
         select 1
         from institution_invites ii
         where ii.token = v_token
           and ii.status::text = 'ACTIVE'
           and (ii.expires_at is null or ii.expires_at > now())
           and (ii.max_uses is null or ii.use_count < ii.max_uses)
       )
     ) then
    -- Checked; do not keep the token in the account's metadata.
    new.raw_user_meta_data := new.raw_user_meta_data - 'invite_token';
    -- An invite link makes a learner. Staff roles are given by the server
    -- (team invites) or by a platform admin, never chosen by the person
    -- signing up.
    new.raw_user_meta_data := new.raw_user_meta_data || jsonb_build_object('role', 'learner');
    return new;
  end if;

  raise exception 'Sign up is by invite only'
    using errcode = 'P0001',
          hint = 'Use a valid invite link, or ask a platform admin to enable public sign-up.';
end;
$function$
;

-- 7. An institution's admin can change its review fields again
drop trigger if exists institutions_keep_review_fields on public.institutions;
drop function if exists public.institutions_keep_review_fields();

-- 8. A program manager can attach any course again
drop trigger if exists program_courses_check_sponsorship on public.program_courses;
drop function if exists public.program_courses_check_sponsorship();
drop function if exists public.can_sponsor_course(uuid, uuid, uuid);
drop trigger if exists cohorts_keep_program on public.cohorts;
drop function if exists public.cohorts_keep_program();
