import type { LessonDetail } from './types'

/**
 * Quiz results for one lesson. Attempts and people are counted separately: one
 * learner who tried three times is three attempts and one person.
 *
 * Whether somebody tried, scored and passed is true whatever the quiz says
 * today. What they answered to a question is not: an attempt stores only the
 * question's id, and the editor keeps the id when the words change. So the
 * figures per question use only attempts made since the quiz was last saved,
 * and say how many that is.
 */

export interface AttemptRow {
  user_id: string
  score_percentage: number | null
  passed: boolean
  answers: unknown
  created_at: string
}

interface AnswerRow {
  question_id?: string
  is_correct?: boolean
}

interface QuestionRow {
  id?: string
  question?: string
}

export function summariseQuiz(
  questions: QuestionRow[],
  changedAt: string | null,
  attempts: AttemptRow[]
): LessonDetail {
  const people = new Set<string>()
  const peoplePassed = new Set<string>()
  const byQuestion = new Map<string, { answers: number; correct: number; people: Set<string> }>()
  const changed = changedAt ? Date.parse(changedAt) : 0
  let score = 0
  let counted = 0

  for (const attempt of attempts) {
    people.add(attempt.user_id)
    if (attempt.passed) peoplePassed.add(attempt.user_id)
    score += attempt.score_percentage ?? 0

    if (Date.parse(attempt.created_at) < changed) continue
    counted++
    for (const answer of (Array.isArray(attempt.answers) ? attempt.answers : []) as AnswerRow[]) {
      if (!answer.question_id) continue
      const tally = byQuestion.get(answer.question_id) ?? { answers: 0, correct: 0, people: new Set<string>() }
      tally.answers++
      if (answer.is_correct) tally.correct++
      tally.people.add(attempt.user_id)
      byQuestion.set(answer.question_id, tally)
    }
  }

  return {
    attempts: attempts.length,
    people: people.size,
    peoplePassed: peoplePassed.size,
    averageScore: attempts.length > 0 ? Math.round(score / attempts.length) : null,
    changedAt,
    counted,
    questions: questions.map((question, i) => {
      const tally = byQuestion.get(question.id || `q-${i}`)
      return {
        text: question.question || `Question ${i + 1}`,
        answers: tally?.answers ?? 0,
        correct: tally?.correct ?? 0,
        people: tally?.people.size ?? 0,
      }
    }),
  }
}
