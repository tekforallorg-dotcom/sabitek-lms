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

/**
 * Where a learner stands seen from one lesson. All of these come from the
 * learner's one place, so at any lesson everybody is in exactly one group, and
 * nobody is waiting at two lessons.
 */
const place = (learner: HomeLearner) => (learner.next < 0 ? Number.MAX_SAFE_INTEGER : learner.next)

export const isRetrying = (learner: HomeLearner) => learner.next >= 0 && learner.states[learner.next] === 'r'
/** Past this lesson: it, and everything before it, is done. */
export const isPast = (learner: HomeLearner, lesson: number) => place(learner) > lesson
export const isEarlier = (learner: HomeLearner, lesson: number) => place(learner) < lesson

export interface CourseSurvey {
  /**
   * Per lesson: learners past it, needing another try at its quiz, having it
   * next, still on an earlier lesson. `past` is about where people are, not
   * about marks: somebody with an older gap can have completed this lesson and
   * be counted as on an earlier one.
   */
  past: number[]
  retry: number[]
  next: number[]
  earlier: number[]
  /** Learners who have finished every lesson. */
  finished: number
}

export function surveyCourse(learners: HomeLearner[], lessonCount: number): CourseSurvey {
  const row = () => new Array<number>(lessonCount).fill(0)
  const survey: CourseSurvey = { past: row(), retry: row(), next: row(), earlier: row(), finished: 0 }
  for (const learner of learners) {
    if (lessonCount > 0 && learner.next < 0) survey.finished++
    for (let i = 0; i < lessonCount; i++) {
      const group = isPast(learner, i)
        ? survey.past
        : isEarlier(learner, i)
          ? survey.earlier
          : isRetrying(learner)
            ? survey.retry
            : survey.next
      group[i]++
    }
  }
  return survey
}

const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

/** By name, as a school register is. */
export function sortByName(learners: HomeLearner[]): HomeLearner[] {
  return [...learners].sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1))
}
