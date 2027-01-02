import { onDate } from './dates'
import type { CourseResults, QuestionResult, QuizResult, ResultsLearner } from './types'

/**
 * What the course results page says about its figures. Each chart says its
 * finding in a sentence, and nothing about why: nobody "dropped out", they have
 * not finished a lesson yet.
 *
 * With fewer than five people a sentence about "most" or "the hardest" is about
 * somebody in particular. Then the counts are given, and nothing is concluded.
 */
export const ENOUGH = 5
const DAY = 86_400_000

type Words = CourseResults['words']
const count = (n: number, { one, many }: Words) => `${n} ${n === 1 ? one : many}`
const have = (n: number) => (n === 1 ? 'has' : 'have')

/** How many have finished each lesson, in order. */
export const finishers = (lessons: number, learners: ResultsLearner[]): number[] =>
  Array.from({ length: lessons }, (_, i) => learners.filter((learner) => learner.states[i] === 'd').length)

/** The lesson that fewest went on to finish, after the one before it (or after joining); the earliest on a tie. */
export function steepest(finished: number[], learners: number): { lesson: number; fewer: number } | null {
  let most: { lesson: number; fewer: number } | null = null
  finished.forEach((n, lesson) => {
    const fewer = (lesson === 0 ? learners : finished[lesson - 1]) - n
    if (fewer > (most?.fewer ?? 0)) most = { lesson, fewer }
  })
  return most
}

export interface Finding {
  says: string
  /** The lesson it is about, or null when nothing is concluded. */
  lesson: number | null
}

export function lessonFinding({ lessons, learners, words }: Pick<CourseResults, 'lessons' | 'learners' | 'words'>): Finding {
  const finished = finishers(lessons.length, learners)
  const all = learners.length
  const none: Finding = { says: 'No lessons finished yet.', lesson: null }
  if (all === 0) return { says: `No ${words.many} have joined yet.`, lesson: null }
  if (finished.every((n) => n === 0)) return none
  const through = learners.filter((learner) => learner.next < 0).length
  const plainly = {
    says: through === 0 ? 'Nobody has finished every lesson yet.' : `${through} of ${count(all, words)} ${have(through)} finished every lesson.`,
    lesson: null,
  }
  if (all < ENOUGH) return plainly
  if (through === all) return { says: `All ${count(all, words)} have finished every lesson.`, lesson: null }
  const most = steepest(finished, all)
  if (!most) return plainly
  return {
    says:
      most.lesson === 0
        ? `${most.fewer} of ${count(all, words)} ${have(most.fewer)} not finished lesson 1 yet.`
        : `${most.fewer} fewer ${most.fewer === 1 ? words.one : words.many} finished lesson ${most.lesson + 1} than lesson ${most.lesson}.`,
    lesson: most.lesson,
  }
}

/** Under the title: how many there are, how many are through, and who has been about. */
export function standing({ lessons, learners, words }: Pick<CourseResults, 'lessons' | 'learners' | 'words'>, now = Date.now()): string[] {
  const all = learners.length
  if (all === 0) return [`No ${words.many} have joined yet.`]
  const ago = (at: string | null) => (at ? (now - Date.parse(at)) / DAY : Infinity)
  const through = lessons.length > 0 ? learners.filter((learner) => learner.next < 0).length : 0
  const lately = learners.filter((learner) => ago(learner.lastFinished) < 7).length
  const quiet = learners.filter(
    (learner) => learner.next >= 0 && learner.joinedAt && ago(learner.joinedAt) >= 14 && ago(learner.lastFinished) >= 14
  ).length
  return [
    `${count(all, words)} ${have(all)} joined. ${through === 0 ? 'Nobody has finished the course yet.' : `${through} ${have(through)} finished the course.`}`,
    `${lately === 0 ? 'Nobody' : lately} finished a lesson in the last seven days.${
      quiet > 0 ? ` ${quiet} ${have(quiet)} not finished one for two weeks or more.` : ''
    }`,
  ]
}

