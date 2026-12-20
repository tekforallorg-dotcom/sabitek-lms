/**
 * One person's class-list import into one cohort, held in the browser for as
 * long as the page lives.
 *
 * Starting passwords exist only in the server's answer. They are kept here,
 * outside any component, so they do not disappear because the panel was taken
 * off the screen while accounts were still being made.
 *
 * They belong to the person who made them:
 *
 *  - A session is found by person and cohort (`<user id>:<cohort id>`).
 *  - Every session has a generation. Anything that runs for a while (an
 *    import, a run of password replacements) remembers the generation it
 *    started under and may only write to that one. When a session is dropped
 *    (its owner signed out, someone else signed in, the server refused the
 *    class list), its requests are cancelled and whatever is still on its way
 *    back is thrown away, even if a new session has since been opened under
 *    the same person and cohort.
 *  - Before every request, a running operation checks that its session is
 *    still the live one. It never carries on under a later sign-in.
 *
 * All of this is per browser tab. Two tabs open on two cohorts do not know of
 * each other: a pupil given a new password in both at once ends up with the
 * later one, and the other tab's slip is out of date. Pressing "New password"
 * again puts it right.
 *
 * This module has no React in it, so its behaviour is tested directly
 * (tests/class-list-session.test.ts).
 */
import { authFetch, wasNotSent } from '@/lib/auth-fetch'
import { nameKey } from '@/lib/class-accounts'
import { unguessableUuid } from '@/lib/unguessable-uuid'

/** Pupils per request. Must not be more than the route accepts. */
export const BATCH = 10
/** How many times in a row one batch waits when the server says "slow down". */
const MAX_WAITS = 3

export type RowResult = {
  key: string
  first_name: string
  last_name: string
  /**
   * What became of the pupil. `unanswered` is set here, never by the server:
   * the pupil was sent at least once and no CLEAR answer has come back for them
   * (the connection dropped, the server failed, or it answered `failed`, which
   * does not say whether an account was left behind). The account may or may
   * not exist. Sending the pupil again under the same key finds out, and makes
   * nobody twice. `failed` on this page therefore means only: never sent, or
   * sent once in a request the server refused whole.
   */
  status: 'created' | 'added_existing' | 'already_created' | 'already_in_class' | 'class_full' | 'completed' | 'failed' | 'unanswered'
  /** Set here only, on a pupil who may be sent again: the teacher had said same names are different pupils. */
  allowSameName?: boolean
  /**
   * How many pupils of this name the class has. From the server with "already
   * in class": it is what the teacher is shown, and what is sent back with
   * "they are different pupils". Kept on a pupil who may be sent again.
   */
  same_name_count?: number
  /**
   * The mark of exactly those people. From the server with "already in
   * class"; it is what is sent back with "they are different pupils", so the
   * confirmation covers the people who were shown. Kept on a pupil who may be
   * sent again as she was.
   */
  same_name_mark?: string
  /** Set here only, on a pupil who may be sent again: the account the teacher said is the same pupil's. */
  existingUserId?: string
  /** With `created`: the revision of the starting password. Moved to the slip. */
  revision?: number | null
  /**
   * With "already in class": the pupils of this name who have a class account
   * of the school, each of which the teacher can say is the same pupil.
   */
  matches?: Array<{ user_id: string; sign_in_name: string; in_this_class: boolean }>
  /**
   * With "already in class": the account the teacher had said is the same
   * pupil's is no longer one of this name (the name on it was changed, or it is
   * gone), so nothing was done and the question is asked again as things are.
   */
  stale_match?: boolean
  user_id?: string
  sign_in_name?: string | null
  /** Only in the server's answer. It is moved to a slip and never kept on a result row. */
  password?: string
}

/** A pupil waiting to be sent. `key` stays the same however often the pupil is sent, so no second account is made. */
export interface PendingRow {
  key: string
  firstName: string
  lastName: string
  allowSameName: boolean
  /** With `allowSameName`: how many pupils of this name the teacher was shown when saying so. */
  sameNameSeen?: string
  /** "This is the same pupil": the account they already have, to be put in this class instead of making another. */
  existingUserId?: string
}

/** A sign-in slip: what a pupil needs to get in. Shown once, then printed or downloaded. */
export interface Slip {
  name: string
  signInName: string
  password: string
  /** The pupil's account. A newer password for the same account replaces this slip wherever it is. */
  userId?: string
  /**
   * The revision of this password: the server's count of the account's
   * password changes at which this is the password. The class names, for each
   * pupil, the revision the account is known to have now; a slip is good only
   * while that is this one (see `reconcileSlips`).
   */
  revision?: number
}

export interface Session {
  pending: PendingRow[]
  results: RowResult[]
  slips: Slip[]
  /**
   * Changes every time a slip is added or replaced. The numbers are never
   * reused, in this session or any other, so "the slips I printed" can never be
   * mistaken for a later set that happens to have the same count.
   */
  slipsRevision: number
  /** The revision that was printed or downloaded. Slips are saved when this equals `slipsRevision`. */
  savedRevision: number
  progress: { done: number; total: number; waitSeconds?: number } | null
  /** Why the import stopped with pupils still waiting. */
  stopped: string | null
  /** Pupils (account ids) whose new password is on its way. One at a time per pupil. */
  replacingFor: string[]
  /**
   * Pupils whose new password was asked for and the answer never arrived: the
   * password may or may not have changed. Any slip for them is taken off the
   * page, because it may no longer work, and they stay here until a new
   * password does arrive.
   */
  passwordUnknown: Array<{ userId: string; name: string }>
  /**
   * Slips taken off the page while their pupil's new password is on its way,
   * with whether each had been printed or downloaded. See `holdSlips`.
   */
  onHold: Array<{
    slip: Slip
    saved: boolean
    /**
     * The replacement this slip was set aside for got no clear answer. The slip
     * stays aside until the class has been loaded: if the class still names the
     * slip's revision, the password never changed and the slip comes back;
     * otherwise it is thrown away.
     */
    unsure?: boolean
  }>
  /**
   * Goes up whenever the class on the server may have changed through this
   * person's work here (accounts made or found, a password replaced). Every
   * panel showing this cohort loads the class again when it does, whichever
   * panel started the work.
   */
  rosterRevision: number
  /** A new password is waiting its turn: the server said another one for this pupil was set a moment ago. */
  passwordWait: { name: string; seconds: number } | null
  /** Pupils whose slip was taken off the page because the class says the account no longer has that password. */
  replacedElsewhere: string[]
  /** Pupils whose slip was taken off the page because they are no longer in this class, so it cannot be checked here. */
  leftClass: string[]
}

