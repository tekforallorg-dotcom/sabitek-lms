import { supabaseAdmin } from '@/lib/supabase-admin'
import { must } from '@/lib/access/course-open.server'

export interface CourseState {
  completed: boolean
  locked: boolean
  blockingCourseId: string | null
}

/** A course's place in a programme. */
export interface ProgramPlace {
  course_id: string
  is_required: boolean | null
  unlock_rules: unknown
}

/**
 * Program-level sequencing (the dormant unlock_rules column, now live).
 *
 * Semantics: within a program, a course is LOCKED while any earlier
 * (lower position) REQUIRED course is incomplete - unless the locked
 * course's own unlock_rules.sequential === false (explicit opt-out).
 * Optional courses (is_required=false) never block later ones.
 * Completion = every lesson of the course completed by the user.
 *
 * `ordered` is a programme's courses by position. No database here, for a page
 * that has read all of this already; computeProgramCourseStates reads it.
 */
export function programCourseStates(
  ordered: ProgramPlace[],
  lessonsByCourse: ReadonlyMap<string, string[]>,
  completedLessonIds: ReadonlySet<string>
): Map<string, CourseState> {
  const states = new Map<string, CourseState>()
  const isCourseComplete = (courseId: string) => {
    const ids = lessonsByCourse.get(courseId) || []
    // A course with no lessons can't block anyone
    return ids.length === 0 || ids.every((id) => completedLessonIds.has(id))
  }

  let blockingSoFar: string | null = null
  for (const row of ordered) {
    const completed = isCourseComplete(row.course_id)
    const optsOut = (row.unlock_rules as any)?.sequential === false
    const locked = !completed && !optsOut && blockingSoFar !== null
    states.set(row.course_id, {
      completed,
      locked,
      blockingCourseId: locked ? blockingSoFar : null,
    })
    // Only incomplete REQUIRED courses gate what comes after them
    if (row.is_required && !completed && blockingSoFar === null) {
      blockingSoFar = row.course_id
    }
  }
  return states
}

/**
 * The states of one programme's courses for one person, read and worked out.
 *
 * Throws when something could not be read. Without the answer a course is
 * neither open nor locked nor complete, and guessing has handed out lessons
 * (and, in the nightly job, certificates) that were not earned yet.
 */
export async function computeProgramCourseStates(
  userId: string,
  programId: string
): Promise<Map<string, CourseState>> {
  const ordered = must(
    await supabaseAdmin
      .from('program_courses')
      .select('course_id, position, is_required, unlock_rules')
      .eq('program_id', programId)
      .order('position', { ascending: true })
  ) ?? []
  if (ordered.length === 0) return new Map()

  const courseIds = ordered.map((r) => r.course_id)
  const lessons = must(await supabaseAdmin.from('lessons').select('id, course_id').in('course_id', courseIds)) ?? []
  const lessonsByCourse = new Map<string, string[]>()
  for (const l of lessons) {
    if (!l.course_id) continue
    const list = lessonsByCourse.get(l.course_id) || []
    list.push(l.id)
    lessonsByCourse.set(l.course_id, list)
  }

  const allLessonIds = lessons.map((l) => l.id)
  const completedLessonIds = new Set<string>()
  if (allLessonIds.length > 0) {
    const progress = must(
      await supabaseAdmin
        .from('user_progress')
        .select('lesson_id')
        .eq('user_id', userId)
        .not('completed_at', 'is', null)
        .in('lesson_id', allLessonIds)
    )
    for (const p of progress ?? []) completedLessonIds.add(p.lesson_id)
  }

  return programCourseStates(ordered, lessonsByCourse, completedLessonIds)
}

/** The programs of the cohorts somebody is in now that have this course. */
async function programsWithCourse(userId: string, courseId: string): Promise<string[]> {
  const places = must(
    await supabaseAdmin.from('cohort_members').select('cohort_id').eq('user_id', userId).eq('status', 'active')
  )
  const cohortIds = (places ?? []).map((c) => c.cohort_id)
  if (cohortIds.length === 0) return []

  const cohorts = must(await supabaseAdmin.from('cohorts').select('program_id').in('id', cohortIds))
  const programIds = [...new Set((cohorts ?? []).map((c) => c.program_id).filter(Boolean))]
  if (programIds.length === 0) return []

  const covering = must(
    await supabaseAdmin.from('program_courses').select('program_id').in('program_id', programIds).eq('course_id', courseId)
  )
  return [...new Set((covering ?? []).map((c) => c.program_id))]
}

/**
 * Lock check for a single course across all the user's active cohorts.
 * The course is locked only if EVERY covering program locks it (any
 * cohort path that has it unlocked grants access).
 *
 * `known` is those programs, for a route that has looked them up already.
 * Throws when something could not be read, as above.
 */
export async function getProgramLockForCourse(
  userId: string,
  courseId: string,
  known?: string[]
): Promise<{ locked: boolean; blocking: { id: string; title: string; slug: string } | null }> {
  const coveringPrograms = known ?? (await programsWithCourse(userId, courseId))

  let firstBlocking: string | null = null
  for (const pid of coveringPrograms) {
    const states = await computeProgramCourseStates(userId, pid)
    const st = states.get(courseId)
    if (!st?.locked) return { locked: false, blocking: null }
    firstBlocking = firstBlocking || st.blockingCourseId
  }

  if (!firstBlocking) return { locked: false, blocking: null }
  const blocking = must(
    await supabaseAdmin.from('courses').select('id, title, slug').eq('id', firstBlocking).maybeSingle()
  )
  return { locked: true, blocking }
}
