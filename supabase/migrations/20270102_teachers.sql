-- =============================================================================
-- Publishing, saving and ordering a course; and the programme of an empty class
-- =============================================================================
-- May be run again. Undo with 20270102_teachers_rollback.sql. Nobody's data
-- changes, and courses that are published already stay published.
--
-- 1. A course without a lesson, or with a quiz that has no questions, cannot be
--    published. (Publishing is a direct write from the teacher's browser, so the
--    rule has to be here. The page says what is missing before they press.)
-- 2. A lesson's updated_at changes whenever its content does, so an editor can
--    tell that the lesson was saved somewhere else since it was opened.
-- 3. Modules are put in order in one step: all of it, or nothing.
-- 4. A class can be moved to another programme of the same school while it is a
--    draft with nobody in it. By the server only, as before.
begin;
-- Give up instead of making everybody wait: if this says "lock timeout",
-- nothing was changed. Run the file again.
set local lock_timeout = '3s';

-- 1 ---------------------------------------------------------------------------
create or replace function public.courses_check_publish()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_title text;
begin
  if new.status is distinct from 'published'::public.course_status then
    return new;
  end if;
  -- Published already: everything else about it can still be changed.
  if tg_op = 'UPDATE' and old.status = 'published'::public.course_status then
    return new;
  end if;

  if not exists (select 1 from public.lessons where course_id = new.id) then
    raise exception 'course_has_no_lessons' using errcode = 'P0001';
  end if;

  -- A quiz is a lesson of the type "quiz", or a quiz begun for another lesson.
  -- `questions` is a list; a few old ones hold the same list as text.
  select l.title into v_title
  from public.lessons l
  where l.course_id = new.id
    and (l.content_type = 'quiz' or exists (select 1 from public.quizzes q where q.lesson_id = l.id))
    and not exists (
      select 1 from public.quizzes q
      where q.lesson_id = l.id
        and case jsonb_typeof(q.questions)
              when 'array' then jsonb_array_length(q.questions) > 0
              when 'string' then (q.questions #>> '{}') ~ '^\s*\[\s*\{'
              else false
            end
    )
  order by l.lesson_order, l.id
  limit 1;
  if found then
    raise exception 'course_has_empty_quiz' using errcode = 'P0001', detail = v_title;
  end if;
  return new;
end;
$function$;

revoke execute on function public.courses_check_publish() from public, anon, authenticated;
drop trigger if exists courses_check_publish on public.courses;
create trigger courses_check_publish before insert or update of status on public.courses
  for each row execute function public.courses_check_publish();

-- 2 ---------------------------------------------------------------------------
-- Not for a change of the order alone: that is no reason to refuse somebody's text.
create or replace function public.lessons_mark_revision()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  -- Saved without a change: the version is the same one.
  new.updated_at := case
    when (old.title, old.content, old.content_type, old.video_url, old.youtube_url, old.pdf_url, old.powerpoint_url, old.duration_minutes, old.module_id)
         is distinct from
         (new.title, new.content, new.content_type, new.video_url, new.youtube_url, new.pdf_url, new.powerpoint_url, new.duration_minutes, new.module_id)
    then clock_timestamp()
    else old.updated_at
  end;
  return new;
end;
$function$;

revoke execute on function public.lessons_mark_revision() from public, anon, authenticated;
drop trigger if exists lessons_mark_revision on public.lessons;
create trigger lessons_mark_revision
  before update of title, content, content_type, video_url, youtube_url, pdf_url, powerpoint_url, duration_minutes, module_id
  on public.lessons
  for each row execute function public.lessons_mark_revision();

-- 3 ---------------------------------------------------------------------------
-- For /api/modules/reorder, which checks that the caller owns the course.
create or replace function public.reorder_modules(p_course uuid, p_modules uuid[])
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_moved integer;
begin
  -- One at a time for each course.
  perform 1 from public.courses where id = p_course for no key update;
  if not found then
    raise exception 'course_not_found' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from unnest(p_modules) as wanted (id)
    where not exists (select 1 from public.modules m where m.id = wanted.id and m.course_id = p_course)
  ) then
    raise exception 'module_not_in_course' using errcode = 'P0001';
  end if;

  -- A module made in another tab is not in the list: it keeps its place after the rest.
  select count(*) into v_moved
    from (
      select order_index, row_number() over (order by array_position(p_modules, id) nulls last, order_index, id) as place
        from public.modules where course_id = p_course
    ) placed
   where placed.order_index <> placed.place;
  if v_moved = 0 then
    return 0;
  end if;
  -- No two modules of a course may hold one place, not even for a moment
  -- (unique_course_module_order), so all of them step aside first, in the order
  -- they will have.
  update public.modules m
     set order_index = 1000000 + placed.place
    from (
      select id, row_number() over (order by array_position(p_modules, id) nulls last, order_index, id)::integer as place
        from public.modules where course_id = p_course
    ) placed
   where m.id = placed.id;
  -- (Not a module added in another tab at this moment: it has its own place.)
  update public.modules set order_index = order_index - 1000000
   where course_id = p_course and order_index > 1000000;
  return v_moved;
end;
$function$;

revoke execute on function public.reorder_modules(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.reorder_modules(uuid, uuid[]) to service_role;

-- 4 ---------------------------------------------------------------------------
-- Not "security definer": it has to see who is asking.
create or replace function public.cohorts_keep_program()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if new.program_id is not distinct from old.program_id then
    return new;
  end if;
  if current_user in ('authenticated', 'anon') then
    raise exception 'A cohort cannot be moved to another program'
      using errcode = '42501';
  end if;
  -- The class is locked by now, so nobody can join between this look and the move.
  if old.status <> 'draft'::public.cohort_status
     or exists (select 1 from public.cohort_members where cohort_id = old.id) then
    raise exception 'cohort_not_empty' using errcode = 'P0001';
  end if;
  if (select institution_id from public.programs where id = new.program_id)
     is distinct from (select institution_id from public.programs where id = old.program_id) then
    raise exception 'program_of_other_school' using errcode = 'P0001';
  end if;
  return new;
end
$function$;

revoke execute on function public.cohorts_keep_program() from public, anon, authenticated;
drop trigger if exists cohorts_keep_program on public.cohorts;
create trigger cohorts_keep_program before update on public.cohorts
  for each row execute function public.cohorts_keep_program();

commit;

-- Check afterwards:
--   select tgname from pg_trigger where tgname in ('courses_check_publish', 'lessons_mark_revision', 'cohorts_keep_program');  -> three
--   select has_function_privilege('authenticated', 'public.reorder_modules(uuid, uuid[])', 'execute');                         -> false
