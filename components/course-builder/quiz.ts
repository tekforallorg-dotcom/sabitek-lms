/** A quiz as the quiz editor works on it. */

export interface Question {
  id: string
  question: string
  options: string[]
  /** -1: nobody has said yet which one is right. It is never saved like that. */
  correct_answer: number
  explanation?: string
}

export interface QuizForm {
  title: string
  /** Null while the field is empty. */
  pass_percentage: number | null
  time_limit_minutes: number | null
  questions: Question[]
}

export interface QuizRow {
  id: string
  title: string | null
  pass_percentage: number | null
  time_limit_minutes: number | null
  questions: unknown
  /** Changes at every save: which version this is. */
  updated_at?: string | null
}

export const USUAL_PASS_MARK = 70

export const blankQuestion = (n = 0): Question => ({ id: `${Date.now()}${n || ''}`, question: '', options: ['', '', '', ''], correct_answer: -1, explanation: '' })

/** `questions` is a list, or now and then the same list as text. */
function listOf(raw: unknown): Question[] {
  let list = raw
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list)
    } catch {
      return []
    }
  }
  return Array.isArray(list) ? list : []
}

/**
 * Nothing in the database stops a lesson having two quizzes. Learners get the
 * oldest one with questions (lib/quizzes/sanitize.ts), so that is the one to edit.
 */
export const quizToEdit = <T extends { questions: unknown }>(oldestFirst: T[]): T | null =>
  oldestFirst.find((quiz) => listOf(quiz.questions).length > 0) ?? oldestFirst[0] ?? null

export const formOfQuiz = (row: QuizRow): QuizForm => ({
  title: row.title || '',
  pass_percentage: row.pass_percentage || USUAL_PASS_MARK,
  time_limit_minutes: row.time_limit_minutes || null,
  questions: listOf(row.questions),
})

/** The same, whatever order the database keeps the parts in. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}

/** How many right answers pass, by the same sum as the grading. */
export function neededToPass(questions: number, passMark: number): number {
  let right = 0
  while (right < questions && Math.round((right / questions) * 100) < passMark) right++
  return right
}

export type QuizFault = { where: string; question?: number; message: string }

/** The first thing that is missing, and where. Null: it can be saved. */
export function faultIn(form: QuizForm): QuizFault | null {
  if (form.questions.length === 0) return { where: 'add', message: 'Add a question first.' }
  for (const [n, one] of form.questions.entries()) {
    if (!one.question?.trim()) return { where: `q${n}`, question: n, message: 'Write the question.' }
    const empty = (one.options ?? []).findIndex((option) => !option?.trim())
    if (empty !== -1) return { where: `q${n}-o${empty}`, question: n, message: `Write answer ${empty + 1}.` }
    if (!(one.correct_answer >= 0 && one.correct_answer < one.options.length)) return { where: `q${n}-r0`, question: n, message: 'Choose the right answer.' }
  }
  if (!form.title.trim()) return { where: 'title', message: 'Give the quiz a title.' }
  if (form.pass_percentage !== null && (form.pass_percentage < 1 || form.pass_percentage > 100)) return { where: 'pass', message: 'The pass mark is a number from 1 to 100.' }
  return null
}
