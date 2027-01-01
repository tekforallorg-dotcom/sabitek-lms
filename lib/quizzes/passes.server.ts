import { parseQuizQuestions } from '@/lib/quizzes/sanitize'
import { inBatches, readAllIn } from '@/lib/read-all'
import { supabaseAdmin } from '@/lib/supabase-admin'

const idOf = (question: { id?: string }, place: number) => question.id || `q-${place}`

/** The questions each of these lessons asks now, by id. The oldest quiz with questions counts, as on the lesson page. */
async function questionsNow(lessonIds: string[]): Promise<Map<string, Set<string>>> {
  const quizzes = await readAllIn(lessonIds, (batch) =>
    supabaseAdmin.from('quizzes').select('id, lesson_id, questions, created_at').in('lesson_id', batch)
  )
  const now = new Map<string, Set<string>>()
  for (const quiz of quizzes.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id))) {
    const questions = parseQuizQuestions(quiz.questions)
    if (quiz.lesson_id && questions.length > 0 && !now.has(quiz.lesson_id)) now.set(quiz.lesson_id, new Set(questions.map(idOf)))
  }
  return now
}

/**
 * Was it this quiz they passed? A teacher who corrects a word or adds a question
 * does not take anybody's pass away; one who writes a new quiz in its place
 * asks for a new one. So at least half of what is asked now has to have been
 * asked then. An attempt that does not say what it answered is taken at its word.
 */
export function isPassOf(now: Set<string> | undefined, answers: unknown): boolean {
  if (!now || !Array.isArray(answers)) return true
  const asked = new Set(answers.map((answer) => answer?.question_id).filter(Boolean))
  if (asked.size === 0) return true
  return [...now].filter((id) => asked.has(id)).length * 2 >= now.size
}

/**
 * Each person's best passing score in the quiz of each of these lessons:
 * person, then lesson, then score. No entry: not passed. Whether an attempt
 * passed was decided by the quiz's own pass mark when it was handed in.
 *
 * Reads every attempt, however many. Throws when they could not be read.
 */
export async function readBestPasses(userIds: string[], lessonIds: string[]): Promise<Map<string, Map<string, number>>> {
  const [now, attempts] = await Promise.all([
    questionsNow(lessonIds),
    Promise.all(
      inBatches(lessonIds).map((lessons) =>
        readAllIn(userIds, (users) =>
          supabaseAdmin
            .from('quiz_attempts')
            .select('id, user_id, lesson_id, score_percentage, answers')
            .in('user_id', users)
            .in('lesson_id', lessons)
            .eq('passed', true)
        )
      )
    ),
  ])
  const best = new Map<string, Map<string, number>>()
  for (const { user_id, lesson_id, score_percentage, answers } of attempts.flat()) {
    if (!isPassOf(now.get(lesson_id), answers)) continue
    const scores = best.get(user_id) ?? new Map<string, number>()
    best.set(user_id, scores.set(lesson_id, Math.max(scores.get(lesson_id) ?? 0, score_percentage)))
  }
  return best
}
