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
/** One-by-one lookups given up on after this many fail in a row: the database is down, not one row. */
const GIVE_UP_AFTER = 5
const RETRY_PAUSE_MS = 500

type PeopleLookup = (ids: string[]) => PromiseLike<{ data: Person[] | null; error: unknown }>

/**
 * The people behind a chunk of streaks. One request for the chunk; if that
 * fails, once more; if it fails again, one request per person, so one bad
 * answer does not cost two hundred people their reminder. If several single
 * requests fail in a row, the rest are asked for once more together after a
 * short wait. Returns who was found and how many could not be looked up.
 */
async function lookUp(
  people: PeopleLookup,
  ids: string[],
  pause: (ms: number) => Promise<void>
): Promise<{ found: Map<string, Person>; failures: number }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await people(ids)
    if (!error && data) return { found: new Map(data.map((person) => [person.id, person])), failures: 0 }
    console.error('nudges: failed to load a page of users:', error)
  }
  const found = new Map<string, Person>()
  let failures = 0
  let inARow = 0
  for (let i = 0; i < ids.length; i++) {
    if (inARow >= GIVE_UP_AFTER) {
      // Several in a row have failed: this looks like the database, not one row. Wait a moment and
      // ask for everyone who is left in one request. If it is back, nobody else is lost.
      const rest = ids.slice(i)
      await pause(RETRY_PAUSE_MS)
      const { data, error } = await people(rest)
      if (!error && data) for (const person of data) found.set(person.id, person)
      else failures += rest.length
      break
    }
    const { data, error } = await people([ids[i]])
    if (error || !data) {
      failures++
      inARow++
      continue
    }
    inARow = 0
    for (const person of data) found.set(person.id, person)
  }
  return { found, failures }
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
      const { found, failures } = await lookUp(deps.people, chunk.map((row) => row.user_id), pause)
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