export const EMPTY: Session = {
  pending: [],
  results: [],
  slips: [],
  slipsRevision: 0,
  savedRevision: 0,
  progress: null,
  stopped: null,
  replacingFor: [],
  passwordUnknown: [],
  onHold: [],
  rosterRevision: 0,
  passwordWait: null,
  replacedElsewhere: [],
  leftClass: [],
}

interface Live {
  session: Session
  generation: number
  /** Cancels every request this session has out when it is dropped. */
  controller: AbortController
  /**
   * Keys of pupils that were sent at least once and have had no clear answer:
   * each may have an account. A key leaves ONLY when the server answers for
   * that pupil with something that settles it (created, already created, same
   * name in the class, class full). A request refused whole (a 4xx) takes out
   * only the keys that request was the first to send: it says nothing about an
   * earlier request for the same pupil whose answer was lost.
   */
  sent: Set<string>
}

const lives = new Map<string, Live>()
/**
 * Pupils with a new password on its way, per signed-in person, across all
 * their cohorts. A pupil can be in two cohorts of a school, and both list them:
 * the "one at a time per pupil" rule must hold between the two.
 */
const replacingByPerson = new Map<string, Set<string>>()
const personOf = (key: string) => key.slice(0, key.indexOf(':'))
const listeners = new Set<() => void>()
let generations = 0
let revisions = 0

export const sessionKey = (userId: string, cohortId: string) => `${userId}:${cohortId}`
export const sessionOf = (key: string): Session => lives.get(key)?.session ?? EMPTY
export const slipsSaved = (session: Session) => session.savedRevision === session.slipsRevision

/** Leaving the page now would lose a password that exists nowhere else, or cut something off half-way. */
export function isUnsafeToLeave(session: Session): boolean {
  return (
    !!session.progress ||
    session.pending.length > 0 ||
    session.replacingFor.length > 0 ||
    (session.slips.length > 0 && !slipsSaved(session)) ||
    // A pupil who may have an account and no password on this page: the key that finds out lives here only.
    session.results.some((row) => row.status === 'unanswered') ||
    // A pupil whose password may have changed with no slip to show for it.
    session.passwordUnknown.length > 0
  )
}

function warnBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault()
}
let guarding = false
/** One warning for the whole page, on for as long as any session has something unsaved, whatever is on screen. */
function syncLeaveGuard() {
  if (typeof window === 'undefined') return
  const needed = [...lives.values()].some((live) => isUnsafeToLeave(live.session))
  if (needed && !guarding) window.addEventListener('beforeunload', warnBeforeLeaving)
  if (!needed && guarding) window.removeEventListener('beforeunload', warnBeforeLeaving)
  guarding = needed
}

function notify() {
  syncLeaveGuard()
  listeners.forEach((listener) => listener())
}

export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The live session for this person and cohort, opened if there is none. */
function open(key: string): Live {
  let live = lives.get(key)
  if (!live) {
    live = { session: EMPTY, generation: ++generations, controller: new AbortController(), sent: new Set() }
    lives.set(key, live)
  }
  return live
}

const isLive = (key: string, live: Live) => lives.get(key) === live

/** Change a session, but only if it is still the one the caller started under. Returns whether it was. */
function write(key: string, live: Live, next: (session: Session) => Partial<Session>): boolean {
  if (!isLive(key, live)) return false
  live.session = { ...live.session, ...next(live.session) }
  notify()
  return true
}

/**
 * Drop sessions: their requests are cancelled, and whatever they still have on
 * its way back is thrown away when it arrives.
 */
export function dropSessions(matching: (key: string) => boolean): void {
  let any = false
  const dropped: Array<[string, Live]> = []
  for (const [key, live] of [...lives]) {
    if (!matching(key)) continue
    lives.delete(key)
    live.controller.abort()
    dropped.push([key, live])
    any = true
  }
  // A dropped session may have had a new password on its way. Its request is cancelled here, but
  // the server may already have acted. In this person's sessions that live on, a slip kept aside
  // for that pupil can no longer be trusted, so it is thrown away, never put back.
  for (const [key, live] of dropped) {
    for (const userId of live.session.replacingFor) {
      for (const [otherKey, other] of sessionsOfPerson(key)) {
        if (!other.session.onHold.some((held) => held.slip.userId === userId)) continue
        write(otherKey, other, (session) => ({ onHold: session.onHold.filter((held) => held.slip.userId !== userId) }))
      }
    }
  }
  if (any) notify()
}

/** Slips belong to whoever is signed in. Call when that changes: with the new person's id, or null. */
export function signedInPersonChanged(userId: string | null): void {
  dropSessions((key) => !userId || !key.startsWith(`${userId}:`))
}

