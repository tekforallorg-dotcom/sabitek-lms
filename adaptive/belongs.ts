'use client'
import { getAs, here } from '@/adaptive/ask'
import type { Home, NewHome } from '@/adaptive/home'
import { confirmedNow, reconfirmHomeRoute } from '@/hooks/useAuth'
import type { Answer } from '@/lib/ask-server'
import type { PagePlace } from '@/lib/auth-store'
import { sendHome } from '@/lib/enter'

/** The two pages these are the homes of. */
export type HomePath = '/dashboard' | '/institution/dashboard'

/** What may be done with an answer. `sent`: their home is another page, and they are on their way to it. */
export type Heard = { kind: 'home'; home: Home } | { kind: 'sent' } | { kind: 'failed'; status: number | null }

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
 * asked for again; and if their home is another page by then, they go there.
 */
export async function onlyTheirs(userId: string, at: HomePath, first: () => Promise<Answer<Home>>): Promise<Heard> {
  let settled = false
  let old = false
  for (let round = 0; round < ROUNDS; round++) {
    if (confirmedNow().place === undefined || (round > 0 && !settled)) {
      const route = await reconfirmHomeRoute()
      if (route === null) return { kind: 'failed', status: null }
      if (route !== at) return goTo(route)
      settled = true
    }
    const answer = round === 0 ? await first() : await getAs<Home>(userId, here())
    if (answer.kind !== 'ok') return { kind: 'failed', status: answer.kind === 'failed' ? answer.status : 404 }
    const now = confirmedNow()
    // Somebody else is here. Their own page asks for itself.
    if (now.userId !== userId) return { kind: 'failed', status: null }
    old = answer.data.look === 'old' || !now.newPage
    // The old page is nobody's in particular: it is right when theirs is the old one.
    if (now.place !== undefined && (answer.data.look === 'old' ? !now.newPage : samePlace(placeOf(answer.data), now.place))) {
      return now.place && now.route !== at ? goTo(now.route) : { kind: 'home', home: answer.data }
    }
  }
  // The switch is being turned, or the server keeps disagreeing with itself.
  return old ? { kind: 'home', home: { look: 'old' } } : { kind: 'failed', status: null }
}
const ROUNDS = 3

const goTo = (route: string | null): Heard => (route && sendHome(route) ? { kind: 'sent' } : { kind: 'failed', status: null })

/** Is what is on the screen still theirs? In doubt is no. */
export const isStill = (home: NewHome, place: PagePlace | null | undefined): boolean => place !== undefined && samePlace(placeOf(home), place)
