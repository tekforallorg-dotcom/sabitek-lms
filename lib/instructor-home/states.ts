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
 * it only names the result for the instructor.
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

export const isDone = (learner: HomeLearner, lesson: number) => learner.states[lesson] === 'd'
export const isRetry = (learner: HomeLearner, lesson: number) => learner.states[lesson] === 'r'
export const isReady = (learner: HomeLearner, lesson: number) => learner.states[lesson] === 'o'
/** At this lesson now: ready to begin, or needing another try at its quiz. */
export const isWaiting = (learner: HomeLearner, lesson: number) =>
  isRetry(learner, lesson) || isReady(learner, lesson)
export const isEarlier = (learner: HomeLearner, lesson: number) => learner.states[lesson] === 'l'

export type RegisterFilter = 'all' | 'done' | 'retry' | 'ready' | 'waiting' | 'earlier'

/** The filters under the class shape. Every learner is in exactly one of done, retry, ready, earlier. */
export const FILTERS: Record<RegisterFilter, (learner: HomeLearner, lesson: number) => boolean> = {
  all: () => true,
  done: isDone,
  retry: isRetry,
  ready: isReady,
  waiting: isWaiting,
  earlier: isEarlier,
}

export interface ClassSurvey {
  /** Per lesson: learners done, needing another try, ready to begin, still on an earlier lesson. */
  done: number[]
  retry: number[]
  ready: number[]
  earlier: number[]
  /** Learners who have finished every lesson. */
  finished: number
}

export function surveyClass(learners: HomeLearner[], lessonCount: number): ClassSurvey {
  const row = () => new Array<number>(lessonCount).fill(0)
  const survey: ClassSurvey = { done: row(), retry: row(), ready: row(), earlier: row(), finished: 0 }
  const bucket: Record<string, number[]> = {
    d: survey.done,
    r: survey.retry,
    o: survey.ready,
    l: survey.earlier,
  }
  for (const learner of learners) {
    if (lessonCount > 0 && learner.next < 0) survey.finished++
    for (let i = 0; i < lessonCount; i++) bucket[learner.states[i]][i]++
  }
  return survey
}

const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

/** The register: by name, as a school register is. */
export function sortByName(learners: HomeLearner[]): HomeLearner[] {
  return [...learners].sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1))
}

const count = (states: string, letter: LessonState) => {
  let n = 0
  for (const s of states) if (s === letter) n++
  return n
}

/**
 * The class shape: furthest on at the top, so the ends of the strokes make one
 * edge. Learners at the same place are grouped by what they need, then by name.
 */
export function sortByProgress(learners: HomeLearner[]): HomeLearner[] {
  const reach = (l: HomeLearner) => (l.next < 0 ? Number.MAX_SAFE_INTEGER : l.next)
  return learners
    .map((learner) => ({ learner, reach: reach(learner), done: count(learner.states, 'd') }))
    .sort(
      (a, b) =>
        b.reach - a.reach ||
        b.done - a.done ||
        Number(isRetry(b.learner, b.reach)) - Number(isRetry(a.learner, a.reach)) ||
        byName.compare(a.learner.name, b.learner.name)
    )
    .map((row) => row.learner)
}

/** The learner's next step in words. */
export function nextStep(learner: HomeLearner): string {
  if (learner.next < 0) return 'Course complete'
  const number = learner.next + 1
  if (isRetry(learner, learner.next)) return `Retry quiz ${number}`
  return learner.quizOnly ? `Quiz ${number}` : `Lesson ${number}`
}

export const STATE_WORDS: Record<LessonState, string> = {
  d: 'completed',
  r: 'needs another try at the quiz',
  o: 'ready to begin',
  l: 'not open yet',
}

/**
 * Groups of lesson columns for the register. A course that fits is one group.
 * A longer one is cut where its modules end, joining short modules together and
 * splitting a module only when it is wider than the page by itself.
 */
export function lessonWindows(modules: (string | null)[], max: number): { from: number; to: number }[] {
  const total = modules.length
  if (total <= max) return total ? [{ from: 0, to: total }] : []

  const windows: { from: number; to: number }[] = []
  let from = 0
  while (from < total) {
    let to = from
    while (to < total) {
      let end = to + 1
      while (end < total && modules[end] === modules[to]) end++
      if (end - from > max) break
      to = end
    }
    if (to === from) to = Math.min(from + max, total)
    windows.push({ from, to })
    from = to
  }
  return windows
}