/** Did another try help? */
export function chancesFinding({ tried, passedFirst, passed }: QuizResult, words: Words): { says: string; support: string } {
  const left = tried - passed
  const support = `${count(tried, words)} ${have(tried)} tried this quiz. ${left === 0 ? 'All of them have passed.' : `${left} ${have(left)} not passed yet.`}`
  const later = passed - passedFirst
  if (tried === 0) return { says: 'Nobody has tried this quiz yet.', support: '' }
  if (later > 0) return { says: `${later} more ${later === 1 ? words.one : words.many} passed after trying again.`, support }
  return { says: left === 0 ? 'Everybody passed the first time.' : 'Nobody has passed by trying again yet.', support }
}

/** The questions most often missed first; the order of the quiz on a tie. */
export const mostMissed = (questions: QuestionResult[]): QuestionResult[] =>
  questions.filter((one) => one.missed.length > 0).sort((a, b) => b.missed.length - a.missed.length || a.number - b.number)

/** What should be taught again? `rows` is empty when there is nothing to draw. */
export function questionFinding(
  { usable, before, questions, changedAt }: QuizResult,
  words: Words
): { says: string; support: string; rows: QuestionResult[] } {
  const since = before > 0 && changedAt ? onDate(changedAt) : null
  // Nothing is said about any question, "nobody missed one" least of all, until each has enough answers that can be read.
  if (usable < ENOUGH) {
    return {
      says: 'Not enough answers yet.',
      support: since
        ? `This quiz was last changed ${since}, and the answers from before may be to other questions. It needs ${ENOUGH} ${words.many} who have tried it for the first time since then, and has ${usable}.`
        : `It needs first tries from ${ENOUGH} ${words.many} that we can read, and has ${usable}.`,
      rows: [],
    }
  }
  const rows = mostMissed(questions)
  const support = since ? `Counted from first tries made since the quiz was last changed, ${since}.` : 'Counted from each first try.'
  if (rows.length === 0) return { says: 'Nobody missed a question on their first try.', support, rows }
  const [{ missed, answered, number }] = rows
  return { says: `${missed.length} of ${count(answered, words)} missed question ${number}.`, support, rows }
}

export const WEEKS = 12

/**
 * How many joined in each of the last twelve weeks, the week that ends today
 * last. Null for fewer than five people, or when somebody's date is not known.
 */
export function joining(
  { learners, words }: Pick<CourseResults, 'learners' | 'words'>,
  now = Date.now()
): { says: string; weeks: { from: string; n: number }[] } | null {
  if (learners.length < ENOUGH || learners.some((learner) => !learner.joinedAt)) return null
  const weeks = Array.from({ length: WEEKS }, (_, i) => ({ from: new Date(now - ((WEEKS - i) * 7 - 1) * DAY).toISOString(), n: 0 }))
  for (const { joinedAt } of learners) {
    const ago = Math.floor((now - Date.parse(joinedAt!)) / (7 * DAY))
    if (ago < WEEKS) weeks[WEEKS - 1 - Math.max(0, ago)].n++
  }
  const sum = (from: number, to: number) => weeks.slice(from, to).reduce((all, { n }) => all + n, 0)
  const [lately, earlier] = [sum(WEEKS - 4, WEEKS), sum(WEEKS - 8, WEEKS - 4)]
  return {
    says: `${lately === 0 ? `No ${words.many}` : count(lately, words)} joined in the last four weeks, and ${earlier === 0 ? 'none' : earlier} in the four weeks before.`,
    weeks,
  }
}

/** The quiz to open on: where most have tried and not passed, then where most have tried. */
export function quizToOpen(quizzes: QuizResult[]): QuizResult | null {
  const left = (quiz: QuizResult) => quiz.tried - quiz.passed
  return quizzes.reduce<QuizResult | null>(
    (best, quiz) => (!best || left(quiz) > left(best) || (left(quiz) === left(best) && quiz.tried > best.tried) ? quiz : best),
    null
  )
}
