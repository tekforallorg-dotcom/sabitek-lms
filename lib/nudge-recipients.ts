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
type PeopleLookup = (ids: string[]) => PromiseLike<{ data: Person[] | null; error: unknown }>

/**
 * The people behind some streaks. One request for all of them. If that fails,
 * each person is looked up on their own, which is what this job did for
 * everyone before it read them in groups: a failure then costs one person, not
 * the group. `nobody` is true when the group request and every single look-up
 * failed: the database is not answering at all.
 */
async function lookUp(
  people: PeopleLookup,
  ids: string[]
): Promise<{ found: Map<string, Person>; failures: number; nobody: boolean }> {
  const found = new Map<string, Person>()
  const group = await people(ids)
  if (!group.error && group.data) {
    for (const person of group.data) found.set(person.id, person)
    return { found, failures: 0, nobody: false }
  }
  console.error('nudges: failed to load a page of users, looking them up one by one:', group.error)
  let failures = 0
  for (const id of ids) {
    const { data, error } = await people([id])
    if (error || !data) failures++
    else for (const person of data) found.set(person.id, person)
  }
  return { found, failures, nobody: failures === ids.length }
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
}): Promise<{ recipients: StreakRecipient[]; seen: number; lookupFailures: number; error: unknown }> {
  const pageSize = deps.pageSize ?? STREAK_PAGE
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
      const { found, failures, nobody } = await lookUp(deps.people, chunk.map((row) => row.user_id))
      lookupFailures += failures
      // Not one person could be looked up, together or singly: the database is down. Stop here
      // with whoever was found before, instead of asking for a thousand more people one by one.
      if (nobody) return { recipients, seen, lookupFailures, error: null }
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
