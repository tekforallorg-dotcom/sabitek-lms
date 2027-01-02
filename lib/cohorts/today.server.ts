import { mayGoOnLearning, type CourseFacts } from '@/lib/access/course-open.server'
import { isLessonLocked } from '@/lib/access/lesson-open'
import { schoolDay, type ClassToday, type CourseChoice, type PupilToday } from '@/lib/cohorts/today'
import { allOf, readAll } from '@/lib/read-all'
import { supabaseAdmin } from '@/lib/supabase-admin'

const must = <T>({ data, error }: { data: T; error: { message: string } | null }): NonNullable<T> => {
  if (error) throw new Error(error.message)
  return (data ?? []) as NonNullable<T>
}

/** The published courses of this class's programme, each with its lessons in order. */
async function choicesOf(programId: string): Promise<CourseChoice[]> {
  const rows = must(
    await supabaseAdmin
      .from('program_courses')
      .select('position, courses!inner(id, title, status)')
      .eq('program_id', programId)
      .order('position')
  )
  const courses = rows.map((row) => row.courses).filter((course) => course.status === 'published')
  if (courses.length === 0) return []
  const ids = courses.map((course) => course.id)
  const [lessons, modules] = await Promise.all([
    readAll(() => supabaseAdmin.from('lessons').select('id, title, course_id, module_id, lesson_order').in('course_id', ids)),
    readAll(() => supabaseAdmin.from('modules').select('id, order_index').in('course_id', ids)),
  ])
  const moduleAt = new Map(modules.map((one) => [one.id, one.order_index]))
  const place = (lesson: { module_id: string | null }) => moduleAt.get(lesson.module_id ?? '') ?? Number.MAX_SAFE_INTEGER
  return courses.map((course) => ({
    id: course.id,
    title: course.title,
    lessons: lessons
      .filter((lesson) => lesson.course_id === course.id)
      .sort((a, b) => place(a) - place(b) || a.lesson_order - b.lesson_order)
      .map(({ id, title }) => ({ id, title })),
  }))
}

export async function loadClassToday(cohortId: string, programId: string): Promise<ClassToday> {
  const day = schoolDay()
  const [courses, chosen, members] = await Promise.all([
    choicesOf(programId),
    supabaseAdmin
      .from('cohort_today')
      .select('lesson_id, lessons!inner(title), courses!inner(title)')
      .eq('cohort_id', cohortId)
      .eq('day', day)
      .maybeSingle(),
    readAll(() =>
      supabaseAdmin.from('cohort_members').select('id, user_id').eq('cohort_id', cohortId).in('status', ['active', 'completed'])
    ),
  ])
  if (chosen.error) throw new Error(chosen.error.message)
  const nobody = { courses, today: null, pupils: members.length, opened: 0, finished: 0 }
  // (A course taken off the programme since is not the class's any more.)
  const lessonId = chosen.data?.lesson_id
  if (!chosen.data || !lessonId || !courses.some((course) => course.lessons.some((lesson) => lesson.id === lessonId))) return nobody

  const [opens, done] = await Promise.all([
    readAll(() =>
      supabaseAdmin.from('cohort_today_opens').select('id, user_id').eq('cohort_id', cohortId).eq('lesson_id', lessonId).eq('day', day)
    ),
    readAll(() =>
      supabaseAdmin.from('user_progress').select('id, user_id').eq('lesson_id', lessonId).not('completed_at', 'is', null)
    ),
  ])
  const finished = new Set(done.map((row) => row.user_id))
  const opened = new Set(opens.map((row) => row.user_id))
  return {
    ...nobody,
    today: { lesson_id: lessonId, lesson_title: chosen.data.lessons.title, course_title: chosen.data.courses.title },
    // Whoever has finished it has opened it, today or before.
    opened: members.filter((m) => opened.has(m.user_id) || finished.has(m.user_id)).length,
    finished: members.filter((m) => finished.has(m.user_id)).length,
  }
}

