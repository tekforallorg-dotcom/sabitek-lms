import { isLessonLocked } from '@/lib/access/lesson-open'
import { schoolDay, type ClassToday, type CourseChoice, type PupilToday } from '@/lib/cohorts/today'
import { readAll } from '@/lib/read-all'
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
  if (!chosen.data) return nobody

  const lessonId = chosen.data.lesson_id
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

/** Today's lesson of each class this pupil is in. */
export async function loadPupilToday(userId: string): Promise<PupilToday[]> {
  const places = must(
    await supabaseAdmin
      .from('cohort_members')
      .select('cohort_id, cohorts!inner(name, status)')
      .eq('user_id', userId)
      .eq('status', 'active')
  ).filter((place) => place.cohorts.status === 'active')
  if (places.length === 0) return []

  const chosen = must(
    await supabaseAdmin
      .from('cohort_today')
      .select('cohort_id, lesson_id, course_id, lessons!inner(title, slug), courses!inner(title, slug, status)')
      .in('cohort_id', places.map((place) => place.cohort_id))
      .eq('day', schoolDay())
  ).filter((row) => row.courses.status === 'published')
  if (chosen.length === 0) return []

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
    chosen.map(async (row) => {
      const state = finished.has(row.lesson_id)
        ? ('done' as const)
        : (await isLessonLocked(userId, row.lesson_id, row.course_id))
          ? ('locked' as const)
          : ('open' as const)
      return {
        cohort_id: row.cohort_id,
        cohort_name: places.find((place) => place.cohort_id === row.cohort_id)!.cohorts.name,
        lesson_title: row.lessons.title,
        course_title: row.courses.title,
        state,
        href: state === 'locked' ? `/courses/${row.courses.slug}` : `/courses/${row.courses.slug}/lessons/${row.lessons.slug}`,
      }
    })
  )
}

/** Counts the pupil in the teacher's "opened" figure. A courtesy: never holds up or fails the lesson. */
export function noteLessonOpened(userId: string, lessonId: string): void {
  supabaseAdmin.rpc('note_lesson_opened', { p_user_id: userId, p_lesson_id: lessonId }).then(({ error }) => {
    if (error) console.log('opening not counted:', error.message)
  })
}
