import { isClassEmail } from '@/lib/class-accounts'

export interface StreakRow {
  user_id: string
  current_streak: number | null
}
export interface Person {
  id: string
  email: string | null
  full_name: string | null
}
export interface StreakRecipient {
  userId: string
  email: string
  fullName: string | null
  streakDays: number
}

/** The data API returns at most this many rows per request. */
const PAGE = 1000
const PEOPLE_AT_ONCE = 200

/**
 * Who gets a streak reminder in this run: the first `max` people, in a steady
 * order, who have a mailbox.
 *
 * A pupil with a school sign-in name has no mailbox. They are left out BEFORE
 * the run's allowance is counted, and the streaks are read a page at a time
 * until the allowance is full or there are no more: a school of a thousand
 * pupils with streaks must not fill the first page, or the allowance, and
 * leave nobody else reminded.
 *
 * `error` is set only when the very first page could not be read. A later page
 * that fails ends the run with the people already found.
 */
export async function collectStreakRecipients(deps: {
  /** One page of eligible streaks, rows `from`..`to`, always in the same order. */
  streakPage: (from: number, to: number) => PromiseLike<{ data: StreakRow[] | null; error: unknown }>
  people: (ids: string[]) => PromiseLike<{ data: Person[] | null; error: unknown }>
  max: number
  pageSize?: number
}): Promise<{ recipients: StreakRecipient[]; seen: number; lookupFailures: number; error: unknown }> {
  const pageSize = deps.pageSize ?? PAGE
  const recipients: StreakRecipient[] = []
  let seen = 0
  let lookupFailures = 0

  for (let from = 0; recipients.length < deps.max; from += pageSize) {
    const { data: rows, error } = await deps.streakPage(from, from + pageSize - 1)
    if (error || !rows) {
      if (from === 0) return { recipients, seen, lookupFailures, error: error ?? new Error('no rows') }
      console.error('nudges: failed to load a further page of streaks:', error)
      break
    }
    seen += rows.length

    for (let i = 0; i < rows.length && recipients.length < deps.max; i += PEOPLE_AT_ONCE) {
      const chunk = rows.slice(i, i + PEOPLE_AT_ONCE)
      const { data: found, error: peopleError } = await deps.people(chunk.map((row) => row.user_id))
      if (peopleError || !found) {
        console.error('nudges: failed to load a page of users:', peopleError)
        lookupFailures += chunk.length
        continue
      }
      const byId = new Map(found.map((person) => [person.id, person]))
      for (const row of chunk) {
        if (recipients.length >= deps.max) break
        const person = byId.get(row.user_id)
        const email = person?.email?.trim()
        // No address on file, or a school sign-in name: nothing to send, and not a failure.
        if (!email || isClassEmail(email)) continue
        recipients.push({ userId: row.user_id, email, fullName: person?.full_name ?? null, streakDays: row.current_streak ?? 0 })
      }
    }

    if (rows.length < pageSize) break
  }

  return { recipients, seen, lookupFailures, error: null }
}
