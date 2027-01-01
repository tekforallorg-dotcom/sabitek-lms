'use client'
import { getAs, here } from '@/adaptive/ask'
import type { Home } from '@/adaptive/home'
import { confirmedNow, reconfirmHomeRoute } from '@/hooks/useAuth'
import type { Answer } from '@/lib/ask-server'
import type { PagePlace } from '@/lib/auth-store'
import { sendHome } from '@/lib/enter'

/** The two pages these are the homes of. */
export type HomePath = '/dashboard' | '/institution/dashboard'

/** What may be done with an answer. `sent`: their home is another page, and they are on their way to it. */
export type Heard = { kind: 'home'; home: Home } | { kind: 'sent' } | { kind: 'failed'; status: number | null }

/** null: the old page. */
export const placeOf = (home: Home): PagePlace | null => (home.look === 'old' ? null : { role: home.role, organisation: home.organisation?.id ?? null })
export const samePlace = (a: PagePlace | null, b: PagePlace | null) => a?.role === b?.role && a?.organisation === b?.organisation

/**
 * The one rule for showing a home page, whenever its figures were asked for:
 * ahead of time, as the page opens, again later, or after a change.
 *
 * An answer belongs to one person, in one role, in one organisation. All three
 * have to be what the server confirmed on this visit. When they are not,
 * somebody's work changed in between, and nobody can say which of the two
 * answers is the older: this one is thrown away, both are asked for again, and
 * if their home is another page by then, that is where they go.
 */
export async function onlyTheirs(userId: string, at: HomePath, first: Answer<Home> | Promise<Answer<Home>>): Promise<Heard> {
  let answer = await first
  for (let asked = 1; ; asked++) {
    if (answer.kind !== 'ok') return { kind: 'failed', status: answer.kind === 'failed' ? answer.status : 404 }
    const now = confirmedNow()
    // Somebody else is here. Their own page asks for itself.
    if (now.userId !== userId) return { kind: 'failed', status: null }
    if (now.place !== undefined && samePlace(placeOf(answer.data), now.place)) {
      return now.place && now.route !== at ? goTo(now.route) : { kind: 'home', home: answer.data }
    }
    // Twice is enough: the switch is being turned, or the server disagrees with itself.
    if (asked > 1) return answer.data.look === 'old' || now.place === null ? { kind: 'home', home: { look: 'old' } } : { kind: 'failed', status: null }
    const route = await reconfirmHomeRoute()
    if (route === null) return { kind: 'failed', status: null }
    if (route !== at) return goTo(route)
    answer = await getAs<Home>(userId, here())
  }
}

const goTo = (route: string | null): Heard => (route && sendHome(route) ? { kind: 'sent' } : { kind: 'failed', status: null })
