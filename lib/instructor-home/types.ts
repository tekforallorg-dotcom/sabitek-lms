/**
 * What GET /api/instructor/home sends to the page, already reduced to what the
 * page draws. Shared by the route, the page and the tests.
 */

/**
 * One learner at one lesson, as a single letter, so a class of 400 with 24
 * lessons travels as 400 short strings.
 *
 *   d  done      lesson completed, and its quiz (if it has one) passed
 *   r  retry     quiz attempted, pass still required
 *   o  open      open to the learner now
 *   l  locked    an earlier lesson or quiz comes first
 */
export type LessonState = 'd' | 'r' | 'o' | 'l'

export type CourseStatus = 'draft' | 'published' | 'archived'

export interface HomeCourse {
  id: string
  title: string
  slug: string
  status: CourseStatus
  createdAt: string | null
  lessons: number
  learners: number
}

export interface HomeLesson {
  id: string
  title: string
  /** Null for a legacy lesson that belongs to no module. */
  module: string | null
  /** Pass mark in percent, or null when the lesson has no quiz. */
  passMark: number | null
}

export interface HomeLearner {
  id: string
  name: string
  /** One LessonState letter per lesson, in course order. */
  states: string
  /** Lesson index the learner has to do next, or -1 when everything is done. */
  next: number
  /** The next step is a quiz: the lesson itself is already completed. */
  quizOnly: boolean
  /** Date of the last recorded lesson completion, or null. */
  last: string | null
}

export type HomeChange =
  | { kind: 'joined'; at: string; name: string; count: number }
  | { kind: 'completed'; at: string; name: string; lesson: number; count: number }
  | { kind: 'finished'; at: string; name: string }
  | { kind: 'asked'; at: string; name: string; lesson: number }

export interface HomeSelected {
  course: HomeCourse
  /** What this course calls its learners, in lower case. */
  words: { one: string; many: string }
  lessons: HomeLesson[]
  learners: HomeLearner[]
  /** Unanswered questions from learners on this course. */
  questions: number
  changes: HomeChange[]
}

export interface SetupStep {
  key: string
  label: string
  description: string
  href: string
  done: boolean
}

export interface InstructorHome {
  courses: HomeCourse[]
  /** Unanswered questions across all of the instructor's courses. */
  questions: number
  setup: SetupStep[]
  /** Null only when the instructor has no course at all. */
  selected: HomeSelected | null
}

/** One learner's record: what the side column adds to the register row. */
export interface LearnerDetail {
  joined: string | null
  completed: { lesson: string; at: string }[]
  attempts: { lesson: string; score: number; passed: boolean; at: string }[]
}

/** One lesson's quiz results. Attempts and people are counted separately. */
export interface LessonDetail {
  attempts: number
  people: number
  peoplePassed: number
  averageScore: number | null
  questions: {
    text: string
    /** Answers recorded, one for each attempt that included the question. */
    answers: number
    correct: number
    people: number
  }[]
}
