import type { Inbox, InboxQuestion } from './types'

/**
 * What the Questions page holds, and the only two ways it changes. Both start
 * from what is held at that moment, never from what was drawn when a request
 * was sent, so answers and pages can arrive in any order:
 *
 *  - a page that was read before an answer was sent does not undo the answer;
 *  - an answer that arrives after a page neither drops it nor moves the place
 *    from which the next one is read.
 *
 * The counts are the server's, with one exception: figures read while an answer
 * was being sent may or may not include it, and nobody can tell which. Those are
 * not used (see `answersOnTheWay`); the page asks again once the answer is in.
 */

export interface HeldQuestion extends InboxQuestion {
  /** Answered on this page: by this person just now, or found answered already. */
  outcome?: 'sent' | 'too-late'
  /** Answered or removed elsewhere, and still here because something is being written to it. */
  gone?: boolean
}

export interface HeldInbox extends Omit<Inbox, 'questions'> {
  questions: HeldQuestion[]
}

/** Says of each request whether an answer was on its way at any time while it was out. */
export function answersOnTheWay() {
  let sending = 0
  let moves = 0
  return {
    sending: () => void (sending++, moves++),
    settled: () => void (sending--, moves++),
    /** Call as a request goes out, and what it returns when the answer is here: may its counts be used? */
    mark() {
      const before = moves
      const quiet = sending === 0
      return () => quiet && moves === before
    },
  }
}

/** The server's counts. The page never says fewer are waiting than it shows waiting. */
function withCounts(held: HeldInbox, { waiting, answered }: Pick<Inbox, 'waiting' | 'answered'>): HeldInbox {
  const shown = held.questions.filter((question) => question.answer === null && !question.gone).length
  return { ...held, answered, waiting: Math.max(waiting, shown) }
}

/** Written text is let go only once it is saved, or by its writer. After somebody else's answer it is theirs to copy. */
export const draftIsSpent = (outcome: 'sent' | 'too-late' | 'refused' | 'failed') => outcome === 'sent'

/**
 * Reads the inbox again from the start, as far as it is held: a question on the
 * third page can have been answered elsewhere as well as one on the first.
 */
export async function readAgain(held: HeldInbox, read: (after: string | null) => Promise<Inbox>): Promise<Inbox> {
  const open = held.questions.filter((question) => question.answer === null && !question.gone)
  const furthest = open[open.length - 1]
  let all = await read(null)
  while (furthest && all.after && !before(furthest, all.questions[all.questions.length - 1])) {
    const next = await read(all.after)
    all = { ...next, questions: [...all.questions, ...next.questions] }
  }
  return all
}

/** The next page. `counts`: whether the figures that came with it may be used. */
export function addPage(held: HeldInbox | null, page: Inbox, counts = true): HeldInbox {
  if (!held) return page
  const have = new Set(held.questions.map((question) => question.id))
  const questions = [...held.questions, ...page.questions.filter((question) => !have.has(question.id))]
  return withCounts({ ...held, questions, after: page.after }, counts ? page : held)
}

/** Unanswered questions stand in this order: first asked first. */
const before = (a: InboxQuestion, b: InboxQuestion) =>
  a.askedAt < b.askedAt || (a.askedAt === b.askedAt && a.id <= b.id)

/**
 * The inbox read again. A question that was held when it was asked for,
 * stands inside what the page covers and is not on it, has been answered or
 * removed somewhere else: it goes, unless `writing` says something is being
 * written to it.
 */
function withoutAnswered(held: HeldInbox, page: Inbox, asOf: Set<string>, writing: (id: string) => boolean): HeldInbox {
  const on = new Set(page.questions.map((question) => question.id))
  const last = page.questions[page.questions.length - 1]
  const missing = (question: HeldQuestion) =>
    question.answer === null &&
    asOf.has(question.id) &&
    !on.has(question.id) &&
    (page.after === null || (last !== undefined && before(question, last)))
  return {
    ...held,
    questions: held.questions
      .filter((question) => !missing(question) || writing(question.id))
      .map((question) => (missing(question) ? { ...question, gone: true } : question)),
  }
}

/**
 * The inbox read again, for its counts and for what has been answered
 * elsewhere (`asOf`: what was held when it was asked for). When everything had been shown and
 * more are waiting now, those were asked since: they are added, or the way to
 * them is, so no question is counted that cannot be reached.
 */
export function recounted(
  held: HeldInbox | null,
  page: Inbox,
  asOf: Set<string> = new Set(),
  writing: (id: string) => boolean = () => false
): HeldInbox | null {
  if (!held) return held
  const next = withCounts(withoutAnswered(held, page, asOf, writing), page)
  const shown = next.questions.filter((question) => question.answer === null && !question.gone).length
  return next.after === null && next.waiting > shown ? addPage(next, page) : next
}

export function addAnswer(
  held: HeldInbox | null,
  id: string,
  answer: { text: string; at: string | null; outcome: 'sent' | 'too-late' }
): HeldInbox | null {
  // Not there, or answered already: nothing to change, and nothing to count twice.
  if (!held?.questions.some((question) => question.id === id && question.answer === null)) return held
  // Somebody else's answer may be in the counts already.
  const counted = answer.outcome === 'sent' ? 1 : 0
  return {
    ...held,
    waiting: Math.max(0, held.waiting - counted),
    answered: held.answered + counted,
    questions: held.questions.map((question) =>
      question.id === id
        ? { ...question, answer: answer.text, answeredAt: answer.at, outcome: answer.outcome }
        : question
    ),
  }
}
