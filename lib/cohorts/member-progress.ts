import { supabaseAdmin } from '@/lib/supabase-admin'
import { leftToDo, memberKey, neededCourses, programProgress, type ProgramCourse, type ProgramProgress } from '@/lib/cohorts/program-progress'
import { readBestPasses } from '@/lib/quizzes/passes.server'
import { getQuizLessonIds } from '@/lib/quizzes/sanitize'
import { inBatches, readAllIn } from '@/lib/read-all'

/**
 * How far each cohort member is through their cohort's program, and who has
 * finished it, by the rule in program-progress.ts.
 *
 * It is worked out from the lessons people completed (`user_progress`) and the
 * quizzes they passed. Two
 * columns look like the answer and are not: nothing writes
 * `cohort_members.progress_pct`, and `course_enrollments.progress_percentage`
 * is written by the learner's own browser, so it can be missing or out of date.
 */

/** The courses of each program, with the ids of their lessons. Throws when it cannot be read. */
export async function readProgramCourses(programIds: string[]): Promise<Map<string, ProgramCourse[]>> {
  const links = await readAllIn(programIds, (batch) =>
    supabaseAdmin.from('program_courses').select('id, program_id, course_id, is_required').in('program_id', batch)
  )
  const lessons = await readAllIn(
    links.map((link) => link.course_id),
    (batch) => supabaseAdmin.from('lessons').select('id, course_id').in('course_id', batch)
  )
  const lessonsOf = new Map<string, string[]>()
  for (const { id, course_id } of lessons) {
    if (course_id) lessonsOf.set(course_id, [...(lessonsOf.get(course_id) ?? []), id])
  }
  const programs = new Map<string, ProgramCourse[]>()
  for (const { program_id, course_id, is_required } of links) {
    const course = { id: course_id, required: is_required === true, lessons: lessonsOf.get(course_id) ?? [] }
    programs.set(program_id, [...(programs.get(program_id) ?? []), course])
  }
  return programs
}

/** The lessons of these courses each of these people has nothing left to do in. Throws when it cannot be read. */
export async function readFinishedLessons(userIds: string[], courses: ProgramCourse[]): Promise<Map<string, Set<string>>> {
  const lessonIds = [...new Set(courses.flatMap((course) => course.lessons))]
  const [answers, quizLessonIds] = await Promise.all([
    Promise.all(
      inBatches(courses.map((course) => course.id)).map((batch) =>
        readAllIn(userIds, (users) =>
          supabaseAdmin
            .from('user_progress')
            .select('id, user_id, lesson_id')
            .in('user_id', users)
            .in('course_id', batch)
            .not('completed_at', 'is', null)
        )
      )
    ),
    getQuizLessonIds(lessonIds),
  ])
  const passes = await readBestPasses(userIds, quizLessonIds)

  const completed = new Map<string, Set<string>>()
  for (const { user_id, lesson_id } of answers.flat()) {
    const lessons = completed.get(user_id) ?? new Set<string>()
    completed.set(user_id, lessons.add(lesson_id))
  }
  const withQuiz = new Set(quizLessonIds)
  return new Map(
    [...completed].map(([userId, lessons]) => {
      const left = leftToDo([...lessons], lessons, withQuiz, passes.get(userId) ?? new Map())
      return [userId, new Set([...lessons].filter((id) => !left.quizzes.includes(id)))]
    })
  )
}

export interface CohortProgress {
  /** Keyed by `memberKey`. */
  members: Map<string, ProgramProgress>
  /** The cohorts whose program has no required course with lessons, so that nobody can finish it. */
  cannotFinish: Set<string>
}

/** Progress for every (cohort, member) pair given, however many. Throws when a query fails. */
export async function readCohortProgress(
  cohorts: { id: string; program_id: string | null }[],
  members: { cohort_id: string; user_id: string | null }[]
): Promise<CohortProgress> {
  const programs = await readProgramCourses(cohorts.map((c) => c.program_id).filter((id): id is string => !!id))
  const coursesOf = new Map(cohorts.map((c) => [c.id, (c.program_id && programs.get(c.program_id)) || []]))
  const finished = await readFinishedLessons(
    members.map((m) => m.user_id).filter((id): id is string => !!id),
    [...coursesOf.values()].flat()
  )
  const nothing = new Set<string>()
  return {
    members: new Map(
      members.map((m) => [
        memberKey(m.cohort_id, m.user_id),
        programProgress(coursesOf.get(m.cohort_id) ?? [], finished.get(m.user_id ?? '') ?? nothing),
      ])
    ),
    cannotFinish: new Set(cohorts.filter((c) => neededCourses(coursesOf.get(c.id)!).length === 0).map((c) => c.id)),
  }
}

/**
 * The same, or null when it could not be read: a page that lists learners still
 * opens, and must show that progress is missing, not 0%.
 */
export async function loadCohortProgress(
  ...asked: Parameters<typeof readCohortProgress>
): Promise<CohortProgress | null> {
  try {
    return await readCohortProgress(...asked)
  } catch (error) {
    console.error('Cohort progress could not be read:', error)
    return null
  }
}

/**
 * The rows with each one's progress, and whether that learner has finished; both
 * null when `progress` could not be read.
 *
 * Who was recorded as finished stays finished. They may hold the certificate
 * already, and a course added to the program afterwards does not take it back.
 */
export function withProgress<M extends { cohort_id: string; user_id: string; status: string; completed_at: string | null }>(
  members: M[],
  progress: CohortProgress | null
): (M & { progress_pct: number | null; finished: boolean | null })[] {
  return members.map((m) => {
    if (m.status === 'completed' || m.completed_at) return { ...m, progress_pct: 100, finished: true }
    const now = progress?.members.get(memberKey(m.cohort_id, m.user_id))
    return { ...m, progress_pct: now?.progress ?? null, finished: now?.finished ?? null }
  })
}
