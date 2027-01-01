import { inBatches, readAllIn } from '@/lib/read-all'
import { supabaseAdmin } from '@/lib/supabase-admin'

/**
 * Each person's best passing score in the quiz of each of these lessons:
 * person, then lesson, then score. No entry: not passed. Whether an attempt
 * passed was decided by the quiz's own pass mark when it was handed in.
 *
 * Reads every attempt, however many. Throws when they could not be read.
 */
export async function readBestPasses(userIds: string[], lessonIds: string[]): Promise<Map<string, Map<string, number>>> {
  const attempts = await Promise.all(
    inBatches(lessonIds).map((lessons) =>
      readAllIn(userIds, (users) =>
        supabaseAdmin
          .from('quiz_attempts')
          .select('id, user_id, lesson_id, score_percentage')
          .in('user_id', users)
          .in('lesson_id', lessons)
          .eq('passed', true)
      )
    )
  )
  const best = new Map<string, Map<string, number>>()
  for (const { user_id, lesson_id, score_percentage } of attempts.flat()) {
    const scores = best.get(user_id) ?? new Map<string, number>()
    best.set(user_id, scores.set(lesson_id, Math.max(scores.get(lesson_id) ?? 0, score_percentage)))
  }
  return best
}
