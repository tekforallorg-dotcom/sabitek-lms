-- Access fixes before the schools pilot (2026-12-18). Each gap below was
-- confirmed against the live database before this was written, and the rules
-- were run there as real roles in a rolled-back transaction.
--
-- 1. Lesson text and files could be read without enrolling, and locked
--    lessons could be read early. "lessons_select_tenancy" let anyone who can
--    see a course read every column of every lesson in it through the data
--    API. For a public course that is every signed-in account. The lesson page
--    checks enrolment and lesson order, but only in the server route and the
--    browser. A lesson row is now readable by the course's instructor, a
--    platform super admin, or an enrolled learner for whom the lesson is open:
--    completed, or every lesson before it is done and its quiz passed, and the
--    course is not locked behind an earlier course of the learner's program.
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
--    may author courses. Renaming or moving a file is no longer allowed: the
--    app never does it, and it was a way around the folder rule.
--
-- 4. Lesson material could be read around the lesson. Cached AI summaries
--    ("lesson_ai_artifacts") were readable by every signed-in account, for
--    every lesson. Nothing in the browser reads that table (the summary route
--    does, with the service role), so the rule is removed. Answered lesson
--    questions ("lesson_questions") were readable by every signed-in account
--    across all courses; they are now for the people in the course: enrolled
--    learners and the instructor. A person always sees their own questions.
--
-- 5. Any account could enrol itself in an institution's free course.
--    can_self_enroll() let everyone into any free course, and the lesson page
--    shows a course to whoever is enrolled. A free course that belongs to an
--    institution is now open to that institution's people only: its active
--    members, learners in a cohort whose program includes it, the course's
--    instructor and platform super admins. Public free courses, purchases and
--    cohort enrolment are unchanged.
--
-- 6. An institution that has not been approved could hand out standing.
--    Anyone signed in can apply for an institution and is its admin while it
--    waits for review. Until a platform admin approves it, an instructor
--    membership of it no longer counts for authoring courses, and its invite
--    links no longer open sign-up. (The server routes for team invites refuse
--    an unapproved institution as well.)
--
-- 7. An institution's admin could approve it. "Institution admins can update
--    their institution" lets them update the whole row through the data API,
--    status included, and the insert rule let anyone create a row that was
--    already approved. Approval is what item 6 relies on. Review fields
--    (status, verified_at, reviewed_by, review notes, rejection reason,
--    creator) can now be set only by the server; every screen that changes an
--    institution already goes through a server route.
--
-- 8. A program manager could attach any course to their program: another
--    institution's private course, someone's draft, or a paid course. A cohort
--    of that program then gets the course. A course can now be attached
--    through the data API only if it belongs to the program's institution, or
--    is a public, published course (a paid one only for an approved
--    institution, as approved institutions do today), or the person attaching
--    it is its instructor or a platform super admin. (The server route applies
--    the same rule.) Courses already attached are not touched. For the same
--    reason a cohort can no longer be moved to another program through the
--    data API: the rule on cohorts checks who manages the cohort, not where it
--    is moved to, and its members get the courses of whatever program it is in.
--
-- Nothing here changes or removes data.

-- 1. Lessons -------------------------------------------------------------------

