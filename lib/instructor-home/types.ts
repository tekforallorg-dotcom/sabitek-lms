/**
 * What the instructor routes send to the pages, already reduced to what the
 * pages draw. Shared by the routes, the pages and the tests.
 */

/**
 * One learner at one lesson, as a single letter, so a course of 400 with 24
 * lessons travels as 400 short strings.
 *
 *   d  done      lesson completed, and its quiz (if it has one) passed
 *   r  retry     quiz attempted, pass still required
 *   o  open      next in the course's own order, with something still to do. It
 *                says nothing about access, which a programme can still hold back
 *   l  locked    an earlier lesson or quiz comes first
 *
 * A learner can have more than one r or o: a quiz added to a lesson they had
 * already completed leaves a gap behind them. Their PLACE is only ever one of
 * these, the first (see `next`), and every count is made from the place.
 */
export type LessonState = 'd' | 'r' | 'o' | 'l'

export type CourseStatus = 'draft' | 'published' | 'unpublished' | 'archived'

export interface HomeCourse {
  id: string
  title: string
  slug: string
  status: CourseStatus
  createdAt: string | null
  /** The course's own picture, or null when it has none. */
  cover: string | null
  lessons: number
  /** Null when it could not be counted. Never 0 for "unknown". */
  learners: number | null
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
  /**
   * The learner's one place on the course: the first lesson with something
   * still to do, or -1 when everything is done.
   */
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

/** What the menu, the search and the course list need. No learner is in it. */
export interface CourseList {
  courses: HomeCourse[]
  /** Unanswered questions across all of the instructor's courses; null when they could not be counted. */
  questions: number | null
  /** Null when the steps could not be worked out. */
  setup: SetupStep[] | null
}

export interface InstructorHome extends CourseList {
  /** Null only when the instructor has no course at all. */
  selected: HomeSelected | null
}

/** One learner's record: what the side column adds to the register row. */
export interface LearnerDetail {
  joined: string | null
  completed: { lesson: string; at: string }[]
  attempts: { lesson: string; score: number; passed: boolean; at: string }[]
  /** The course that comes first in the learner's programme, while it still locks this one. */
  behind: string | null
}

/** One lesson's quiz results, for the learners in the register. */
export interface LessonDetail {
  attempts: number
  people: number
  peoplePassed: number
  averageScore: number | null
  /** When the quiz was last saved. Answers given before that are not counted per question. */
  changedAt: string | null
  /** How many of the attempts the figures per question are counted from. */
  counted: number
  questions: {
    text: string
    /** Answers recorded, one for each counted attempt that included the question. */
    answers: number
    correct: number
    people: number
  }[]
}

export interface InboxQuestion {
  id: string
  question: string
  askedAt: string
  name: string
  course: { id: string; title: string }
  /** Title of the lesson it was asked in. */
  lesson: string
  answer: string | null
  answeredAt: string | null
}

/** A page of the questions inbox. */
export interface Inbox {
  questions: InboxQuestion[]
  waiting: number
  answered: number
  /** Send this back to get the page after this one; null on the last page. */
  after: string | null
}
