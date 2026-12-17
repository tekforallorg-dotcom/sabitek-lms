/**
 * The signed-in person's organisation membership, asked for once.
 *
 * Every organisation page needs it, and so does the guard in front of them.
 * Each used to ask on its own, one after the other, so a page waited for the
 * same answer twice before it fetched anything else. Here the question is
 * shared: whoever asks while a lookup is in flight, or just after its answer
 * arrived, gets that answer.
 *
 * The answer is kept only for a moment (the hand-over from the guard to the
 * page it lets through). After that the next caller asks the server again, so
 * a page opened later never shows an old organisation name or role. A "no"
 * or a failure is never kept. Answers are kept per access token, so one
 * person's membership is never handed to the next person on the same tab.
 */

/** The parts of a fetch Response the pages use. */
export interface MembershipAnswer {
  ok: boolean
  status: number
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same shape as Response.json()
  json: () => Promise<any>
}

/** How long an answer may be handed on after it arrived. */
export const MEMBERSHIP_HANDOVER_MS = 5_000

interface Entry {
  token: string
  /** When the answer arrived; null while the lookup is still in flight. */
  arrivedAt: number | null
  answer: Promise<MembershipAnswer>
}

let entry: Entry | null = null

export function fetchMyMembership(accessToken: string): Promise<MembershipAnswer> {
  const current = entry
  if (
    current &&
    current.token === accessToken &&
    (current.arrivedAt === null || Date.now() - current.arrivedAt < MEMBERSHIP_HANDOVER_MS)
  ) {
    return current.answer
  }

  const mine: Entry = { token: accessToken, arrivedAt: null, answer: ask(accessToken) }
  entry = mine
  mine.answer.then(
    (answer) => {
      if (entry !== mine) return
      if (answer.ok) mine.arrivedAt = Date.now()
      else entry = null
    },
    () => {
      if (entry === mine) entry = null
    }
  )
  return mine.answer
}

/** Drop the kept answer, for example after the organisation was edited. */
export function forgetMyMembership(): void {
  entry = null
}

async function ask(accessToken: string): Promise<MembershipAnswer> {
  const res = await fetch('/api/institutions/my-membership', {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  // Read the body once here: a Response can only be read once, and several
  // callers share this answer. Each caller gets its own copy, so one page
  // changing what it was given never changes what the next one receives.
  const text = await res.text().catch(() => '')
  return {
    ok: res.ok,
    status: res.status,
    json: async () => JSON.parse(text),
  }
}