const nameOf = (row: { first_name: string; last_name: string }) => `${row.first_name} ${row.last_name}`.replace(/\s+/g, ' ').trim()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const sameAccount = (slip: Slip, other: Slip) =>
  slip.signInName === other.signInName || (!!slip.userId && slip.userId === other.userId)

/** When each slip was put on the page, as a value of `revisions`. */
const addedAt = new WeakMap<Slip, number>()

function withSlips(session: Session, made: Slip[]): Partial<Session> {
  if (made.length === 0) return {}
  const revision = ++revisions
  for (const slip of made) addedAt.set(slip, revision)
  return {
    slips: [...session.slips.filter((slip) => !made.some((one) => sameAccount(slip, one))), ...made],
    slipsRevision: revision,
  }
}

/**
 * "This pupil was made earlier, and this page has no password for them" is
 * true only while no slip for the account is on the page. A result that says
 * so about an account whose slip IS here is dropped: offering that pupil
 * another password would only stop the slip from working.
 */
const withoutAnswered = (results: RowResult[], slips: Slip[]): RowResult[] =>
  results.filter((row) => !(row.status === 'already_created' && !!row.user_id && slips.some((slip) => slip.userId === row.user_id)))

/** A mark of "now" among slips: pass it to `reconcileSlips` with a class that was asked for after this. */
export const slipsAsOf = (): number => revisions

/**
 * Check the slips against the class as the server has it. The class names, for
 * each pupil, the revision of the password the account is KNOWN to have
 * (nothing, when it is not known: the pupil changed it, say). A slip is good
 * only while it carries that revision.
 *
 *  - A slip that carries another revision no longer works: it is taken off the
 *    page, in every cohort this person has open, and the pupil is named in
 *    `replacedElsewhere`.
 *  - A slip in THIS cohort for a pupil the class does not list cannot be
 *    checked here at all (the pupil was taken out of the class): it is taken
 *    off too, and the pupil is named in `leftClass`. Slips in the person's
 *    other cohorts are not touched for that: this class says nothing of them.
 *
 * `pupils` must be the whole class. `asOf` is `slipsAsOf()` taken BEFORE the
 * class was asked for: a slip that arrived after that may be newer than the
 * class in hand, and is left alone.
 */
export function reconcileSlips(
  key: string,
  asOf: number,
  pupils: Array<{ user_id: string; current_revision?: number | null }>
): void {
  const current = new Map(pupils.map((pupil) => [pupil.user_id, pupil.current_revision ?? null]))
  const judged = (slip: Slip) => !!slip.userId && (addedAt.get(slip) ?? 0) <= asOf
  const stale = (slip: Slip) =>
    judged(slip) && slip.revision !== undefined && current.has(slip.userId as string) && current.get(slip.userId as string) !== slip.revision
  for (const [otherKey, other] of sessionsOfPerson(key)) {
    const missing = (slip: Slip) => otherKey === key && judged(slip) && !current.has(slip.userId as string)
    const gone = other.session.slips.filter((slip) => stale(slip) || missing(slip))
    const goneHeld = other.session.onHold.filter((held) => stale(held.slip) || missing(held.slip))
    // A slip set aside for a replacement that got no clear answer: the class still names its
    // revision, so that replacement never changed the password. The slip is good, and comes back.
    const back = other.session.onHold.filter(
      (held) =>
        held.unsure &&
        !goneHeld.includes(held) &&
        judged(held.slip) &&
        held.slip.revision !== undefined &&
        current.get(held.slip.userId as string) === held.slip.revision
    )
    if (back.length > 0) {
      const settled = new Set(back.map((held) => held.slip.userId))
      for (const [anyKey, any] of sessionsOfPerson(key)) {
        if (!any.session.passwordUnknown.some((one) => settled.has(one.userId))) continue
        write(anyKey, any, (session) => ({ passwordUnknown: session.passwordUnknown.filter((one) => !settled.has(one.userId)) }))
      }
    }
    if (gone.length === 0 && goneHeld.length === 0 && back.length === 0) continue
    write(otherKey, other, (session) => {
      // If what was saved is all that is left, it stays saved; otherwise the set has changed.
      const stillSaved = slipsSaved(session) && back.every((held) => held.saved)
      const revision = gone.length > 0 || back.length > 0 ? ++revisions : session.slipsRevision
      const all = [...gone, ...goneHeld.map((held) => held.slip)]
      // Named with the sign-in name: two pupils of one name are not the same slip.
      const called = (slip: Slip) => `${slip.name} (${slip.signInName})`
      const replaced = all.filter((slip) => !missing(slip)).map(called)
      const left = all.filter(missing).map(called)
      return {
        slips: [...session.slips.filter((slip) => !gone.includes(slip)), ...back.map((held) => held.slip)],
        // A slip that is back on the page answers "no password here" for its pupil.
        results: withoutAnswered(session.results, back.map((held) => held.slip)),
        onHold: session.onHold.filter((held) => !goneHeld.includes(held) && !back.includes(held)),
        slipsRevision: revision,
        savedRevision: stillSaved ? revision : session.savedRevision,
        replacedElsewhere: [...session.replacedElsewhere.filter((name) => !replaced.includes(name)), ...replaced],
        leftClass: [...session.leftClass.filter((name) => !left.includes(name)), ...left],
      }
    })
  }
}

/** The teacher has read the notices about slips taken off the page. */
export function forgetReplacedElsewhere(key: string): void {
  const live = lives.get(key)
  if (live) write(key, live, () => ({ replacedElsewhere: [], leftClass: [] }))
}

