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
 * Newer counts from the server are taken in as they come (see `withCounts`).
 */

export interface HeldQuestion extends InboxQuestion {
  /** Answered on this page: by this person just now, or found answered already. */
  outcome?: 'sent' | 'too-late'
}

export interface HeldInbox extends Omit<Inbox, 'questions'> {
  questions: HeldQuestion[]
}

/**
 * The server's counts, put together with what has happened here since they were
 * read. An answer moves a question from one count to the other, so their sum
 * holds whichever side of it they were read on, and "answered" only grows. The
 * page never says fewer are waiting than it shows waiting.
 */
export function withCounts(held: HeldInbox, counts: Pick<Inbox, 'waiting' | 'answered'>): HeldInbox {
  const answered = Math.max(held.answered, counts.answered)
  const shown = held.questions.filter((question) => question.answer === null).length
  return { ...held, answered, waiting: Math.max(counts.waiting + counts.answered - answered, shown) }
}

/** Written text is let go once there is an answer. Signed out or refused, it is kept for its writer. */
export const draftIsSpent = (outcome: 'sent' | 'too-late' | 'refused' | 'failed') =>
  outcome === 'sent' || outcome === 'too-late'

export function addPage(held: HeldInbox | null, page: Inbox): HeldInbox {
  if (!held) return page
  const have = new Set(held.questions.map((question) => question.id))
  const questions = [...held.questions, ...page.questions.filter((question) => !have.has(question.id))]
  return withCounts({ ...held, questions, after: page.after }, page)
}

export function addAnswer(
  held: HeldInbox | null,
  id: string,
  answer: { text: string; at: string | null; outcome: 'sent' | 'too-late' }
): HeldInbox | null {
  // Not there, or answered already: nothing to change, and nothing to count twice.
  if (!held?.questions.some((question) => question.id === id && question.answer === null)) return held
  // Somebody else's answer may be in the counts already: those are asked for again.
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