-- Program order, as the lesson loader decides it (lib/access/program-sequence.ts
-- and lib/course-access.ts): only a course the learner reaches through cohort
-- sponsorship (not free, not purchased) is sequenced; it is locked while it is
-- unfinished and every program that covers it has an earlier required course
-- the learner has not finished, unless the course opts out of sequencing.
create or replace function public.is_course_program_locked(p_course uuid, p_user uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  with covering as (
    select pc.program_id, pc.position, pc.unlock_rules
    from public.cohort_members cm
    join public.cohorts co on co.id = cm.cohort_id
    join public.program_courses pc on pc.program_id = co.program_id
    where cm.user_id = p_user
      and cm.status::text = 'active'
      and pc.course_id = p_course
  )
  select
    exists (
      select 1 from public.courses c
      where c.id = p_course
        and not (coalesce(c.is_free, false) or coalesce(c.price, 0) = 0)
    )
    and not exists (
      select 1 from public.course_purchases cp
      where cp.course_id = p_course
        and cp.user_id = p_user
        and cp.status::text = 'successful'
    )
    and exists (
      select 1
      from public.cohort_members cm
      join public.cohorts co on co.id = cm.cohort_id
      join public.program_courses pc on pc.program_id = co.program_id
      where cm.user_id = p_user
        and cm.status::text in ('active', 'completed')
        and co.status::text = 'active'
        and pc.course_id = p_course
    )
    and exists (select 1 from covering)
    -- The course itself is unfinished.
    and exists (
      select 1 from public.lessons l
      where l.course_id = p_course
        and not exists (
          select 1 from public.user_progress up
          where up.user_id = p_user
            and up.lesson_id = l.id
            and up.completed_at is not null
        )
    )
    -- No covering program leaves it open.
    and not exists (
      select 1 from covering cv
      where cv.unlock_rules -> 'sequential' = 'false'::jsonb
         or not exists (
           select 1
           from public.program_courses earlier
           where earlier.program_id = cv.program_id
             and earlier.position < cv.position
             and earlier.is_required is true
             and exists (
               select 1 from public.lessons l
               where l.course_id = earlier.course_id
                 and not exists (
                   select 1 from public.user_progress up
                   where up.user_id = p_user
                     and up.lesson_id = l.id
                     and up.completed_at is not null
                 )
             )
         )
    );
$function$;

revoke all on function public.is_course_program_locked(uuid, uuid) from public;
grant execute on function public.is_course_program_locked(uuid, uuid) to authenticated, service_role;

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
          and not public.is_course_program_locked(c.id, p_user)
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

drop policy if exists "Instructors can update their materials" on storage.objects;

-- 4. Lesson material around the lesson -----------------------------------------

drop policy if exists lesson_artifacts_read on public.lesson_ai_artifacts;

drop policy if exists lesson_questions_select on public.lesson_questions;

create policy lesson_questions_select on public.lesson_questions
  as permissive
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or (
      answered_at is not null
      and (
        exists (
          select 1 from public.course_enrollments ce
          where ce.course_id = lesson_questions.course_id
            and ce.user_id = (select auth.uid())
        )
        or exists (
          select 1 from public.courses c
          where c.id = lesson_questions.course_id
            and c.instructor_id = (select auth.uid())
        )
      )
    )
  );

-- 5. A free institution course is free for that institution's people ------------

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
        and (
          c.institution_id is null
          or c.instructor_id = (select auth.uid())
          or exists (
            select 1 from users u
            where u.id = (select auth.uid()) and u.is_super_admin = true
          )
          or exists (
            select 1 from institution_members im
            where im.institution_id = c.institution_id
              and im.user_id = (select auth.uid())
              and im.status = 'active'
          )
          or exists (
            select 1
            from cohort_members cm
            join cohorts co on co.id = cm.cohort_id
            join program_courses pc on pc.program_id = co.program_id
            where cm.user_id = (select auth.uid())
              and cm.status in ('active', 'completed')
              and pc.course_id = c.id
          )
        )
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

-- 6. Only an approved institution hands out standing -----------------------------