/**
 * What the teacher is told about pupils whose names are already in the class,
 * one line each, with the number she is confirming against when she says "they
 * are different pupils". That number is what is sent with the confirmation, so
 * it must be on the screen.
 */
export function sameNameLines(rows: RowResult[]): string[] {
  return rows.map((row) => {
    const count = row.same_name_count ?? 0
    const name = nameOf(row)
    // The account chosen as "the same pupil" is no longer one of this name: said, and asked again.
    if (count === 0) {
      return `${name}: the account you chose no longer has this name, and nobody else of this name has a school account or a place in this class.`
    }
    const stale = row.stale_match ? ' The account you chose no longer has this name.' : ''
    const elsewhere = (row.matches ?? []).filter((match) => !match.in_this_class).length
    // Everyone counted who is not a school account from another class is in this class: school
    // accounts that hold a seat here, and people here with an email account of their own.
    const here = Math.max(0, count - elsewhere)
    const where =
      elsewhere === 0
        ? 'in this class'
        : here === 0
          ? 'with a school account from another class'
          : 'in this class or with a school account from another class'
    return `${name}: ${count} ${count === 1 ? 'person' : 'people'} of this name already ${where}.${stale}`
  })
}

/**
 * "This is the same pupil": put the account the pupil already has into this
 * class, instead of making another. Sent under the pupil's own key.
 */
export function addExisting(key: string, cohortId: string, rowKey: string, userId: string): Promise<{ created: number }> {
  const live = lives.get(key)
  if (!live || live.session.progress || live.session.pending.length > 0) return Promise.resolve({ created: 0 })
  const row = live.session.results.find((one) => one.key === rowKey && one.status === 'already_in_class')
  if (!row || !(row.matches ?? []).some((match) => match.user_id === userId && !match.in_this_class)) return Promise.resolve({ created: 0 })
  write(key, live, (session) => ({ results: session.results.filter((one) => one.key !== rowKey) }))
  return startImport(key, cohortId, [
    { key: row.key, firstName: row.first_name, lastName: row.last_name, allowSameName: false, existingUserId: userId },
  ])
}

/**
 * A new password was issued for these accounts in one of this person's
 * cohorts. A slip for the same account in another of their cohorts now shows a
 * password that no longer works: it is taken away.
 */
function retireSlipsElsewhere(key: string, made: Slip[]): void {
  const person = personOf(key)
  for (const [otherKey, other] of lives) {
    if (otherKey === key || personOf(otherKey) !== person) continue
    if (!other.session.slips.some((slip) => made.some((one) => sameAccount(slip, one)))) continue
    write(otherKey, other, (session) => {
      const slips = session.slips.filter((slip) => !made.some((one) => sameAccount(slip, one)))
      // If what was saved is all that is left, it stays saved; otherwise the set has changed.
      const stillSaved = slipsSaved(session)
      const revision = ++revisions
      return { slips, slipsRevision: revision, savedRevision: stillSaved ? revision : session.savedRevision }
    })
  }
}

/**
 * Send the waiting pupils in small batches. Each batch's answer is put in the
 * session at once (slips first), so a failure later never loses passwords
 * already received. When it stops early, the pupils not yet answered stay
 * waiting with their keys, and sending them again cannot make a pupil twice.
 */
/** Answers that say for certain whether this key has an account. */
const SETTLED = new Set<RowResult['status']>(['created', 'added_existing', 'already_created', 'already_in_class', 'class_full', 'completed'])

