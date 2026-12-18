import { supabaseAdmin } from '@/lib/supabase-admin'

/**
 * Is this lesson still locked for this person by the course's lesson order?
 *
 * The lesson page works the locks out in the browser, which only hides the
 * lesson. Server routes that hand out a lesson's material (its quiz, a
 * summary of its text, answers grounded in it) ask here, so a locked lesson
 * cannot be reached by calling the route directly.
 *
 * Uses the database's own rule, `is_lesson_unlocked`, which is also what
 * decides whether a lesson may be marked complete: the course's instructor
 * and platform super admins are never locked, everyone else needs every
 * earlier lesson completed and its quiz passed. A lesson the person has
 * already completed stays open for review, as it does on the lesson page.
 *
 * Throws when the database cannot answer. Callers already turn an error into
 * a "try again" response; treating an outage as "locked" would tell a learner
 * to go back and redo work they have done.
 */
export async function isLessonLocked(userId: string, lessonId: string): Promise<boolean> {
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

/** The answer a route gives when it is asked for a locked lesson's material. */
export const LESSON_LOCKED_MESSAGE =
  'This lesson is locked. Complete the previous lesson and pass its quiz first.'
