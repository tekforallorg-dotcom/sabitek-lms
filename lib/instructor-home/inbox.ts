import type { Inbox, InboxQuestion } from './types'

/**
 * What the Questions page holds, kept outside React so that no order of
 * requests, answers and clicks can leave it wrong. Three rules do that:
 *
 *  1. One reading at a time, always from the start and always of everything
 *     that is shown. Each one replaces the last. Whatever happens meanwhile
 *     (an answer, "Show more", "Try again") asks for one more after it.
 *  2. What has been answered here is written down once (`createAnswers`), for
 *     every list on the page. No reading can make it wait again.
 *  3. Figures from a reading that an answer overlapped are not used: they may or
 *     may not have it. The reading after it says.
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

export const INBOX_PAGE = 20

type Standing = Required<Pick<HeldQuestion, 'outcome'>> & { text: string; at: string | null }
export type Sent = { kind: 'sent' | 'too-late' | 'refused' | 'failed'; answer?: string; at?: string | null; reason?: string }

/** Written text is let go only once it is saved, or by its writer. After somebody else's answer it is theirs to copy. */
export const draftIsSpent = (kind: Sent['kind']) => kind === 'sent'

/**
 * The answers one person has sent since they signed in, whichever list or page
 * they were sent from. One at a time for each question.
 */