async function run(key: string, cohortId: string, live: Live): Promise<{ created: number }> {
  if (live.session.progress) return { created: 0 }
  const total = live.session.pending.length
  let done = 0
  let created = 0
  let waits = 0
  if (!write(key, live, () => ({ progress: { done, total }, stopped: null }))) return { created }
  const stop = (reason: string) => write(key, live, () => ({ stopped: reason }))

  for (;;) {
    // Signed out, or access withdrawn: nothing more is sent for this session.
    if (!isLive(key, live)) return { created }
    const { pending } = live.session
    if (pending.length === 0) break
    // One request carries one answer to "are same names different pupils?".
    const allowSameName = pending[0].allowSameName
    const first = pending.findIndex((row) => row.allowSameName !== allowSameName)
    const batch = pending.slice(0, Math.min(BATCH, first === -1 ? pending.length : first))

    let res: Response
    // The pupils this request is the first to send. The others may already have accounts from an
    // earlier request, whatever happens to this one.
    const firstSent = batch.filter((row) => !live.sent.has(row.key)).map((row) => row.key)
    for (const row of batch) live.sent.add(row.key)
    try {
      res = await authFetch(`/api/cohorts/${cohortId}/class-list`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pupils: batch.map((row) => ({
            first_name: row.firstName,
            last_name: row.lastName,
            key: row.key,
            // "They are different pupils" covers the class as the teacher was shown it.
            ...(allowSameName ? { same_name_seen: row.sameNameSeen ?? '' } : {}),
            ...(row.existingUserId ? { existing_user_id: row.existingUserId } : {}),
          })),
          allow_same_name: allowSameName,
        }),
        signal: live.controller.signal,
      })
    } catch (cause) {
      // Nothing left this computer: this request made nobody.
      if (wasNotSent(cause)) for (const sentKey of firstSent) live.sent.delete(sentKey)
      stop('The connection dropped.')
      break
    }
    const json = await res.json().catch(() => null)
    // The answer belongs to a session that is gone: it is thrown away.
    if (!isLive(key, live)) return { created }
    // A 4xx is the whole request refused before anything was done: THIS request made nobody.
    if (res.status >= 400 && res.status < 500) for (const sentKey of firstSent) live.sent.delete(sentKey)

    if (res.status === 429 && waits < MAX_WAITS) {
      // The server asked us to slow down. Wait as long as it said, then send the same pupils again.
      waits++
      for (let left = waitSeconds(res, json); left > 0; left--) {
        if (!write(key, live, () => ({ progress: { done, total, waitSeconds: left } }))) return { created }
        await sleep(1000)
      }
      if (!write(key, live, () => ({ progress: { done, total } }))) return { created }
      continue
    }
    if (!res.ok) {
      stop(json?.error || 'The server refused the class list.')
      break
    }
    waits = 0

    const answers: RowResult[] = Array.isArray(json?.results) ? json.results : []
    const answered = new Set(answers.map((row) => row.key))
    // Only an answer that settles the pupil takes them out of "may have an account".
    for (const row of answers) if (SETTLED.has(row.status)) live.sent.delete(row.key)
    if (answered.size === 0) {
      stop('The server did not answer for these pupils.')
      break
    }
    const fresh: Slip[] = answers
      .filter((row) => row.status === 'created' && row.sign_in_name && row.password)
      .map((row) => ({
        name: nameOf(row),
        signInName: row.sign_in_name as string,
        password: row.password as string,
        userId: row.user_id,
        ...(typeof row.revision === 'number' ? { revision: row.revision } : {}),
      }))
    created += fresh.length
    done += answered.size
    // A password lives in its slip and nowhere else: clearing the slips clears every copy.
    const kept = answers.map((row) => {
      const copy = { ...row }
      delete copy.password
      delete copy.revision
      // The server's "failed" does not say whether an account was left behind.
      if (!SETTLED.has(copy.status)) copy.status = 'unanswered'
      // A pupil who may be sent again as she was keeps what the teacher said about her: "these are
      // different pupils", with the mark of the people shown, or "this is the same pupil", with the
      // account. One the server says has other namesakes now does not: the teacher is shown them as
      // they are (`same_name_count`, `same_name_mark`, `matches` from the server) and asked again.
      if (copy.status === 'unanswered' || copy.status === 'class_full') {
        const sent = batch.find((one) => one.key === row.key)
        if (allowSameName) {
          copy.allowSameName = true
          copy.same_name_mark = sent?.sameNameSeen ?? ''
        }
        if (sent?.existingUserId) copy.existingUserId = sent.existingUserId
      }
      return copy
    })

    const written = write(key, live, (session) => ({
      ...withSlips(session, fresh),
      // A pupil found to have been made earlier, whose slip is already on this page (she was given a
      // password from the class below in the meantime), needs nothing more.
      results: withoutAnswered([...session.results.filter((row) => !answered.has(row.key)), ...kept], [...session.slips, ...fresh]),
      pending: session.pending.filter((row) => !answered.has(row.key)),
      progress: { done, total },
      // The class on the server has these pupils now: every panel on this cohort loads it again.
      rosterRevision: session.rosterRevision + 1,
    }))
    if (!written) return { created }
  }

  write(key, live, (session) => ({ progress: null, rosterRevision: session.rosterRevision + 1 }))
  return { created }
}

/** Add pupils to this person's import for this cohort and send everything that is waiting. */
export function startImport(key: string, cohortId: string, rows: PendingRow[]): Promise<{ created: number }> {
  const live = open(key)
  write(key, live, (session) => ({ pending: [...session.pending, ...rows] }))
  return run(key, cohortId, live)
}

/**
 * Stop a stopped import for good. The pupils still waiting become results,
 * under the same keys and with their names as they were read, so they stay on
 * the page and sending them again cannot make a pupil twice:
 *
 *  - a pupil never sent, or whose request the server refused whole, is `failed`
 *    ("not added"): the teacher can try again or leave them out;
 *  - a pupil who was sent and not answered for is `unanswered`: the account may
 *    exist, so they cannot be left out, only sent again to find out.
 *
 * Their names are NOT written back into the text box: text in the box is read
 * again by the reader, which can read a name differently the second time, and
 * the box may by now hold another list.
 */
export function setAsideWaiting(key: string): number {
  const live = lives.get(key)
  if (!live || live.session.progress) return 0
  const waiting = live.session.pending
  const keys = new Set(waiting.map((row) => row.key))
  write(key, live, (session) => ({
    pending: [],
    stopped: null,
    results: [
      ...session.results.filter((row) => !keys.has(row.key)),
      ...waiting.map(
        (row): RowResult => ({
          key: row.key,
          first_name: row.firstName,
          last_name: row.lastName,
          status: live.sent.has(row.key) ? 'unanswered' : 'failed',
          ...(row.allowSameName ? { allowSameName: true, same_name_mark: row.sameNameSeen ?? '' } : {}),
          ...(row.existingUserId ? { existingUserId: row.existingUserId } : {}),
        })
      ),
    ],
  }))
  return waiting.length
}

/** A result that still wants something from the teacher: every one except an account made, whose slip is on the page. */
const unsettled = (row: RowResult) => row.status !== 'created' && row.status !== 'added_existing'

/**
 * Results for which the server made nothing under the pupil's key, for certain:
 * not added (never sent, or the request refused whole), class full, same name
 * as someone (nothing is made until the teacher says who), or a pupil who has
 * completed this class and was left where she is.
 */
const CAN_BE_LEFT_OUT = new Set<RowResult['status']>(['failed', 'class_full', 'already_in_class', 'completed'])

