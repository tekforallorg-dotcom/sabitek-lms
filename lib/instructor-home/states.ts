import {
  buildLessonSequence,
  computeLockMap,
  type GatingLesson,
  type GatingModule,
} from '@/lib/lesson-gating'
import type { HomeLearner, LessonState } from './types'

/**
 * Where each learner stands at each lesson.
 *
 * Order and unlocking come from lib/lesson-gating.ts, the same rules the
 * lesson pages and the database use. Nothing here decides who may open what;
 * it only names the result for the instructor. It is about this course's own
 * lessons, not about access: a programme can still keep a learner out, so the
 * words here say what comes next and never that it is open to them.
 */

export interface LearnerFacts {
  /** Lessons with a recorded completion. */
  completed: Set<string>
  /** Lessons whose quiz the learner has passed at least once. */
  passed: Set<string>
  /** Lessons whose quiz the learner has tried at least once. */
  attempted: Set<string>
}

export interface LearnerStates {
  states: string
  next: number
  quizOnly: boolean
}

export { buildLessonSequence }
export type { GatingLesson, GatingModule }

export function lessonStates(
  sequence: GatingLesson[],
  quizLessons: Set<string>,
  facts: LearnerFacts
): LearnerStates {
  const locks = computeLockMap(sequence, facts.completed, quizLessons, facts.passed)
  let next = -1
  let states = ''

  sequence.forEach((lesson, index) => {
    const hasQuiz = quizLessons.has(lesson.id)
    const completed = facts.completed.has(lesson.id)
    let state: LessonState
    if (completed && (!hasQuiz || facts.passed.has(lesson.id))) state = 'd'
    else if (locks.get(lesson.id)?.locked) state = 'l'
    else if (hasQuiz && facts.attempted.has(lesson.id) && !facts.passed.has(lesson.id)) state = 'r'
    else state = 'o'
    states += state
    if (state !== 'd' && next < 0) next = index
  })

  return { states, next, quizOnly: next >= 0 && facts.completed.has(sequence[next].id) }
}

/** The learner's one place is a quiz they have tried and not passed. */
export const isRetrying = (learner: HomeLearner) => learner.next >= 0 && learner.states[learner.next] === 'r'

/** The lesson where most learners are retrying the quiz (the earliest on a tie), or null when nobody is. */
export function mostRetried(learners: HomeLearner[]): { lesson: number; learners: number } | null {
  const at = new Map<number, number>()
  for (const learner of learners) if (isRetrying(learner)) at.set(learner.next, (at.get(learner.next) ?? 0) + 1)
  let most: { lesson: number; learners: number } | null = null
  for (const [lesson, n] of at) {
    if (!most || n > most.learners || (n === most.learners && lesson < most.lesson)) most = { lesson, learners: n }
  }
  return most
}

const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

/** By name, as a school register is. */
export function sortByName(learners: HomeLearner[]): HomeLearner[] {
  return [...learners].sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1))
}
