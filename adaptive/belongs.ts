'use client'
import { getAs, here } from '@/adaptive/ask'
import type { Home, NewHome } from '@/adaptive/home'
import { confirmedNow, confirmPlace, reconfirmHomeRoute } from '@/hooks/useAuth'
import { inTime, type Answer } from '@/lib/ask-server'
import type { PagePlace } from '@/lib/auth-store'
import { sendHome } from '@/lib/enter'

/** The two pages these are the homes of. */
export type HomePath = '/dashboard' | '/institution/dashboard'

/**
 * What was found out. Nothing is done about it here: whoever asked may be gone
 * from the screen by now, and only a page that is still there may act on it.
 * `elsewhere`: their home is another page. `closed`: the account is; the guard
 * around every page sees them out.
 */
export type Heard = { kind: 'home'; home: Home } | { kind: 'elsewhere'; route: string } | { kind: 'closed' } | { kind: 'failed'; status: number | null }

/** null: the old page, which is of nobody. */
export const placeOf = (home: Home): PagePlace | null => (home.look === 'old' ? null : { role: home.role, organisation: home.organisation?.id ?? null })
export const samePlace = (a: PagePlace | null, b: PagePlace | null) => a?.role === b?.role && a?.organisation === b?.organisation

/**
 * The one rule for showing a home page, whenever its figures were asked for:
 * ahead of time, as the page opens, again later, or after a change.
 *
 * An answer belongs to one person, in one role, in one organisation. All three
 * have to be what the server last confirmed on this visit: one record, kept by
 * lib/auth-store.ts for everybody who hears it. When they are not, somebody's
 * work changed in between, and nobody can say which of the two is the older:
 * the answer is thrown away, who they are is settled first, then the page is
 * asked for again.
 *
 * `onScreen`: for a page that has its figures up and only looks again. The
 * record is then put in doubt at the first disagreement, which takes those
 * figures away at once. The screen around it opens the page anew, with a limit
 * of its own: there is nothing left to do here, and it is not done twice.
 *
 * All of it together, every round and every question in it, has one limit.
 * When that runs out it is a failure like any other, and the page says so.
 */
export async function onlyTheirs(userId: string, at: HomePath, first: () => Promise<Answer<Home>>, { onScreen = false } = {}): Promise<Heard> {
  const clock = { over: false }
  try {
    return await inTime(hold(userId, at, first, clock, onScreen))
  } catch {
    return LOST
  } finally {
    // Whatever comes now comes too late: nothing more is asked for it.
    clock.over = true
  }
}

const ROUNDS = 3
const LOST: Heard = { kind: 'failed', status: null }

async function hold(userId: string, at: HomePath, first: () => Promise<Answer<Home>>, clock: { over: boolean }, onScreen: boolean): Promise<Heard> {
  let settled = false
  let old = false
  for (let round = 0; round < ROUNDS && !clock.over; round++) {
    if (onScreen && confirmedNow().place === undefined) return LOST
    if (confirmedNow().place === undefined || (round > 0 && !settled)) {
      const route = await reconfirmHomeRoute()
      if (confirmedNow().closed) return { kind: 'closed' }
      if (route === null || clock.over) return LOST
      if (route !== at) return { kind: 'elsewhere', route }
      settled = true
    }
    const answer = round === 0 ? await first() : await getAs<Home>(userId, here())
    const now = confirmedNow()
    // Somebody else is here. Their own page asks for itself.
    if (now.userId !== userId) return LOST
    if (now.closed) return { kind: 'closed' }
    // Refused, and not for want of an answer: this account is closed, or the two do not agree about it yet.
    if (answer.kind === 'failed' && answer.status === 403 && !settled) continue
    if (answer.kind !== 'ok') return { kind: 'failed', status: answer.kind === 'failed' ? answer.status : 404 }
    old = answer.data.look === 'old' || !now.newPage
    // The old page is nobody's in particular: it is right when theirs is the old one.
    if (now.place !== undefined && (answer.data.look === 'old' ? !now.newPage : samePlace(placeOf(answer.data), now.place))) {
      return now.place && now.route && now.route !== at ? { kind: 'elsewhere', route: now.route } : { kind: 'home', home: answer.data }
    }
    if (onScreen) {
      if (!clock.over) confirmPlace(userId, placeOf(answer.data))
      return LOST
    }
  }
  // The switch is being turned, or the server keeps disagreeing with itself.
  return old && !clock.over ? { kind: 'home', home: { look: 'old' } } : LOST
}

/** A home page as it stands: its figures, `offline` (not heard, not in time, or not to be made sense of), or `sent` (leaving). */
export type OnScreen = Home | 'offline' | 'sent'

/**
 * For the page that asked, and only while it is on the screen: what it shows
 * now. Sending somebody on happens here and nowhere else, and only when they
 * are still who they were and still on that page.
 */
export function whatNow(heard: Heard, userId: string, at: HomePath): OnScreen {
  if (heard.kind === 'home') return heard.home
  // The guard has it from the same record, and is seeing them out.
  if (heard.kind === 'closed') return 'sent'
  if (heard.kind === 'elsewhere') {
    const here = confirmedNow().userId === userId && window.location.pathname === at
    return !here || sendHome(heard.route) ? 'sent' : 'offline'
  }
  return heard.status === null ? 'offline' : { look: 'old' }
}

/** Is what is on the screen still theirs? In doubt is no. */
export const isStill = (home: NewHome, place: PagePlace | null | undefined): boolean => place !== undefined && samePlace(placeOf(home), place)