/**
 * Import a new list. Every pupil in it goes out under a NEW key: a pasted name
 * is never taken to be a pupil of an earlier list, because two pupils can have
 * one name. Whether she is the same pupil as an account that already exists is
 * for the server to find and the teacher to say (the same-name question), not
 * for a key to settle silently.
 *
 * Results of the list before it are cleared, except those that still want
 * something from the teacher. Of those:
 *
 *  - one known to have NO account under its key (not added, class full, same
 *    name as someone, completed the class) gives way to a pupil of the same
 *    name in the new list, one for one: the new row asks the same thing, and
 *    two rows for one pasted name would be answered twice;
 *  - one that may have an account (no clear answer), or has one with no
 *    password here, stays exactly as it is, with its key. Only "Check again" or
 *    "New password" on that row deals with it.
 *
 * Nothing starts while an import is stopped with pupils waiting: the teacher
 * first carries on or stops, so one press never sends pupils it was not about.
 */
export function importList(
  key: string,
  cohortId: string,
  pupils: Array<{ firstName: string; lastName: string }>,
  newKey: () => string
): Promise<{ created: number }> {
  const live = open(key)
  if (live.session.progress || live.session.pending.length > 0) return Promise.resolve({ created: 0 })
  const replaceable = live.session.results.filter((row) => CAN_BE_LEFT_OUT.has(row.status))
  const replaced = new Set<string>()
  const rows = pupils.map((pupil): PendingRow => {
    const name = nameKey(`${pupil.firstName} ${pupil.lastName}`)
    const same = replaceable.find((row) => !replaced.has(row.key) && nameKey(nameOf(row)) === name)
    if (same) replaced.add(same.key)
    return { key: newKey(), firstName: pupil.firstName, lastName: pupil.lastName, allowSameName: false }
  })
  write(key, live, (session) => ({ results: session.results.filter((row) => unsettled(row) && !replaced.has(row.key)) }))
  return startImport(key, cohortId, rows)
}

/**
 * Send again some pupils who have a result but no account from it, under the
 * same keys. `allowSameName` says the teacher has just confirmed that same
 * names are different pupils; a pupil set aside after that confirmation keeps it.
 */
export function retryResults(
  key: string,
  cohortId: string,
  which: (row: RowResult) => boolean,
  allowSameName = false
): Promise<{ created: number }> {
  const live = lives.get(key)
  // Not while an import is running or stopped with pupils waiting: they would be sent too.
  if (!live || live.session.progress || live.session.pending.length > 0) return Promise.resolve({ created: 0 })
  // A pupil known to have an account is never sent again from here: they need a password, not an account.
  const rows = live.session.results.filter((row) => unsettled(row) && row.status !== 'already_created' && which(row))
  const keys = new Set(rows.map((row) => row.key))
  write(key, live, (session) => ({ results: session.results.filter((row) => !keys.has(row.key)) }))
  return startImport(
    key,
    cohortId,
    rows.map((row) => ({
      key: row.key,
      firstName: row.first_name,
      lastName: row.last_name,
      allowSameName: allowSameName || !!row.allowSameName,
      // The people the teacher was shown: from the server's "already in class", or kept from before.
      ...(allowSameName || row.allowSameName ? { sameNameSeen: row.same_name_mark ?? '' } : {}),
      // "The same pupil", said before the answer was lost: the same account again.
      ...(row.existingUserId ? { existingUserId: row.existingUserId } : {}),
    }))
  )
}

/**
 * Take some results off the page because the teacher does not want those
 * pupils added, or has read what was said about them. Only a pupil known to
 * have no account under their key can go (`CAN_BE_LEFT_OUT`). A pupil with no
 * clear answer stays (the account may exist, and the key that finds out would
 * be lost), and so does one known to have an account and no password here.
 */
export function leaveOut(key: string, which: (row: RowResult) => boolean): void {
  forgetResults(key, (row) => which(row) && CAN_BE_LEFT_OUT.has(row.status))
}

/** Forget some result rows (they were dealt with, or are being sent again). */
export function forgetResults(key: string, which: (row: RowResult) => boolean): void {
  const live = lives.get(key)
  if (live) write(key, live, (session) => ({ results: session.results.filter((row) => !which(row)) }))
}

export const ALREADY_ON_ITS_WAY = 'A new password for this pupil is already on its way.'

/** How long the server asked us to wait, in whole seconds, kept within sensible bounds. */
function waitSeconds(res: Response, json: { retryAfter?: unknown } | null): number {
  const asked = Number(json?.retryAfter ?? res.headers.get('Retry-After') ?? 30)
  return Math.min(65, Math.max(1, Number.isFinite(asked) ? Math.ceil(asked) : 30))
}

/** Every live session of the person this key belongs to (their other cohorts too). */
function sessionsOfPerson(key: string): Array<[string, Live]> {
  const person = personOf(key)
  return [...lives].filter(([otherKey]) => personOf(otherKey) === person)
}

/**
 * While a pupil's new password is on its way, the slip with the old one is
 * taken off the page, in every cohort this person has open: the old password
 * may stop working at any moment, and a slip on the page can be printed. The
 * slip is kept aside, with whether it had been saved, and comes back only if
 * the server refuses the replacement outright.
 */
function holdSlips(key: string, userIds: Set<string>): void {
  for (const [otherKey, other] of sessionsOfPerson(key)) {
    if (!other.session.slips.some((slip) => !!slip.userId && userIds.has(slip.userId))) continue
    write(otherKey, other, (session) => {
      const taken = session.slips.filter((slip) => !!slip.userId && userIds.has(slip.userId))
      // If what was saved is all that is left, it stays saved; otherwise the set has changed.
      const stillSaved = slipsSaved(session)
      const revision = ++revisions
      return {
        slips: session.slips.filter((slip) => !taken.includes(slip)),
        onHold: [...session.onHold, ...taken.map((slip) => ({ slip, saved: stillSaved }))],
        slipsRevision: revision,
        savedRevision: stillSaved ? revision : session.savedRevision,
      }
    })
  }
}

