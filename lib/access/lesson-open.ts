import { supabaseAdmin } from '@/lib/supabase-admin'
import { checkCourseAccess } from '@/lib/course-access'
import { getProgramLockForCourse } from '@/lib/access/program-sequence'

/**
 * Is this lesson still locked for this person?
 *
 * The lesson page works the locks out in the browser, which only hides the
 * lesson. Server routes that hand out a lesson's material (its quiz, a
 * summary of its text, answers grounded in it) ask here, so a locked lesson
 * cannot be reached by calling the route directly.
 *
 * Two locks, the same two the lesson loader applies:
 *
 * 1. Lesson order. The database's own rule, `is_lesson_unlocked`, which also
 *    decides whether a lesson may be marked complete: the course's instructor
 *    and platform super admins are never locked, everyone else needs every
 *    earlier lesson completed and its quiz passed. A lesson the person has
 *    already completed stays open for review, as it does on the lesson page.
 *
 * 2. Program order. A course the learner reaches through a cohort can be
 *    locked behind an earlier course of that program. Decided exactly as the
 *    lesson loader decides it (see /api/learner/lesson-data).
 *
 * Throws when the database cannot answer the lesson-order question. Callers
 * already turn an error into a "try again" response; treating an outage as
 * "locked" would tell a learner to go back and redo work they have done.
 */
export async function isLessonLocked(
  userId: string,
  lessonId: string,
  courseId: string
): Promise<boolean> {
  const [bySequence, byProgram] = await Promise.all([
    lockedByLessonOrder(userId, lessonId),
    lockedByProgramOrder(userId, courseId),
  ])
  return bySequence || byProgram
}

async function lockedByLessonOrder(userId: string, lessonId: string): Promise<boolean> {
  const [unlocked, completed] = await Promise.all([
    supabaseAdmin.rpc('is_lesson_unlocked', { p_lesson_id: lessonId, p_user: userId }),
    supabaseAdmin
      .from('user_progress')
      .select('lesson_id')
      .eq('user_id', userId)
      .eq('lesson_id', lessonId)
      .not('completed_at', 'is', null)
      .limit(1),
  ])

  if (unlocked.error) throw new Error(`Lesson lock check failed: ${unlocked.error.message}`)
  if (unlocked.data === true) return false

  if (completed.error) throw new Error(`Lesson lock check failed: ${completed.error.message}`)
  return (completed.data || []).length === 0
}

/**
 * Mirrors the lesson loader: only a course reached through cohort sponsorship
 * can be locked by program order, and its instructor never is.
 */
async function lockedByProgramOrder(userId: string, courseId: string): Promise<boolean> {
  const access = await checkCourseAccess(supabaseAdmin, userId, courseId)
  if (access.accessType !== 'cohort_sponsored') return false

  const { data: course } = await supabaseAdmin
    .from('courses')
    .select('instructor_id')
    .eq('id', courseId)
    .maybeSingle()
  if (course?.instructor_id === userId) return false

  return (await getProgramLockForCourse(userId, courseId)).locked
}

/** The answer a route gives when it is asked for a locked lesson's material. */
export const LESSON_LOCKED_MESSAGE =
  'This lesson is locked. Complete the previous lesson and pass its quiz first.'
