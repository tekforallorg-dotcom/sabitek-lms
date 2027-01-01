import { parseQuizQuestions } from '@/lib/quizzes/sanitize'
import { inBatches, readAllIn } from '@/lib/read-all'
import { supabaseAdmin } from '@/lib/supabase-admin'

/** The quiz of a lesson as it is now. `ids` is null when a question has no id of its own to know it by. */
export interface QuizNow {
  ids: Set<string> | null
  changedAt: string | null
}

/** The oldest quiz with questions counts, as on the lesson page. */
async function quizzesNow(lessonIds: string[]): Promise<Map<string, QuizNow>> {
  const quizzes = await readAllIn(lessonIds, (batch) =>
    supabaseAdmin.from('quizzes').select('id, lesson_id, questions, created_at, updated_at').in('lesson_id', batch)
  )
  const now = new Map<string, QuizNow>()
  for (const quiz of quizzes.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id))) {
    const questions = parseQuizQuestions(quiz.questions)
    if (!quiz.lesson_id || questions.length === 0 || now.has(quiz.lesson_id)) continue
    const ids = questions.map((question) => question.id)
    now.set(quiz.lesson_id, { ids: ids.every(Boolean) ? new Set(ids) : null, changedAt: quiz.updated_at ?? quiz.created_at })
  }
  return now
}

/**
 * Was it this quiz they passed? A teacher who corrects a word or adds a question
 * does not take anybody's pass away; one who writes a new quiz in its place
 * asks for a new one. So at least half of what is asked now has to have been
 * asked then. Where the questions cannot be told apart (a quiz or an old attempt
 * without ids), it counts if the quiz has not been changed since.
 */
export function isPassOf(now: QuizNow | undefined, answers: unknown, passedAt: string | null): boolean {
  // No quiz with questions any more: there is nothing left to pass.
  if (!now) return true
  const asked = new Set(Array.isArray(answers) ? answers.map((answer) => answer?.question_id).filter(Boolean) : [])
  if (now.ids && asked.size > 0) return [...now.ids].filter((id) => asked.has(id)).length * 2 >= now.ids.size
  return !!passedAt && !!now.changedAt && Date.parse(now.changedAt) <= Date.parse(passedAt)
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
    quizzesNow(lessonIds),
    Promise.all(
      inBatches(lessonIds).map((lessons) =>
        readAllIn(userIds, (users) =>
          supabaseAdmin
            .from('quiz_attempts')
            .select('id, user_id, lesson_id, score_percentage, answers, created_at')
            .in('user_id', users)
            .in('lesson_id', lessons)
            .eq('passed', true)
        )
      )
    ),
  ])
  const best = new Map<string, Map<string, number>>()
  for (const { user_id, lesson_id, score_percentage, answers, created_at } of attempts.flat()) {
    if (!isPassOf(now.get(lesson_id), answers, created_at)) continue
    const scores = best.get(user_id) ?? new Map<string, number>()
    best.set(user_id, scores.set(lesson_id, Math.max(scores.get(lesson_id) ?? 0, score_percentage)))
  }
  return best
}
