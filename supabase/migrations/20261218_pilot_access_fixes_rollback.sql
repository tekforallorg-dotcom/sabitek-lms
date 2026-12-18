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
