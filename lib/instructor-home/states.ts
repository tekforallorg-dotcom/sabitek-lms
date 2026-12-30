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
/** This lesson is the learner's place. */
export const isWaiting = (learner: HomeLearner, lesson: number) => learner.next === lesson
export const isRetry = (learner: HomeLearner, lesson: number) => isWaiting(learner, lesson) && isRetrying(learner)
export const isNext = (learner: HomeLearner, lesson: number) => isWaiting(learner, lesson) && !isRetrying(learner)
export const isEarlier = (learner: HomeLearner, lesson: number) => place(learner) < lesson

export type RegisterFilter = 'all' | 'past' | 'retry' | 'next' | 'waiting' | 'earlier'

/** The filters over the register. Every learner is in exactly one of past, retry, next, earlier. */
export const FILTERS: Record<RegisterFilter, (learner: HomeLearner, lesson: number) => boolean> = {
  all: () => true,
  past: isPast,
  retry: isRetry,
  next: isNext,
  waiting: isWaiting,
  earlier: isEarlier,
}

/** What a group is called over the register and in a lesson's results. Shorter on a phone. */
export function groupName(group: Exclude<RegisterFilter, 'waiting'>, lesson: number, short = false): string {
  switch (group) {
    case 'all':
      return 'All'
    case 'past':
      // Not "Completed": this is where people are. Marks say what is completed.
      return short ? `Past ${lesson + 1}` : `Past lesson ${lesson + 1}`
    case 'retry':
      return 'Try again'
    case 'next':
      return 'Next'
    case 'earlier':
      return short ? 'Earlier' : 'Earlier lessons'
  }
}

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
 * The shape of the class: furthest on at the top, so the ends of the strokes make one
 * edge. Learners at the same place are grouped by what they need, then by name.
 */
export function sortByProgress(learners: HomeLearner[]): HomeLearner[] {
  return learners
    .map((learner) => ({ learner, place: place(learner), done: count(learner.states, 'd') }))
    .sort(
      (a, b) =>
        b.place - a.place ||
        Number(isRetrying(b.learner)) - Number(isRetrying(a.learner)) ||
        b.done - a.done ||
        byName.compare(a.learner.name, b.learner.name)
    )
    .map((row) => row.learner)
}

/** The learner's next step in words. */
export function nextStep(learner: HomeLearner): string {
  if (learner.next < 0) return 'Course complete'
  const number = learner.next + 1
  if (isRetrying(learner)) return `Retry quiz ${number}`
  return learner.quizOnly ? `Quiz ${number}` : `Lesson ${number}`
}

const STATE_WORDS: Record<LessonState, string> = {
  d: 'Completed',
  r: 'Needs another try at the quiz',
  o: 'Next lesson, not completed yet',
  l: 'Not open yet',
}

/** One learner's mark at one lesson, in words. */
export function stateInWords(learner: HomeLearner, lesson: number): string {
  const state = learner.states[lesson] as LessonState
  // An open lesson that is not simply next has been completed already: its
  // quiz came later and has not been tried.
  const quizLeft = state === 'o' && (lesson !== learner.next || learner.quizOnly)
  return quizLeft ? 'Lesson completed, quiz still to do' : STATE_WORDS[state]
}

/**
 * Groups of lesson columns for the register. A course that fits is one group.
 * A longer one is cut where its modules end, joining short modules together and
 * splitting a module only when it is wider than the page by itself.
 */
export function lessonWindows(modules: (string | null)[], most: number): { from: number; to: number }[] {
  // Before the page has a width there is room for none: still move forward.
  const max = Math.max(1, most)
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