export function createAnswers() {
  const standing = new Map<string, Standing>()
  const problems = new Map<string, string>()
  const onTheWay = new Set<string>()
  const listeners = new Set<(id: string) => void>()
  let moves = 0
  return {
    standing: (id: string) => standing.get(id),
    isOnTheWay: (id: string) => onTheWay.has(id),
    /** Why the last try did not get through, until the next one. */
    problem: (id: string) => problems.get(id) ?? null,
    /** Call before reading, and what it returns after: did no answer overlap it? */
    mark() {
      const before = moves
      const quiet = onTheWay.size === 0
      return () => quiet && moves === before
    },
    quiet: () => onTheWay.size === 0,
    /** Told when an answer goes out, and when word of it is back. */
    subscribe(listener: (id: string) => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** Null when one is on its way for this question already: nothing is sent. */
    async send<T extends Sent>(id: string, text: string, post: () => Promise<T>): Promise<T | null> {
      if (onTheWay.has(id)) return null
      onTheWay.add(id)
      moves++
      problems.delete(id)
      listeners.forEach((listener) => listener(id))
      try {
        const result = await post()
        if (result.kind === 'sent') standing.set(id, { text, at: result.at ?? null, outcome: 'sent' })
        if (result.kind === 'too-late') standing.set(id, { text: result.answer ?? '', at: result.at ?? null, outcome: 'too-late' })
        if (result.kind === 'failed') problems.set(id, result.reason ?? 'It was not sent. Try again.')
        return result
      } finally {
        onTheWay.delete(id)
        moves++
        listeners.forEach((listener) => listener(id))
      }
    },
  }
}
export type Answers = ReturnType<typeof createAnswers>

export interface InboxView {
  inbox: HeldInbox | null
  /** "failed" with an inbox: what is shown may be out of date. */
  state: 'loading' | 'ready' | 'failed'
  /** More has been asked for and is not here yet. */
  more: boolean
}
export const NO_INBOX: InboxView = { inbox: null, state: 'loading', more: false }

const stillWaiting = (questions: HeldQuestion[]) => questions.filter((q) => q.answer === null && !q.gone).length

const inOrder = (a: InboxQuestion, b: InboxQuestion) =>
  a.askedAt < b.askedAt ? -1 : a.askedAt > b.askedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0

export function createInbox({
  read,
  answers,
  answered,
  writing,
}: {
  /** The first `size` questions of this list, and the figures. */
  read: (size: number) => Promise<Inbox>
  answers: Answers
  /** The list of answered questions, instead of the ones that wait. */
  answered: boolean
  /** Is something written to this question and not sent? */
  writing: (id: string) => boolean
}) {
  let view = NO_INBOX
  let size = INBOX_PAGE
  /** How many the reading on screen asked for. */
  let sizeShown = 0
  // Goes up at every opening and closing. A reading from an earlier one is dropped.
  let opening = 0
  let isOpen = false
  let reading = false
  let again = false
  let leave = () => {}
  const listeners = new Set<() => void>()

  const set = (next: Partial<InboxView>) => {
    view = { ...view, ...next }
    listeners.forEach((listener) => listener())
  }

  /** Waiting, and further down than this page goes: older questions have come in before it. */
  const isBeyond = (question: HeldQuestion, page: Inbox) =>
    page.more && question.answer === null && !question.gone && inOrder(question, page.questions[page.questions.length - 1]) > 0

  function merge(page: Inbox, figuresHold: boolean): HeldInbox {
    const held = view.inbox
    if (answered) return figuresHold || !held ? page : { ...page, waiting: held.waiting, answered: held.answered }

    const fresh = page.questions.filter((question) => !answers.standing(question.id))
    const waiting = new Set(fresh.map((question) => question.id))
    // Everything that was shown has been read again. A question that is not
    // there any more was answered here (it stays, with its answer), is being
    // answered, or was answered or removed somewhere else.
    const kept = (held?.questions ?? []).flatMap((question): HeldQuestion[] => {
      if (waiting.has(question.id)) return []
      if (question.answer !== null || answers.isOnTheWay(question.id) || isBeyond(question, page)) return [question]
      return writing(question.id) ? [{ ...question, gone: true }] : []
    })
    // Read before they were answered here, and counted as waiting with the rest.
    const since = page.questions.length - fresh.length
    const figures = figuresHold || !held ? { waiting: page.waiting - since, answered: page.answered + since } : held
    const questions = [...fresh, ...kept].sort(inOrder)
    return {
      questions,
      // Never fewer than are shown waiting.
      waiting: Math.max(figures.waiting, stillWaiting(questions)),
      answered: figures.answered,
      more: page.more,
    }
  }

  async function sync(): Promise<void> {
    if (!isOpen) return
    if (reading) {
      again = true
      return
    }
    reading = true
    const mine = opening
    do {
      again = false
      const wanted = size
      const noAnswerSince = answers.mark()
      let page: Inbox | null = null
      try {
        page = await read(wanted)
      } catch {
        // Told apart below: no page.
      }
      if (mine !== opening) return
      if (page) {
        const figuresHold = noAnswerSince()
        sizeShown = wanted
        // Read far enough to reach what was shown before.
        if (!answered && view.inbox?.questions.some((question) => isBeyond(question, page))) {
          size = Math.max(size, wanted + INBOX_PAGE)
          again = true
        }
        set({ inbox: merge(page, figuresHold), state: 'ready', more: size > wanted })
        // With one still on its way, its arrival asks again (see `moved`).
        if (!figuresHold && answers.quiet()) again = true
      } else if (!again) {
        set({ state: 'failed', more: false })
      }
    } while (again)
    reading = false
  }

  /** An answer has gone out or come back, for a question here or on another list: shown at once, and read again. */
  function moved(id: string) {
    // For who draws this: whether a question is being answered may have changed.
    set({})
    if (answers.isOnTheWay(id)) return
    const known = answers.standing(id)
    const held = view.inbox
    if (held && known && !answered && held.questions.some((question) => question.id === id && question.answer === null)) {
      const questions = held.questions.map((question) =>
        question.id === id
          ? { ...question, answer: known.text, answeredAt: known.at, outcome: known.outcome, gone: false }
          : question
      )
      // Somebody else's answer may be in the figures already; one's own is not.
      const counted = known.outcome === 'sent' ? 1 : 0
      set({
        inbox: { ...held, questions, waiting: Math.max(held.waiting - counted, stillWaiting(questions)), answered: held.answered + counted },
      })
    }
    sync()
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    get: () => view,
    open() {
      opening++
      isOpen = true
      reading = false
      leave = answers.subscribe(moved)
      sync()
      return () => {
        opening++
        isOpen = false
        leave()
      }
    },
    /** Read again. What is shown stays meanwhile. */
    sync,
    retry() {
      set({ state: 'loading', more: view.inbox !== null && size > sizeShown })
      sync()
    },
    showMore() {
      // After one that failed, the same again.
      if (size <= sizeShown) size += INBOX_PAGE
      set({ more: true })
      sync()
    },
    /** The writer has let go of what they wrote to a question that is gone. */
    discard(id: string) {
      if (view.inbox) set({ inbox: { ...view.inbox, questions: view.inbox.questions.filter((q) => q.id !== id || !q.gone) } })
    },
  }
}
