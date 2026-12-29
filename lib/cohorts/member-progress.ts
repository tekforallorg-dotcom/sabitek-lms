import { supabaseAdmin } from '@/lib/supabase-admin'
import { memberKey, programProgress } from '@/lib/cohorts/program-progress'
import { inBatches, readAllIn } from '@/lib/read-all'

export { memberKey, programProgress }

/**
 * How far each cohort member is through their cohort's program.
 *
 * Reports and cohort pages used to read `cohort_members.progress_pct`, a
 * column nothing writes, so every learner showed 0%. Progress is recorded on
 * `course_enrollments.progress_percentage` when a learner completes a lesson,
 * so this derives the figure from there: the average over the program's
 * courses, counting a course the learner has not started as 0.
 */

/**
 * Progress for every (cohort, member) pair given, keyed by `memberKey`.
 * Never fails: when progress cannot be read the map is empty, so a page that
 * lists learners still opens. Not for figures: use `readCohortMemberProgress`,
 * or a failed query is reported as 0%.
 */
export async function loadCohortMemberProgress(
  cohorts: { id: string; program_id: string | null }[],
  members: { cohort_id: string; user_id: string | null }[]
): Promise<Map<string, number>> {
  try {
    return await readCohortMemberProgress(cohorts, members)
  } catch (error) {
    console.error('Cohort progress could not be read:', error)
    return new Map()
  }
}

/** The same, reading every row however many there are, and throwing when a query fails. */
export async function readCohortMemberProgress(
  cohorts: { id: string; program_id: string | null }[],
  members: { cohort_id: string; user_id: string | null }[]
): Promise<Map<string, number>> {
  const result = new Map<string, number>()
  const programIds = [...new Set(cohorts.map((c) => c.program_id).filter((id): id is string => !!id))]
  const userIds = [...new Set(members.map((m) => m.user_id).filter((id): id is string => !!id))]
  if (programIds.length === 0 || userIds.length === 0) return result

  const programCourses = await readAllIn(programIds, (batch) =>
    supabaseAdmin.from('program_courses').select('id, program_id, course_id').in('program_id', batch)
  )

  const coursesByProgram = new Map<string, string[]>()
  for (const row of programCourses) {
    if (!row.program_id || !row.course_id) continue
    const list = coursesByProgram.get(row.program_id) || []
    list.push(row.course_id)
    coursesByProgram.set(row.program_id, list)
  }
  const courseIds = [...new Set(programCourses.map((r) => r.course_id).filter((id): id is string => !!id))]
  if (courseIds.length === 0) return result

  const enrolments = (
    await Promise.all(
      inBatches(courseIds).map((courses) =>
        readAllIn(userIds, (users) =>
          supabaseAdmin
            .from('course_enrollments')
            .select('id, user_id, course_id, progress_percentage')
            .in('user_id', users)
            .in('course_id', courses)
        )
      )
    )
  ).flat()

  const progressByUser = new Map<string, Map<string, number>>()
  for (const row of enrolments) {
    if (!row.user_id || !row.course_id) continue
    const byCourse = progressByUser.get(row.user_id) || new Map<string, number>()
    byCourse.set(row.course_id, Number(row.progress_percentage) || 0)
    progressByUser.set(row.user_id, byCourse)
  }

  const programByCohort = new Map(cohorts.map((c) => [c.id, c.program_id]))
  for (const member of members) {
    if (!member.user_id) continue
    const programId = programByCohort.get(member.cohort_id)
    const programCourseIds = programId ? coursesByProgram.get(programId) || [] : []
    result.set(
      memberKey(member.cohort_id, member.user_id),
      programProgress(programCourseIds, progressByUser.get(member.user_id) || new Map())
    )
  }
  return result
}
