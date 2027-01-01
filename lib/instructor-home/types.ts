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
  /** It belongs to a school: learners join by their class link, not by themselves. */
  school: boolean
  /** The course's own picture, or null when it has none. */
  cover: string | null
  /** Null when it could not be counted, as with the learners. */
  lessons: number | null
  /** Null when it could not be counted. Never 0 for "unknown". */
  learners: number | null
}

export interface HomeLesson {
  id: string
  title: string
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
}

export interface HomeSelected {
  course: HomeCourse
  /** What this course calls its learners, in lower case. */
  words: { one: string; many: string }
  lessons: HomeLesson[]
  learners: HomeLearner[]
  /** Unanswered questions from learners on this course. */
  questions: number
}

export interface SetupStep {
  key: string
  label: string
  description: string
  href: string
  done: boolean
  /** Not needed to go on. */
  optional?: boolean
}

/** What the course cards and the choice of course need. No learner is in it. */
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

/** The questions inbox, from the first question on. */
export interface Inbox {
  questions: InboxQuestion[]
  waiting: number
  answered: number
  /** There are more than were asked for. */
  more: boolean
}

/** One learner on the course results page: where they stand, and since when. */
export interface ResultsLearner extends HomeLearner {
  joinedAt: string | null
  /** When they last finished a lesson of this course; null when they never have. */
  lastFinished: string | null
}

export interface QuestionResult {
  /** Its place in the quiz, from 1. */
  number: number
  text: string
  /** Learners whose first try has an answer to it. */
  answered: number
  /** Ids of the learners whose first answer to it was wrong. */
  missed: string[]
}

/** One lesson's quiz. Everything is counted by learner, never by try. */
export interface QuizResult {
  lesson: { id: string; title: string; number: number }
  /** Learners who have tried it. */
  tried: number
  passedFirst: number
  /** Passed by now, the first time or later. */
  passed: number
  /** When the quiz was last saved. */
  changedAt: string | null
  /** Learners whose first try was before that: it may have been at other questions. */
  before: number
  /**
   * The fewest first tries that any question of today has a readable answer
   * from. What is said about the questions rests on at least so many.
   */
  usable: number
  questions: QuestionResult[]
}

export interface CourseResults {
  course: HomeCourse
  words: HomeSelected['words']
  lessons: HomeLesson[]
  learners: ResultsLearner[]
  /** The quizzes that have questions, in the order of the lessons. */
  quizzes: QuizResult[]
}