/** The replacement was refused outright (or never asked for): the old password still works, and its slip comes back. */
function restoreSlips(key: string, userId: string): void {
  for (const [otherKey, other] of sessionsOfPerson(key)) {
    if (!other.session.onHold.some((held) => held.slip.userId === userId && !held.unsure)) continue
    write(otherKey, other, (session) => {
      // Not a slip set aside as unsure by an earlier replacement: only the class can say about that one.
      const back = session.onHold.filter((held) => held.slip.userId === userId && !held.unsure)
      // Saved only if everything on the page is saved and every slip coming back had been saved too.
      const stillSaved = slipsSaved(session) && back.every((held) => held.saved)
      const revision = ++revisions
      return {
        slips: [...session.slips, ...back.map((held) => held.slip)],
        // A slip that is back on the page answers "no password here" for its pupil.
        results: withoutAnswered(session.results, back.map((held) => held.slip)),
        onHold: session.onHold.filter((held) => !back.includes(held)),
        slipsRevision: revision,
        savedRevision: stillSaved ? revision : session.savedRevision,
      }
    })
  }
}

/** A new password arrived, or the old one can no longer be trusted: the slip kept aside is thrown away. */
function dropHeldSlips(key: string, userId: string): void {
  for (const [otherKey, other] of sessionsOfPerson(key)) {
    if (!other.session.onHold.some((held) => held.slip.userId === userId)) continue
    write(otherKey, other, (session) => ({ onHold: session.onHold.filter((held) => held.slip.userId !== userId) }))
  }
}

/**
 * A new password was asked for and no answer came: it may or may not have been
 * set. Every slip for this pupil, in this cohort and this person's others, is
 * off the page (it was set aside when the replacement started, and stays
 * aside, marked unsure), because it may no longer work, and the pupil is
 * listed as needing a new password until one arrives. The next load of the
 * class settles it: if the class still names the slip's revision, the password
 * never changed and the slip comes back (see `reconcileSlips`).
 */
function passwordMayHaveChanged(key: string, pupil: { userId: string; name: string }): void {
  for (const [otherKey, other] of sessionsOfPerson(key)) {
    const mine = otherKey === key
    const touches =
      other.session.slips.some((slip) => slip.userId === pupil.userId) || other.session.onHold.some((held) => held.slip.userId === pupil.userId)
    if (!mine && !touches) continue
    write(otherKey, other, (session) => {
      const aside = session.slips.filter((slip) => slip.userId === pupil.userId)
      const slips = session.slips.filter((slip) => slip.userId !== pupil.userId)
      const changed = slips.length !== session.slips.length
      // If what was saved is all that is left, it stays saved; otherwise the set has changed.
      const stillSaved = slipsSaved(session)
      const revision = changed ? ++revisions : session.slipsRevision
      return {
        slips,
        onHold: [
          ...session.onHold.map((held) => (held.slip.userId === pupil.userId ? { ...held, unsure: true } : held)),
          ...aside.map((slip) => ({ slip, saved: stillSaved, unsure: true })),
        ],
        slipsRevision: revision,
        savedRevision: stillSaved ? revision : session.savedRevision,
        ...(mine
          ? { passwordUnknown: [...session.passwordUnknown.filter((one) => one.userId !== pupil.userId), { userId: pupil.userId, name: pupil.name }] }
          : {}),
      }
    })
  }
}

/** A new password arrived for this pupil: nobody's page needs to keep asking for one. */
function passwordKnown(key: string, userId: string): void {
  dropHeldSlips(key, userId)
  for (const [otherKey, other] of sessionsOfPerson(key)) {
    if (!other.session.passwordUnknown.some((one) => one.userId === userId)) continue
    write(otherKey, other, (session) => ({ passwordUnknown: session.passwordUnknown.filter((one) => one.userId !== userId) }))
  }
}

/**
 * The attempt a replacement is sent under. The server gives one attempt one
 * password, however often it is asked, and lets only one attempt at a time be
 * in hand for a pupil.
 *
 * When an attempt's answer is lost, the request may still be running on the
 * server. So that attempt is kept, and the next replacement this person asks
 * for that pupil goes out under the SAME attempt: whichever of the two lands
 * last, the password is the one on the slip. Once an answer has arrived the
 * attempt is forgotten: the next replacement is a new one, with a new password
 * (the server makes it wait if the old one could still be running).
 */
const unsureAttempts = new Map<string, string>()
const attemptFor = (person: string, userId: string) => unsureAttempts.get(`${person}:${userId}`) ?? unguessableUuid()

/**
 * Give pupils a new password, one after another, through the checked password
 * route. Each slip is stored as its answer arrives.
 *
 *  - One at a time per pupil. A pupil whose new password is already on its way
 *    (from this run, another run, or a button pressed twice) is skipped: two
 *    replacements for one pupil could answer out of order and leave the page
 *    showing a password that no longer works.
 *  - Not while an import is sending: its answers and these could cross.
 *  - "Slow down" from the server is waited out, as for an import.
 *  - It stops at the first refusal, and at once if the session is dropped: it
 *    never carries on under whoever signs in next.
 */
