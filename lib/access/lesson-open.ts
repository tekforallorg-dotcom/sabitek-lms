import { supabaseAdmin } from '@/lib/supabase-admin'
import { checkCourseAccess } from '@/lib/course-access'
import { getProgramLockForCourse } from '@/lib/access/program-sequence'
import { accessTypeOf, programsInPlay, type CourseCover } from '@/lib/access/course-cover.server'
import type { CourseFacts } from '@/lib/access/course-open.server'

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
 * Throws when the database cannot answer either question. Callers
 * already turn an error into a "try again" response; treating an outage as
 * "locked" would tell a learner to go back and redo work they have done.
 *
 * `known` is for a route that has read the course and its cover already (or is
 * reading them), so the program order is not looked up from the start again.
 */
export async function isLessonLocked(
  userId: string,
  lessonId: string,
  courseId: string,
  known?: { course: CourseFacts; cover: Promise<CourseCover> | null }
): Promise<boolean> {
  const [bySequence, byProgram] = await Promise.all([
    lockedByLessonOrder(userId, lessonId),
    known ? lockedByKnownProgram(userId, known.course, known.cover) : lockedByProgramOrder(userId, courseId),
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

  const { data: course, error } = await supabaseAdmin
    .from('courses')
    .select('instructor_id')
    .eq('id', courseId)
    .maybeSingle()
  if (error) throw new Error(`Lesson lock check failed: ${error.message}`)
  if (course?.instructor_id === userId) return false

  return (await getProgramLockForCourse(userId, courseId)).locked
}

async function lockedByKnownProgram(
  userId: string,
  course: CourseFacts,
  reading: Promise<CourseCover> | null
): Promise<boolean> {
  if (course.instructor_id === userId) return false
  const cover = await reading
  if (accessTypeOf(course, cover) !== 'cohort_sponsored') return false
  return (await getProgramLockForCourse(userId, course.id, programsInPlay(cover))).locked
}

/** The answer a route gives when it is asked for a locked lesson's material. */
export const LESSON_LOCKED_MESSAGE =
  'This lesson is locked. Complete the previous lesson and pass its quiz first.'
