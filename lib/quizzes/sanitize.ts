import { createHash } from 'node:crypto'
import { ID_BATCH, inBatches } from '@/lib/read-all'
import { supabaseAdmin } from '@/lib/supabase-admin'

/**
 * Parse a quiz's `questions` column, which may be stored as JSON or a
 * JSON string. Always returns an array.
 */
export function parseQuizQuestions(raw: unknown): any[] {
  let qs = raw
  if (typeof qs === 'string') {
    try {
      qs = JSON.parse(qs)
    } catch {
      qs = []
    }
  }
  return Array.isArray(qs) ? qs : []
}

/** Used when a quiz row has no pass mark set. */
const DEFAULT_PASS_PERCENTAGE = 70

/** Of one lesson's quizzes, oldest first, the one that counts: the first with questions. */
function quizThatCounts<Q extends { questions: unknown; pass_percentage: number | null }>(oldestFirst: Q[]) {
  for (const quiz of oldestFirst) {
    const questions = parseQuizQuestions(quiz.questions)
    if (questions.length > 0) {
      return { ...quiz, questions, pass_percentage: quiz.pass_percentage ?? DEFAULT_PASS_PERCENTAGE }
    }
  }
  return null
}

export interface SanitizedQuiz {
  id: string
  lesson_id: string
  title: string
  description: string | null
  pass_percentage: number
  time_limit: number | null
  questions: Array<{ id: string; question: string; options: string[] }>
  /** Sent back with the answers: see quizVersion. */
  version: string
}

/** The questions as a learner sees them: correct answers and explanations deliberately withheld. */
function asShown(questions: any[]): SanitizedQuiz['questions'] {
  return questions.map((q, i) => ({ id: q.id || `q-${i}`, question: q.question, options: q.options }))
}

/**
 * A short mark of the questions and options as shown. An answer is the place of
 * an option in its list, so after a teacher moves or rewords one, "the second"
 * means something else: grading compares this with the quiz as it is now.
 * Changing which answer is right, or the pass mark, does not change it.
 */
export function quizVersion(questions: any[]): string {
  return createHash('sha256').update(JSON.stringify(asShown(questions))).digest('hex').slice(0, 16)
}

/**
 * A lesson's quiz with its answers, for grading. Null when it has none, or none
 * with questions. Throws when it could not be read.
 *
 * Nothing in the database stops a lesson having two quizzes. The oldest with
 * questions counts, here and on the lesson page, so what is graded is what was
 * shown.
 */
export async function readLessonQuiz(lessonId: string) {
  // Select only columns that exist on `quizzes`. An earlier version asked for
  // `description` and `time_limit`, which the table does not have; the query
  // failed, its error was ignored, and no learner was ever shown a quiz.
  const { data, error } = await supabaseAdmin
    .from('quizzes')
    .select('id, title, pass_percentage, time_limit_minutes, questions')
    .eq('lesson_id', lessonId)
    .order('created_at')
    .order('id')
  if (error) throw new Error(`Failed to load lesson quiz: ${error.message}`)
  return quizThatCounts(data ?? [])
}

/** The quiz of each of these lessons that has one, by the same rule. Throws when they could not be read. */
export async function readQuizzesOfLessons(
  lessonIds: string[]
): Promise<Map<string, { title: string; pass_percentage: number }>> {
  if (lessonIds.length > ID_BATCH) {
    return new Map((await Promise.all(inBatches(lessonIds).map(readQuizzesOfLessons))).flatMap((part) => [...part]))
  }
  const { data, error } = await supabaseAdmin
    .from('quizzes')
    .select('id, lesson_id, title, pass_percentage, questions')
    .in('lesson_id', lessonIds)
    .order('created_at')
    .order('id')
  if (error) throw new Error(`Failed to load lesson quizzes: ${error.message}`)
  const found = new Map<string, { title: string; pass_percentage: number }>()
  for (const lessonId of lessonIds) {
    const quiz = quizThatCounts(data.filter((row) => row.lesson_id === lessonId))
    if (quiz) found.set(lessonId, { title: quiz.title, pass_percentage: quiz.pass_percentage })
  }
  return found
}

/**
 * The quiz of one lesson, for the person taking it.
 *
 * Learners get questions WITHOUT correct answers or explanations (those
 * come back from /api/quizzes/grade after submission). This is the single
 * source of truth for answer-stripping: both /api/quizzes/for-lesson and the
 * consolidated lesson-data loader call it, so correct_answer / explanation can
 * never leak into a client payload.
 */
export async function getLessonQuiz(lessonId: string): Promise<SanitizedQuiz | null> {
  const quiz = await readLessonQuiz(lessonId)
  return quiz && {
    id: quiz.id,
    lesson_id: lessonId,
    title: quiz.title,
    description: null, // the quizzes table has no description column
    pass_percentage: quiz.pass_percentage,
    time_limit: quiz.time_limit_minutes,
    questions: asShown(quiz.questions),
    version: quizVersion(quiz.questions),
  }
}

/**
 * Which of these lessons have a quiz with questions in it, for sequential
 * gating. Asks for the first question's words instead of every question bank
 * in the course. A quiz with none to show (no questions yet, or questions an
 * old version saved as text) is read in full, so the answer is always the one
 * `parseQuizQuestions` would give.
 *
 * Throws when they could not be read: "no quizzes" would open every lesson that
 * is waiting for one to be passed.
 */
export async function getQuizLessonIds(lessonIds: string[]): Promise<string[]> {
  if (lessonIds.length === 0) return []
  if (lessonIds.length > ID_BATCH) return (await Promise.all(inBatches(lessonIds).map(getQuizLessonIds))).flat()
  const { data, error } = await supabaseAdmin
    .from('quizzes')
    .select('id, lesson_id, first:questions->0->>question')
    .in('lesson_id', lessonIds)
  if (error) throw new Error(`Failed to load lesson quizzes: ${error.message}`)
  const rows = (data ?? []) as unknown as { id: string; lesson_id: string | null; first?: string | null }[]

  const unclear = rows.filter((row) => !row.first).map((row) => row.id)
  const filled = new Set<string>()
  if (unclear.length > 0) {
    const { data: whole, error: failed } = await supabaseAdmin.from('quizzes').select('id, questions').in('id', unclear)
    if (failed) throw new Error(`Failed to load lesson quizzes: ${failed.message}`)
    for (const quiz of whole ?? []) if (parseQuizQuestions(quiz.questions).length > 0) filled.add(quiz.id)
  }

  return rows
    .filter((row) => row.first || filled.has(row.id))
    .map((row) => row.lesson_id)
    .filter((id): id is string => !!id)
}

/** A lesson's quiz, and which lessons of the course have one. The quiz is null for a lesson of another course. */
export async function getSanitizedLessonQuiz(
  courseId: string,
  lessonId: string
): Promise<{ quiz: SanitizedQuiz | null; quizLessonIds: string[] }> {
  const { data: lessonRows, error } = await supabaseAdmin
    .from('lessons')
    .select('id')
    .eq('course_id', courseId)
  if (error) throw new Error(error.message)
  const lessonIds = (lessonRows || []).map((l) => l.id)
  const [quiz, quizLessonIds] = await Promise.all([
    lessonIds.includes(lessonId) ? getLessonQuiz(lessonId) : null,
    getQuizLessonIds(lessonIds),
  ])
  return { quiz, quizLessonIds }
}
