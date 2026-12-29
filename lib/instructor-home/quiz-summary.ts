import type { LessonDetail } from './types'

/**
 * Quiz results for one lesson, counted the way the course analytics route
 * counts them (every recorded attempt), with people counted beside attempts:
 * one learner who tried three times is three attempts and one person.
 */

export interface AttemptRow {
  user_id: string
  score_percentage: number | null
  passed: boolean
  answers: unknown
}

interface AnswerRow {
  question_id?: string
  is_correct?: boolean
}

interface QuestionRow {
  id?: string
  question?: string
}

export function summariseQuiz(questions: QuestionRow[], attempts: AttemptRow[]): LessonDetail {
  const people = new Set<string>()
  const peoplePassed = new Set<string>()
  const byQuestion = new Map<string, { answers: number; correct: number; people: Set<string> }>()
  let score = 0

  for (const attempt of attempts) {
    people.add(attempt.user_id)
    if (attempt.passed) peoplePassed.add(attempt.user_id)
    score += attempt.score_percentage ?? 0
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