create or replace function public.can_author_courses(p_user_id uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select exists (
           select 1 from public.users u
           where u.id = p_user_id
             and (u.role = 'instructor'::public.user_role or u.is_super_admin is true)
         )
      or exists (
           select 1
           from public.institution_members m
           join public.institutions i on i.id = m.institution_id
           where m.user_id = p_user_id
             and m.status::text = 'active'
             and m.role::text = 'instructor'
             and i.status::text = 'approved'
         );
$function$;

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

  -- A valid invite from an institution a platform admin has approved.
  v_token := nullif(new.raw_user_meta_data->>'invite_token', '');

  if v_token is not null and (
       exists (
         select 1
         from cohort_invites ci
         join cohorts co on co.id = ci.cohort_id
         join programs p on p.id = co.program_id
         join institutions i on i.id = p.institution_id
         where ci.token = v_token
           and ci.status::text = 'ACTIVE'
           and (ci.expires_at is null or ci.expires_at > now())
           and (ci.max_uses is null or ci.use_count < ci.max_uses)
           and i.status::text = 'approved'
       )
       or exists (
         select 1
         from institution_invites ii
         join institutions i on i.id = ii.institution_id
         where ii.token = v_token
           and ii.status::text = 'ACTIVE'
           and (ii.expires_at is null or ii.expires_at > now())
           and (ii.max_uses is null or ii.use_count < ii.max_uses)
           and i.status::text = 'approved'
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

-- 7. Review fields of an institution are set by the server ------------------------

create or replace function public.institutions_keep_review_fields()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  -- Server routes (service role) and database owners are trusted. Requests
  -- made with a person's own token, or with no token, are not.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status::text <> 'pending'
       or new.verified_at is not null
       or new.reviewed_by is not null
       or new.review_notes is not null
       or new.rejection_reason is not null then
      raise exception 'An institution is approved by a platform admin'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.status is distinct from old.status
     or new.verified_at is distinct from old.verified_at
     or new.reviewed_by is distinct from old.reviewed_by
     or new.review_notes is distinct from old.review_notes
     or new.rejection_reason is distinct from old.rejection_reason
     or new.created_by is distinct from old.created_by then
    raise exception 'An institution is approved by a platform admin'
      using errcode = '42501';
  end if;
  return new;
end
$function$;

drop trigger if exists institutions_keep_review_fields on public.institutions;
create trigger institutions_keep_review_fields
  before insert or update on public.institutions
  for each row execute function public.institutions_keep_review_fields();

-- 8. Which courses a program may take on ------------------------------------------

create or replace function public.can_sponsor_course(p_program uuid, p_course uuid, p_user uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select exists (
    select 1
    from public.programs p
    join public.institutions i on i.id = p.institution_id
    join public.courses c on c.id = p_course
    where p.id = p_program
      and (
        c.institution_id = p.institution_id
        or (
          c.institution_id is null
          and c.status::text = 'published'
          -- A paid course is sponsored by an institution a platform admin has
          -- approved, never by one that is still waiting for review.
          and (
            coalesce(c.is_free, false)
            or coalesce(c.price, 0) = 0
            or i.status::text = 'approved'
          )
        )
        or c.instructor_id = p_user
        or exists (
          select 1 from public.users u
          where u.id = p_user and u.is_super_admin is true
        )
      )
  );
$function$;

revoke all on function public.can_sponsor_course(uuid, uuid, uuid) from public;
grant execute on function public.can_sponsor_course(uuid, uuid, uuid) to authenticated, service_role;

create or replace function public.program_courses_check_sponsorship()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  -- Reordering or changing "required" on a row that is already there is fine.
  if tg_op = 'UPDATE'
     and new.course_id is not distinct from old.course_id
     and new.program_id is not distinct from old.program_id then
    return new;
  end if;

  if not public.can_sponsor_course(new.program_id, new.course_id, (select auth.uid())) then
    raise exception 'This course cannot be added to this program'
      using errcode = '42501',
            hint = 'Add your institution''s own courses or published public courses.';
  end if;
  return new;
end
$function$;

drop trigger if exists program_courses_check_sponsorship on public.program_courses;
create trigger program_courses_check_sponsorship
  before insert or update on public.program_courses
  for each row execute function public.program_courses_check_sponsorship();

create or replace function public.cohorts_keep_program()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  if current_user in ('authenticated', 'anon')
     and new.program_id is distinct from old.program_id then
    raise exception 'A cohort cannot be moved to another program'
      using errcode = '42501';
  end if;
  return new;
end
$function$;

drop trigger if exists cohorts_keep_program on public.cohorts;
create trigger cohorts_keep_program
  before update on public.cohorts
  for each row execute function public.cohorts_keep_program();
