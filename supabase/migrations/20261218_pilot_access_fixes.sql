-- Access fixes before the schools pilot (2026-12-18). Each gap below was
-- confirmed against the live database before this was written.
--
-- 1. Lesson text and files could be read without enrolling, and locked
--    lessons could be read early. "lessons_select_tenancy" let anyone who can
--    see a course read every column of every lesson in it through the data
--    API. For a public course that is every signed-in account. The lesson page
--    checks enrolment and lesson order, but only in the server route and the
--    browser. A lesson row is now readable by the course's instructor, a
--    platform super admin, or an enrolled learner for whom the lesson is open
--    (completed, or every lesson before it is done and its quiz passed).
--    Nothing in the app reads lessons for learners through this rule except
--    the chat helper's lookup of the lesson being viewed; course and lesson
--    pages are loaded by server routes.
--
-- 2. A person with a pending team membership could rewrite it. "Users can
--    accept own invitations" let them update their own row while it was
--    pending, including its role and its institution. No screen uses it:
--    invites are accepted through a server route. The rule is removed.
--
-- 3. Anyone could list every file in the course-materials bucket, and any
--    signed-in account could upload into any folder of it. The bucket is
--    public, so files are served by their exact link without this rule; the
--    blanket read rule only added listing. Reading through the API is now
--    limited to a person's own uploads. Uploading is limited to profile
--    pictures (images only) for everyone and to course folders for people who
--    may author courses.
--
-- Nothing here changes or removes data.

-- 1. Lessons -------------------------------------------------------------------

create or replace function public.can_open_lesson(p_lesson_id uuid, p_user uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select exists (
    select 1
    from public.lessons l
    join public.courses c on c.id = l.course_id
    where l.id = p_lesson_id
      and (
        c.instructor_id = p_user
        or exists (
          select 1 from public.users u
          where u.id = p_user and u.is_super_admin is true
        )
        or (
          public.can_read_course(c.id, p_user)
          and exists (
            select 1 from public.course_enrollments ce
            where ce.course_id = c.id and ce.user_id = p_user
          )
          and (
            -- A finished lesson stays open for review, as on the lesson page.
            exists (
              select 1 from public.user_progress up
              where up.user_id = p_user
                and up.lesson_id = l.id
                and up.completed_at is not null
            )
            or public.is_lesson_unlocked(l.id, p_user)
          )
        )
      )
  );
$function$;

revoke all on function public.can_open_lesson(uuid, uuid) from public;
grant execute on function public.can_open_lesson(uuid, uuid) to authenticated, service_role;

drop policy if exists lessons_select_tenancy on public.lessons;
drop policy if exists lessons_select_can_open on public.lessons;

create policy lessons_select_can_open on public.lessons
  as permissive
  for select
  to authenticated
  using (public.can_open_lesson(id, (select auth.uid())));

-- 2. Pending team memberships are changed by the server only --------------------

drop policy if exists "Users can accept own invitations" on public.institution_members;

-- 3. Course files ---------------------------------------------------------------

drop policy if exists "Anyone can view course materials" on storage.objects;
drop policy if exists course_materials_select_own on storage.objects;

create policy course_materials_select_own on storage.objects
  as permissive
  for select
  to authenticated
  using (bucket_id = 'course-materials' and owner = (select auth.uid()));

drop policy if exists "Instructors can upload course materials" on storage.objects;
drop policy if exists course_materials_insert_scoped on storage.objects;

create policy course_materials_insert_scoped on storage.objects
  as permissive
  for insert
  to authenticated
  with check (
    bucket_id = 'course-materials'
    and (
      (
        (storage.foldername(name))[1] = 'avatars'
        and lower(storage.extension(name)) in ('jpg', 'jpeg', 'png', 'gif', 'webp')
      )
      or (
        (storage.foldername(name))[1] in ('course-covers', 'lesson-images', 'pdfs', 'presentations')
        and public.can_author_courses((select auth.uid()))
      )
    )
  );
