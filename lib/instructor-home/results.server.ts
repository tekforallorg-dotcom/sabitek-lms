import { parseQuizQuestions } from '@/lib/quizzes/sanitize'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { courseBySlug, readRegister, type Viewer } from './load.server'
import { readAll } from './paging'
import type { CourseResults, HomeLesson, QuizResult } from './types'

/**
 * How one course is going, for the instructor whose course it is.
 *
 * Who is a learner, what counts as finished and who needs help come from the
 * same reader as Home, so the two pages never disagree. Every row is read once,
 * however many there are (see paging.ts), and a read that fails fails the whole
 * answer: nothing here is ever 0 because it could not be read.
 */

interface QuizRow {
  id: string
  lesson_id: string | null
  questions: unknown
  created_at: string | null
  updated_at: string | null
}

interface AttemptRow {
  id: string
  user_id: string
  lesson_id: string
  passed: boolean
  answers: unknown
  created_at: string
}

const byTime = (a: { created_at: string | null; id: string }, b: { created_at: string | null; id: string }) =>
  Date.parse(a.created_at ?? '') - Date.parse(b.created_at ?? '') || (a.id < b.id ? -1 : 1)

/**
 * A try does not say which version of the quiz it was made on, and a question
 * keeps its id when its words or its right answer are changed. So an answer is
 * taken as an answer to today's question only when the quiz has not been saved
 * since. The tries before that still count as tries.
 */
export function quizResults(
  lessons: HomeLesson[],
  learners: Set<string>,
  quizRows: QuizRow[],
  attempts: AttemptRow[]
): QuizResult[] {
  // Nothing stops a lesson having two quizzes: the oldest with questions is the one learners see.
  const quizOf = new Map<string, QuizRow>()
  for (const quiz of [...quizRows].sort(byTime)) {
    if (!quiz.lesson_id || quizOf.has(quiz.lesson_id) || parseQuizQuestions(quiz.questions).length === 0) continue
    quizOf.set(quiz.lesson_id, quiz)
  }
  const triesAt = new Map<string, AttemptRow[]>()
  for (const attempt of attempts) {
    if (!learners.has(attempt.user_id)) continue
    const there = triesAt.get(attempt.lesson_id)
    if (there) there.push(attempt)
    else triesAt.set(attempt.lesson_id, [attempt])
  }

  return lessons.flatMap((lesson, index) => {
    const quiz = quizOf.get(lesson.id)
    if (!quiz) return []
    const first = new Map<string, AttemptRow>()
    const passed = new Set<string>()
    for (const attempt of (triesAt.get(lesson.id) ?? []).sort(byTime)) {
      if (!first.has(attempt.user_id)) first.set(attempt.user_id, attempt)
      if (attempt.passed) passed.add(attempt.user_id)
    }
    const changedAt = quiz.updated_at ?? quiz.created_at
    const ofToday = [...first.values()].filter((attempt) => changedAt && Date.parse(changedAt) <= Date.parse(attempt.created_at))
    const asked = parseQuizQuestions(quiz.questions)
    const ids = asked.map((question, i): string => question.id || `q-${i}`)
    const questions = asked.map((question, i) => {
      // Two questions with one id cannot be told apart in the answers.
      const own = ids.indexOf(ids[i]) === ids.lastIndexOf(ids[i])
      let answered = 0
      const missed: string[] = []
      for (const attempt of own ? ofToday : []) {
        const answers = Array.isArray(attempt.answers) ? (attempt.answers as ({ question_id?: string; is_correct?: boolean } | null)[]) : []
        const given = answers.find((one) => one?.question_id === ids[i])
        // No answer, or one that does not say whether it was right, says nothing.
        if (typeof given?.is_correct !== 'boolean') continue
        answered++
        if (!given.is_correct) missed.push(attempt.user_id)
      }
      return { number: i + 1, text: String(question.question ?? ''), answered, missed }
    })
    return [
      {
        lesson: { ...lesson, number: index + 1 },
        tried: first.size,
        passedFirst: [...first.values()].filter((attempt) => attempt.passed).length,
        passed: passed.size,
        changedAt,
        before: first.size - ofToday.length,
        usable: Math.min(...questions.map((question) => question.answered)),
        questions,
      },
    ]
  })
}

export async function loadCourseResults(viewer: Viewer, slug: string): Promise<CourseResults> {
  const row = await courseBySlug(viewer, slug)
  const { course, words, lessons, learners, enrolments, quizRows, completions, attempts } = await readRegister(row, {
    quizzes: readAll((options) =>
      supabaseAdmin
        .from('quizzes')
        .select('id, lesson_id, questions, created_at, updated_at, lessons!inner(course_id)', options)
        .eq('lessons.course_id', row.id)
    ),
    completions: readAll((options) =>
      supabaseAdmin
        .from('user_progress')
        .select('id, user_id, lesson_id, completed_at', options)
        .eq('course_id', row.id)
        .not('completed_at', 'is', null)
    ),
    attempts: readAll((options) =>
      supabaseAdmin
        .from('quiz_attempts')
        .select('id, user_id, lesson_id, passed, answers, created_at', options)
        .eq('course_id', row.id)
    ),
  })

  const ours = new Set(lessons.map((lesson) => lesson.id))
  const last = new Map<string, string>()
  for (const { user_id, lesson_id, completed_at } of completions) {
    if (!completed_at || !ours.has(lesson_id)) continue
    const known = last.get(user_id)
    if (!known || Date.parse(completed_at) > Date.parse(known)) last.set(user_id, completed_at)
  }
  const joined = new Map(enrolments.map((enrolment) => [enrolment.user_id, enrolment.enrolled_at]))

  return {
    course,
    words,
    lessons,
    learners: learners.map((learner) => ({
      ...learner,
      joinedAt: joined.get(learner.id) ?? null,
      lastFinished: last.get(learner.id) ?? null,
    })),
    quizzes: quizResults(lessons, new Set(learners.map((learner) => learner.id)), quizRows, attempts),
  }
}
