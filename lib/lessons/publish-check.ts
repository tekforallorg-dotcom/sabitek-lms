import { isModuleQuiz } from './module-quiz'

/**
 * What stops a course from being published: it has no lesson, or a quiz nobody
 * has written questions for. The database has the same rule (trigger
 * `courses_check_publish`, 20270102_teachers.sql) and has the last word; this is
 * for showing it before anybody presses Publish.
 */
export interface PublishCheck {
  noLessons: boolean
  /** Lessons whose quiz has no questions, in course order. */
  emptyQuizzes: { id: string; title: string }[]
}

type CheckedLesson = { id: string; title: string; content_type?: string | null }
type CheckedQuiz = { lesson_id: string | null; questions: unknown }

/** `questions` is a list, or now and then the same list as text. */
function hasQuestions(raw: unknown): boolean {
  let questions = raw
  if (typeof questions === 'string') {
    try {
      questions = JSON.parse(questions)
    } catch {
      return false
    }
  }
  return Array.isArray(questions) && questions.length > 0
}

export function checkPublish(lessons: CheckedLesson[], quizzes: CheckedQuiz[]): PublishCheck {
  const begun = new Set(quizzes.map((quiz) => quiz.lesson_id))
  const written = new Set(quizzes.filter((quiz) => hasQuestions(quiz.questions)).map((quiz) => quiz.lesson_id))
  return {
    noLessons: lessons.length === 0,
    emptyQuizzes: lessons
      .filter((lesson) => (isModuleQuiz(lesson) || begun.has(lesson.id)) && !written.has(lesson.id))
      .map(({ id, title }) => ({ id, title })),
  }
}

export const mayPublish = (check: PublishCheck) => !check.noLessons && check.emptyQuizzes.length === 0

/** The database's own words for its refusal, in plain ones. Null: it was something else. */
export function publishRefusal(message: string | undefined): string | null {
  if (message?.includes('course_has_no_lessons')) return 'Add a lesson before publishing.'
  if (message?.includes('course_has_empty_quiz')) return 'A quiz in this course has no questions yet. Add questions before publishing.'
  return null
}