export async function replacePasswords(
  key: string,
  cohortId: string,
  pupils: Array<{ userId: string; name: string; resultKey?: string }>
): Promise<{ made: number; failure: string | null }> {
  const live = open(key)
  if (live.session.progress) return { made: 0, failure: 'Wait for the accounts to finish being created.' }

  // Claimed before anything is sent, so the page warns before leaving while a password is on its
  // way, and so nothing else (here, or in another of this person's cohorts) starts a second
  // replacement for the same pupil.
  const person = personOf(key)
  let busy = replacingByPerson.get(person)
  if (!busy) {
    busy = new Set()
    replacingByPerson.set(person, busy)
  }
  const inFlight = busy
  const seen = new Set<string>()
  const mine = pupils.filter((pupil) => {
    if (seen.has(pupil.userId) || inFlight.has(pupil.userId)) return false
    seen.add(pupil.userId)
    return true
  })
  // Nothing left to ask for: every pupil named already has a new password on its way.
  if (mine.length === 0) return { made: 0, failure: pupils.length > 0 ? ALREADY_ON_ITS_WAY : null }
  /** What this run still holds. A pupil released once is not this run's to release again. */
  const held = new Set(mine.map((pupil) => pupil.userId))
  for (const id of held) inFlight.add(id)
  write(key, live, (session) => ({ replacingFor: [...session.replacingFor, ...held] }))
  // The old slips leave the page before anything is sent.
  holdSlips(key, held)
  /** Pupils whose old slip must not come back: a new password arrived, or the old one can no longer be trusted. */
  const changed = new Set<string>()
  const release = (userId: string) => {
    if (!held.delete(userId)) return
    if (!changed.has(userId) && isLive(key, live)) restoreSlips(key, userId)
    inFlight.delete(userId)
    if (inFlight.size === 0 && replacingByPerson.get(person) === inFlight) replacingByPerson.delete(person)
    write(key, live, (session) => ({ replacingFor: session.replacingFor.filter((id) => id !== userId) }))
  }

  let made = 0
  let failure: string | null = null
  try {
    for (const pupil of mine) {
      if (!isLive(key, live)) break
      let waits = 0
      let attempt = attemptFor(person, pupil.userId)
      /** No clear answer: the password may have changed, now or when the request finishes on the server. */
      const unsure = () => {
        changed.add(pupil.userId)
        unsureAttempts.set(`${person}:${pupil.userId}`, attempt)
        passwordMayHaveChanged(key, pupil)
      }
      for (;;) {
        let res: Response
        try {
          res = await authFetch(`/api/cohorts/${cohortId}/class-list/${pupil.userId}/password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ attempt }),
            signal: live.controller.signal,
          })
        } catch (cause) {
          // Sent, and no answer: the password may have been changed. (If nothing left this
          // computer, it was not, and the old slip comes back.)
          if (isLive(key, live) && !wasNotSent(cause)) unsure()
          failure = 'Could not set a new password'
          break
        }
        const json = await res.json().catch(() => null)
        if (!isLive(key, live)) break
        // A 4xx is a refusal before anything was changed. Anything else without a password in it
        // (a server error, an answer that cannot be read) leaves the password unknown.
        if (!(res.status >= 400 && res.status < 500) && !(res.ok && json?.password)) unsure()
        if (res.status === 429 && waits < MAX_WAITS) {
          waits++
          await sleep(waitSeconds(res, json) * 1000)
          if (!isLive(key, live)) break
          continue
        }
        if (res.status === 409 && typeof json?.wait_seconds === 'number' && waits < MAX_WAITS) {
          // Another attempt for this pupil is in hand on the server (a colleague's, this person's
          // from another page, or the one just answered). This request changed nothing. Whatever
          // attempt it went out under is finished with: the next goes out as a new one, when the
          // server says the other can no longer be running. The page says it is waiting.
          waits++
          unsureAttempts.delete(`${person}:${pupil.userId}`)
          attempt = unguessableUuid()
          for (let left = Math.min(90, Math.max(1, Math.ceil(json.wait_seconds))); left > 0; left--) {
            if (!write(key, live, () => ({ passwordWait: { name: pupil.name, seconds: left } }))) break
            await sleep(1000)
          }
          if (!write(key, live, () => ({ passwordWait: null }))) break
          continue
        }
        if (!res.ok || !json?.password) {
          failure = json?.error || 'Could not set a new password'
          break
        }
        const slip: Slip = {
          name: pupil.name,
          signInName: json.sign_in_name,
          password: json.password,
          userId: pupil.userId,
          ...(typeof json.revision === 'number' ? { revision: json.revision } : {}),
        }
        changed.add(pupil.userId)
        unsureAttempts.delete(`${person}:${pupil.userId}`)
        write(key, live, (session) => ({
          ...withSlips(session, [slip]),
          // Whichever button the password was asked with, the pupil now has a slip here.
          results: withoutAnswered(pupil.resultKey ? session.results.filter((row) => row.key !== pupil.resultKey) : session.results, [slip]),
        }))
        passwordKnown(key, pupil.userId)
        retireSlipsElsewhere(key, [slip])
        made++
        break
      }
      release(pupil.userId)
      if (failure || !isLive(key, live)) break
    }
  } finally {
    // Whatever this run still holds (it stopped early, or was dropped) is given back. Never more.
    for (const id of [...held]) release(id)
    // Passwords may have changed on the server: every panel on this cohort loads the class again,
    // and a slip that came back is checked against it.
    write(key, live, (session) => ({ passwordWait: null, rosterRevision: session.rosterRevision + 1 }))
  }
  return { made, failure }
}

/**
 * The slips as they stood at `revision` were printed or downloaded. If more
 * have arrived since, they are not counted as saved.
 */
export function markSaved(key: string, revision: number): void {
  const live = lives.get(key)
  if (live) write(key, live, () => ({ savedRevision: revision }))
}

/** Take the slips off the page. Passwords are kept nowhere else. */
export function clearSlips(key: string): void {
  const live = lives.get(key)
  if (live) write(key, live, (session) => ({ slips: [], savedRevision: session.slipsRevision }))
}