/** What was chosen today for these classes, of the courses that are published. */
export async function todaysChoices(cohortIds: string[]) {
  return allOf(
    await supabaseAdmin
      .from('cohort_today')
      .select(
        'cohort_id, lesson_id, course_id, lessons!inner(title, slug), courses!inner(id, title, slug, status, instructor_id, institution_id, is_free, price)',
        { count: 'exact' }
      )
      .in('cohort_id', cohortIds)
      .eq('day', schoolDay())
  ).filter((row) => row.courses.status === 'published')
}

/** One of them, as the pupil sees it. */
export const pupilSees = (row: Awaited<ReturnType<typeof todaysChoices>>[number], cohortName: string, state: PupilToday['state']): PupilToday => ({
  cohort_id: row.cohort_id,
  cohort_name: cohortName,
  course_id: row.course_id,
  lesson_id: row.lesson_id,
  lesson_title: row.lessons.title,
  course_title: row.courses.title,
  state,
  href: state === 'locked' ? `/courses/${row.courses.slug}` : `/courses/${row.courses.slug}/lessons/${row.lessons.slug}`,
})

/** Today's lesson of each class this pupil is in, each read once: what is shown is what is started. */
async function pupilToday(userId: string) {
  const places = must(
    await supabaseAdmin
      .from('cohort_members')
      .select('cohort_id, cohorts!inner(name, status, program_id)')
      .eq('user_id', userId)
      .eq('status', 'active')
  ).filter((place) => place.cohorts.status === 'active')
  if (places.length === 0) return []

  const chosen = await todaysChoices(places.map((place) => place.cohort_id))
  if (chosen.length === 0) return []
  const offered = must(
    await supabaseAdmin
      .from('program_courses')
      .select('program_id, course_id')
      .in('program_id', places.map((place) => place.cohorts.program_id))
  )
  const inProgramme = (row: { cohort_id: string; course_id: string }) => {
    const programId = places.find((place) => place.cohort_id === row.cohort_id)?.cohorts.program_id
    return offered.some((one) => one.program_id === programId && one.course_id === row.course_id)
  }

  const done = must(
    await supabaseAdmin
      .from('user_progress')
      .select('lesson_id')
      .eq('user_id', userId)
      .in('lesson_id', chosen.map((row) => row.lesson_id))
      .not('completed_at', 'is', null)
  )
  const finished = new Set(done.map((row) => row.lesson_id))
  return Promise.all(
    chosen.filter(inProgramme).map(async (row) => {
      const state = finished.has(row.lesson_id)
        ? ('done' as const)
        : (await isLessonLocked(userId, row.lesson_id, row.course_id))
          ? ('locked' as const)
          : ('open' as const)
      const shown = pupilSees(row, places.find((place) => place.cohort_id === row.cohort_id)!.cohorts.name, state)
      return { shown, lessonId: row.lesson_id, course: row.courses as CourseFacts }
    })
  )
}

export const loadPupilToday = async (userId: string): Promise<PupilToday[]> => (await pupilToday(userId)).map((one) => one.shown)

/**
 * A pupil pressed the card. A new class has not enrolled in the course yet, and
 * is not sent away to do it: being in the class is what entitles them. Returns
 * where to go; null when it is not (or no longer) their lesson for today.
 */
export async function startToday(userId: string, cohortId: string): Promise<string | null> {
  const today = (await pupilToday(userId)).find((one) => one.shown.cohort_id === cohortId)
  if (!today || !(await mayGoOnLearning(userId, today.course))) return null

  const enrolled = await supabaseAdmin
    .from('course_enrollments')
    .upsert({ user_id: userId, course_id: today.course.id, progress_percentage: 0 }, { onConflict: 'user_id,course_id', ignoreDuplicates: true })
  if (enrolled.error) throw new Error(enrolled.error.message)
  if (today.shown.state !== 'locked') noteLessonOpened(userId, today.lessonId)
  return today.shown.href
}

/** Counts the pupil in the teacher's "opened" figure. A courtesy: never holds up or fails the lesson. */
export function noteLessonOpened(userId: string, lessonId: string): void {
  supabaseAdmin.rpc('note_lesson_opened', { p_user_id: userId, p_lesson_id: lessonId }).then(({ error }) => {
    if (error) console.log('opening not counted:', error.message)
  })
}
