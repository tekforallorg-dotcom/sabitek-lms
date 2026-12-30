import type { Inbox, InboxQuestion } from './types'

/**
 * What the Questions page holds, and the only two ways it changes. Both start
 * from what is held at that moment, never from what was drawn when a request
 * was sent, so answers and pages can arrive in any order:
 *
 *  - a page that was read before an answer was sent does not undo the answer;
 *  - an answer that arrives after a page neither drops it nor moves the place
 *    from which the next one is read.
 */

export interface HeldQuestion extends InboxQuestion {
  /** Answered on this page: by this person just now, or found answered already. */
  outcome?: 'sent' | 'too-late'
}

export interface HeldInbox extends Omit<Inbox, 'questions'> {
  questions: HeldQuestion[]
}

export function addPage(held: HeldInbox | null, page: Inbox): HeldInbox {
  if (!held) return page
  const have = new Set(held.questions.map((question) => question.id))
  return {
    questions: [...held.questions, ...page.questions.filter((question) => !have.has(question.id))],
    // The page's counts may be from before an answer that is already here.
    waiting: held.waiting,
    answered: held.answered,
    after: page.after,
  }
}

export function addAnswer(
  held: HeldInbox | null,
  id: string,
  answer: { text: string; at: string | null; outcome: 'sent' | 'too-late' }
): HeldInbox | null {
  // Not there, or answered already: nothing to change, and nothing to count twice.
  if (!held?.questions.some((question) => question.id === id && question.answer === null)) return held
  return {
    ...held,
    waiting: Math.max(0, held.waiting - 1),
    answered: held.answered + 1,
    questions: held.questions.map((question) =>
      question.id === id
        ? { ...question, answer: answer.text, answeredAt: answer.at, outcome: answer.outcome }
        : question
    ),
  }
}
