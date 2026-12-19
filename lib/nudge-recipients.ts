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
export const STREAK_PAGE = 1000
const PEOPLE_AT_ONCE = 200
/** Failed requests one run will make while narrowing look-ups down. Past this, the database is down, not a few rows. */
const FAILED_REQUESTS_PER_RUN = 120
const RETRY_PAUSE_MS = 500

type PeopleLookup = (ids: string[]) => PromiseLike<{ data: Person[] | null; error: unknown }>

/**
 * The people behind some streaks. One request for all of them; if that fails,
 * the group is halved and each half asked for again, down to single people. A
 * few rows that cannot be read cost only themselves, not the two hundred
 * people asked for with them, and a short hiccup costs nobody (the halves are
 * asked for after it has passed). `budget` is how many more failed requests
 * the run will make: when the database is down altogether it gives up instead
 * of asking for everyone one by one.
 */
async function lookUp(
  people: PeopleLookup,
  ids: string[],
  budget: { failedRequests: number },
  found: Map<string, Person> = new Map()
): Promise<{ found: Map<string, Person>; failures: number }> {
  if (ids.length === 0) return { found, failures: 0 }
  if (budget.failedRequests <= 0) return { found, failures: ids.length }
  const { data, error } = await people(ids)
  if (!error && data) {
    for (const person of data) found.set(person.id, person)
    return { found, failures: 0 }
  }
  budget.failedRequests--
  if (ids.length === 1) return { found, failures: 1 }
  const half = Math.ceil(ids.length / 2)
  const left = await lookUp(people, ids.slice(0, half), budget, found)
  const right = await lookUp(people, ids.slice(half), budget, found)
  return { found, failures: left.failures + right.failures }
}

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
 * Pages are read "after the last person seen", not "rows 1000 to 1999": people
 * stop matching while the pages are being read (they study today), and counting
 * rows would then step over whoever moved up.
 *
 * `error` is set only when the very first page could not be read. A later page
 * that fails ends the run with the people already found.
 */
export async function collectStreakRecipients(deps: {
  /** Up to `limit` eligible streaks in order of `user_id`, after `afterUserId` (from the start when null). */
  streakPage: (afterUserId: string | null, limit: number) => PromiseLike<{ data: StreakRow[] | null; error: unknown }>
  people: PeopleLookup
  max: number
  pageSize?: number
  /** Waits before a last retry. Replaced in tests. */
  pause?: (ms: number) => Promise<void>
}): Promise<{ recipients: StreakRecipient[]; seen: number; lookupFailures: number; error: unknown }> {
  const pageSize = deps.pageSize ?? STREAK_PAGE
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const budget = { failedRequests: FAILED_REQUESTS_PER_RUN }
  const recipients: StreakRecipient[] = []
  let seen = 0
  let lookupFailures = 0
  let after: string | null = null

  while (recipients.length < deps.max) {
    const { data: rows, error } = await deps.streakPage(after, pageSize)
    if (error || !rows) {
      if (after === null) return { recipients, seen, lookupFailures, error: error ?? new Error('no rows') }
      console.error('nudges: failed to load a further page of streaks:', error)
      break
    }
    if (rows.length === 0) break
    seen += rows.length
    after = rows[rows.length - 1].user_id

    for (let i = 0; i < rows.length && recipients.length < deps.max; i += PEOPLE_AT_ONCE) {
      const chunk = rows.slice(i, i + PEOPLE_AT_ONCE)
      const ids = chunk.map((row) => row.user_id)
      let { found, failures } = await lookUp(deps.people, ids, budget)
      if (failures === ids.length && ids.length > 1) {
        // Nobody at all could be looked up. Wait a moment and try the chunk once more before giving up on it.
        await pause(RETRY_PAUSE_MS)
        ;({ found, failures } = await lookUp(deps.people, ids, budget))
      }
      lookupFailures += failures
      for (const row of chunk) {
        if (recipients.length >= deps.max) break
        const person = found.get(row.user_id)
        const email = person?.email?.trim()
        // Not found, no address on file, or a school sign-in name: nothing to send.
        if (!email || isClassEmail(email)) continue
        recipients.push({ userId: row.user_id, email, fullName: person?.full_name ?? null, streakDays: row.current_streak ?? 0 })
      }
    }

    if (rows.length < pageSize) break
  }

  return { recipients, seen, lookupFailures, error: null }
}
