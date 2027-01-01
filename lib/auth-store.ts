import type { User } from '@supabase/supabase-js'
import type { UserProfile } from '@/types'

/**
 * One shared record of who is signed in.
 *
 * `useAuth()` is called by the header, the notification bell, the chat button,
 * the route guards and the page itself. Each call used to keep its own state,
 * so one page load asked Supabase for the profile and asked
 * `/api/auth/resolve-route` for the home route once PER CALLER, and every
 * caller waited for both before it stopped showing a loader. The route lookup
 * is also rate limited to five a minute, so a few quick clicks could exhaust it.
 *
 * This store does that work once per browser tab and hands every caller the
 * same answer:
 *   - the profile and the home route are requested together, not one after
 *     the other;
 *   - `loading` ends as soon as the profile is known, so pages start fetching
 *     their own data without waiting for the home route;
 *   - the last home route is remembered for the tab (sessionStorage) and shown
 *     at once in menus, then replaced by the server's answer when it arrives.
 *
 * Two home routes are kept on purpose:
 *   - `homeRoute` is the best guess (remembered or confirmed). Menus use it.
 *   - `confirmedHomeRoute` is what the server said for THIS person in THIS
 *     page load, or the learner home when the server could not answer. Route
 *     guards redirect on this one only, so a remembered value that has gone
 *     stale (a role given or taken away) can never start a redirect.
 *
 * Because the state outlives navigation, it has to be told when it is out of
 * date: `refresh()` after anything that changes the person's role, and
 * `revalidateRoute()` when a guard mounts (at most once a minute).
 *
 * The home route is a convenience for menus and redirects. Access itself is
 * decided on the server (middleware.ts and the database rules), never here.
 */

export interface AuthSession {
  user: User
  accessToken: string
}

/** One place in the menu. */
export interface MenuItem {
  label: string
  href: string
}

/** What somebody is here, and where: one person can have another role, in another organisation, the next time the server is asked. */
export interface PagePlace {
  role: string
  /** null: somebody who learns on their own. */
  organisation: string | null
}

export interface ResolvedRoute {
  route: string
  /** Their own menu; none: the usual one. */
  menu?: MenuItem[] | null
  /** In which role, and in which organisation. None: on no team, and no new page as a learner. Never remembered. */
  place?: PagePlace | null
  /** The account was closed since they signed in. Never remembered. */
  closed?: boolean
  displayRole: string | null
  institutionName: string | null
}

export interface AuthSnapshot {
  /** Best guess for the header: their own menu; null: the usual one; undefined: not known yet. */
  menu: MenuItem[] | null | undefined
  /** The same from the server, on this visit. Pages are chosen by this one. */
  confirmedMenu: MenuItem[] | null | undefined
  /** When the server said so, on this visit or the last. */
  menuHeardAt: number | null
  /**
   * THE record of who this is, in which role and in which organisation, as the
   * server last confirmed it on this visit: by resolve-route, and by the
   * membership the organisation guard asks for (confirmPlace). Pages hold their
   * figures against this alone. undefined: not heard yet, or the two disagree
   * and nobody can say which was first; it is then asked for again.
   */
  confirmedPlace: PagePlace | null | undefined
  /** The server says their account is closed: they are nobody here, and the guards see them out. */
  accountClosed: boolean
  user: User | null
  userProfile: UserProfile | null
  loading: boolean
  displayRole: string | null
  institutionName: string | null
  /** Best guess for menus: remembered, then confirmed. null until either is in. */
  homeRoute: string | null
  /**
   * What route guards may redirect on: the server's answer for this person in
   * this page load, or the learner home if the server could not answer.
   * null while that answer is still on its way.
   */
  confirmedHomeRoute: string | null
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export interface AuthStoreDeps {
  getSession(): Promise<AuthSession | null>
  fetchProfile(userId: string): Promise<UserProfile | null>
  /** Returns null when the server could not answer (offline, rate limited). */
  fetchRoute(accessToken: string): Promise<ResolvedRoute | null>
  onAuthEvent(handler: (event: 'SIGNED_IN' | 'SIGNED_OUT', session: AuthSession | null) => void): void
  /** Where the home route is remembered between page loads; null to disable. */
  storage?: () => StorageLike | null
  defer?: (fn: () => void) => void
  /** Run something later (profile retries). Defaults to setTimeout. */
  schedule?: (fn: () => void, ms: number) => void
  now?: () => number
}

/** Where someone with no special role belongs. */
export const DEFAULT_HOME_ROUTE = '/dashboard'

/** Every route /api/auth/resolve-route can answer. Nothing else is remembered. */
export const HOME_ROUTES = [
  '/dashboard',
  '/admin',
  '/institution/dashboard',
  '/institution/cohorts',
  '/institution/reports',
  '/instructor',
] as const

const isHomeRoute = (value: unknown): value is string =>
  typeof value === 'string' && (HOME_ROUTES as readonly string[]).includes(value)

/** Remembered menus lead inside this site, or are not used. */
const isMenu = (value: unknown): value is MenuItem[] =>
  Array.isArray(value) && value.every((item) => typeof item?.label === 'string' && /^\/(?!\/)/.test(item?.href))

/** A guard asks for a fresh home route at most this often. */
const REVALIDATE_AFTER_MS = 60_000

/** Before redirecting someone, an answer this recent is recent enough. */
const VERIFY_AFTER_MS = 5_000

/**
 * A profile read that fails (a dropped connection) is tried again after these
 * waits, then every 30 seconds for as long as the same person is signed in.
 * Role guards cannot draw a page without the profile, and a page that edits
 * the profile must never be shown an empty one, so the store never gives up.
 */
const PROFILE_RETRY_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]
const retryDelay = (attempt: number) => PROFILE_RETRY_MS[Math.min(attempt, PROFILE_RETRY_MS.length - 1)]

/** A question out for longer than this is taken for lost: the next one goes out beside it. */
const STALLED_MS = 30_000

/** With no profile yet, a guard may ask again this soon. */
const MISSING_PROFILE_RETRY_MS = 3_000

const INITIAL: AuthSnapshot = {
  user: null,
  userProfile: null,
  loading: true,
  displayRole: null,
  institutionName: null,
  menu: undefined,
  confirmedMenu: undefined,
  menuHeardAt: null,
  confirmedPlace: undefined,
  accountClosed: false,
  homeRoute: null,
  confirmedHomeRoute: null,
}

const SIGNED_OUT: AuthSnapshot = {
  user: null,
  userProfile: null,
  loading: false,
  displayRole: null,
  institutionName: null,
  menu: null,
  confirmedMenu: undefined,
  menuHeardAt: null,
  confirmedPlace: undefined,
  accountClosed: false,
  homeRoute: DEFAULT_HOME_ROUTE,
  confirmedHomeRoute: DEFAULT_HOME_ROUTE,
}

const cacheKey = (userId: string) => `sabitek-home:${userId}`

function sameProfile(a: UserProfile, b: UserProfile | null): boolean {
  if (!b) return false
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function isAbort(error: unknown): boolean {
  return typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError'
}

export function createAuthStore(deps: AuthStoreDeps) {
  let state: AuthSnapshot = INITIAL
  const listeners = new Set<() => void>()
  let started = false
  let inflight: { userId: string; generation: number; promise: Promise<string | null> } | null = null
  // A background re-check of the home route (see ask()).
  let asking: { generation: number; at: number; promise: Promise<string | null> } | null = null
  // True while `confirmedHomeRoute` is only a fallback: the last lookup for
  // this person failed. A fallback is never trusted for a redirect and is
  // re-asked soon, so one dropped request cannot leave someone in the wrong
  // area after the connection is back.
  let needsAnswer = false
  // One retry chain of each kind per person: repeated sign-in announcements
  // while something is missing must not pile up timers.
  let profileRetryFor = -1
  let routeRetryFor = -1
  let lastAskAt = 0
  // Bumped whenever the person changes (sign-out, or a different person signs
  // in), so answers still on their way for the previous person are dropped.
  let generation = 0
  // The latest person announced. It can be ahead of `state.user`: a sign-in is
  // announced inside Supabase's auth callback and loaded a moment later.
  let identity: string | null = null
  // Numbers every home-route request, so only the newest answer is applied.
  let routeSeq = 0
  // The newest of them that was answered. One that was overtaken says nothing any more.
  let answeredSeq = 0
  // The order in which questions went out and answers about the person's role
  // came in: an answer to a question from before the last answer may be older.
  let moment = 0
  let placeHeardAt = 0
  // Two answers about it disagree, and neither is known to be the newer one.
  let inDoubt = false
  let confirmedAt = 0

  const defer = deps.defer ?? ((fn: () => void) => void setTimeout(fn, 0))
  const now = deps.now ?? (() => Date.now())
  const schedule = deps.schedule ?? ((fn: () => void, ms: number) => void setTimeout(fn, ms))

  /** The load in progress, if it is still for the current person. */
  const currentLoad = () => (inflight && inflight.generation === generation ? inflight : null)

  function set(patch: Partial<AuthSnapshot>) {
    state = { ...state, ...patch }
    listeners.forEach((listener) => listener())
  }

  function storage(): StorageLike | null {
    try {
      return deps.storage?.() ?? null
    } catch {
      return null
    }
  }

  function readRemembered(userId: string): (ResolvedRoute & { at: number | null }) | null {
    try {
      const raw = storage()?.getItem(cacheKey(userId))
      if (!raw) return null
      const parsed = JSON.parse(raw) as Partial<ResolvedRoute & { at: number }>
      if (!isHomeRoute(parsed.route)) return null
      return {
        route: parsed.route,
        displayRole: typeof parsed.displayRole === 'string' ? parsed.displayRole : null,
        institutionName: typeof parsed.institutionName === 'string' ? parsed.institutionName : null,
        menu: isMenu(parsed.menu) ? parsed.menu : parsed.menu === null ? null : undefined,
        at: typeof parsed.at === 'number' ? parsed.at : null,
      }
    } catch {
      return null
    }
  }

  function remember(userId: string, { place: _place, closed: _closed, ...resolved }: ResolvedRoute) {
    try {
      storage()?.setItem(cacheKey(userId), JSON.stringify({ ...resolved, at: now() }))
    } catch {
      // Private windows and blocked site data: carry on without it.
    }
  }

  function forget(userId: string) {
    try {
      storage()?.removeItem(cacheKey(userId))
    } catch {
      // Nothing to forget.
    }
  }

  /** Keep trying for a profile that failed to load, while the same person is signed in. */
  function retryProfile(userId: string, startedIn: number, attempt: number) {
    if (attempt === 0) {
      if (profileRetryFor === startedIn) return
      profileRetryFor = startedIn
    }
    const done = () => {
      if (profileRetryFor === startedIn) profileRetryFor = -1
    }
    schedule(() => {
      const stillNeeded = () => startedIn === generation && state.user?.id === userId && !state.userProfile
      if (!stillNeeded()) return done()
      void deps
        .fetchProfile(userId)
        .catch(() => null)
        .then((profile) => {
          if (!stillNeeded()) return done()
          if (profile) {
            done()
            set({ userProfile: profile })
          } else retryProfile(userId, startedIn, attempt + 1)
        })
    }, retryDelay(attempt))
  }

  /** Keep asking for a home route whose lookup failed, while the same person is signed in. */
  function retryRoute(userId: string, startedIn: number, attempt: number) {
    if (attempt === 0) {
      if (routeRetryFor === startedIn) return
      routeRetryFor = startedIn
    }
    const done = () => {
      if (routeRetryFor === startedIn) routeRetryFor = -1
    }
    schedule(() => {
      if (startedIn !== generation || state.user?.id !== userId || !needsAnswer) return done()
      void ask().then((route) => {
        if (route === null) retryRoute(userId, startedIn, attempt + 1)
        else done()
      })
    }, retryDelay(attempt))
  }

  const same = (a: PagePlace | null | undefined, b: PagePlace | null) => a !== undefined && a?.role === b?.role && a?.organisation === b?.organisation

  /** `askedAt`: when the question went out. Without one it is not known to be the newer answer. */
  function placeAfter(place: PagePlace | null, askedAt: number | null): PagePlace | null | undefined {
    const known = state.confirmedPlace
    const newer = askedAt !== null && askedAt > placeHeardAt
    placeHeardAt = ++moment
    if (same(known, place)) return known
    // Nothing held: the first word. In doubt already: only an answer asked for since settles it.
    if (newer || (known === undefined && !inDoubt)) {
      inDoubt = false
      return place
    }
    inDoubt = true
    return undefined
  }

  function applyRoute(userId: string, resolved: ResolvedRoute, askedAt: number, seq: number) {
    answeredSeq = seq
    needsAnswer = false
    remember(userId, resolved)
    set({
      homeRoute: resolved.route,
      confirmedHomeRoute: resolved.route,
      displayRole: resolved.displayRole,
      institutionName: resolved.institutionName,
      menu: resolved.menu ?? null,
      confirmedMenu: resolved.menu ?? null,
      menuHeardAt: now(),
      confirmedPlace: placeAfter(resolved.place ?? null, askedAt),
      accountClosed: resolved.closed === true,
    })
  }

  /**
   * Somebody else who asked the server heard what this person is here: the
   * organisation guard, from my-membership, or a home page, from whose figures
   * it was sent. The same as the record: nothing
   * changes, and nobody is told. Different: the record is in doubt until
   * resolve-route, asked anew, settles it (reconfirmRoute), because this answer
   * says nothing about their menu and home.
   */
  function confirmPlace(userId: string, place: PagePlace | null): void {
    if (state.user?.id !== userId) return
    const next = placeAfter(place, null)
    if (next !== state.confirmedPlace) set({ confirmedPlace: next })
  }

  /**
   * Load the profile and home route for a signed-in user. Resolves to the home
   * route the SERVER gave (the learner home when it could not answer), so a
   * sign-in can redirect to the right place, or to null when someone else
   * signed in or out before the answer arrived (the caller must not redirect).
   *
   * Calls for a user that is already loading share one request. `force` waits
   * for that request and then asks again: use it after the person's role has
   * changed, when an answer already on its way may be out of date.
   */
  function loadUser(
    session: AuthSession,
    options: { fresh?: boolean; force?: boolean } = {}
  ): Promise<string | null> {
    const { user, accessToken } = session

    // A different person: whatever was loading for the previous one is void.
    // (Claimed first, so the check below never joins a load that is void.)
    if (identity !== user.id) {
      generation += 1
      identity = user.id
    }

    const load = currentLoad()
    if (load && load.userId === user.id) {
      if (!options.force) return load.promise
      const askedIn = generation
      const retry = () => (askedIn === generation ? loadUser(session, { fresh: true }) : null)
      return load.promise.then(retry, retry)
    }

    const newIdentity = state.user?.id !== user.id

    if (!newIdentity && !options.fresh && !options.force && state.userProfile && state.confirmedHomeRoute) {
      return Promise.resolve(state.confirmedHomeRoute)
    }

    const startedIn = generation
    const stillCurrent = () => startedIn === generation && state.user?.id === user.id

    if (newIdentity) {
      needsAnswer = false
      inDoubt = false
    }

    const run = (async (): Promise<string | null> => {
      const remembered = readRemembered(user.id)

      set({
        user,
        // Nothing of the previous person (or of the signed-out state) carries over.
        ...(newIdentity
          ? {
              userProfile: null,
              loading: true,
              displayRole: null,
              institutionName: null,
              menu: undefined,
              confirmedMenu: undefined,
              menuHeardAt: null,
              confirmedPlace: undefined,
              accountClosed: false,
              homeRoute: null,
              confirmedHomeRoute: null,
            }
          : {}),
        ...(newIdentity && remembered
          ? {
              homeRoute: remembered.route,
              displayRole: remembered.displayRole,
              institutionName: remembered.institutionName,
              menu: remembered.menu,
              menuHeardAt: remembered.at,
            }
          : {}),
      })

      // Both at once: neither needs the other's answer.
      const seq = (routeSeq += 1)
      lastAskAt = now()
      const askedAt = ++moment
      const routeRequest = deps.fetchRoute(accessToken).catch(() => null)
      const profile = await deps.fetchProfile(user.id).catch(() => null)
      if (!stillCurrent()) return null

      // The page can start its own work now; the home route follows.
      set({
        userProfile: profile && !sameProfile(profile, state.userProfile) ? profile : state.userProfile,
        loading: false,
      })
      if (!state.userProfile) retryProfile(user.id, startedIn, 0)

      const resolved = await routeRequest
      if (!stillCurrent()) return null

      if (resolved && isHomeRoute(resolved.route)) {
        // A question from after this one was answered meanwhile.
        if (seq < answeredSeq) return state.confirmedHomeRoute
        // Only an answer counts as a confirmation.
        confirmedAt = now()
        applyRoute(user.id, resolved, askedAt, seq)
        return resolved.route
      }

      // No answer from the server. Menus keep what was remembered; guards and
      // redirects fall back to the learner home, which everyone may open.
      // `confirmedAt` is left alone, so a guard about to redirect asks again
      // instead of trusting this fallback.
      const confirmed = state.confirmedHomeRoute ?? DEFAULT_HOME_ROUTE
      needsAnswer = true
      set({ homeRoute: state.homeRoute ?? DEFAULT_HOME_ROUTE, confirmedHomeRoute: confirmed })
      retryRoute(user.id, startedIn, 0)
      return confirmed
    })()

    inflight = { userId: user.id, generation: startedIn, promise: run }
    const clear = () => {
      if (inflight?.promise === run) inflight = null
    }
    run.then(clear, clear)
    return run
  }

  /**
   * Re-read the profile and home route of whoever is signed in. Call it after
   * anything that changes their role (accepting a staff invite, for example)
   * and before sending them to their new area. Resolves to null if the person
   * signed out or changed while it was running.
   */
  async function refresh(): Promise<string | null> {
    const startedIn = generation
    let session: AuthSession | null
    try {
      session = await deps.getSession()
    } catch {
      // The role may have changed and nobody could be asked: what is held is
      // no longer a confirmed answer.
      if (startedIn === generation && state.user) {
        needsAnswer = true
        retryRoute(state.user.id, startedIn, 0)
      }
      return null
    }
    if (startedIn !== generation || !session || session.user.id !== identity) return null
    return loadUser(session, { force: true })
  }

  /**
   * Ask the server again who this person is. Resolves to the confirmed home
   * route, or to null when the server could not answer or the person changed
   * meanwhile. Callers share one request; only the newest request's answer is
   * applied, so an old answer never replaces a newer one.
   */
  function ask(anew = false): Promise<string | null> {
    // One that has hung is not waited behind (a dropped connection): see STALLED_MS.
    if (!anew && asking && asking.generation === generation && now() - asking.at < STALLED_MS) return asking.promise
    if (!state.user) return Promise.resolve(null)

    const userId = state.user.id
    const startedIn = generation
    const seq = (routeSeq += 1)
    lastAskAt = now()

    const run = (async (): Promise<string | null> => {
      const session = await deps.getSession().catch(() => null)
      if (!session || session.user.id !== userId) return null
      const askedAt = ++moment

      // The profile is only read here when it is still missing. A profile that
      // is already loaded is never replaced by a background check: pages build
      // forms from it, and swapping it under someone who is typing (because an
      // unrelated field such as the chat language changed) would wipe their
      // edits. Like the live site before this change, a loaded profile changes
      // only on an explicit load or refresh().
      const [resolved, profile] = await Promise.all([
        deps.fetchRoute(session.accessToken).catch(() => null),
        state.userProfile ? Promise.resolve(null) : deps.fetchProfile(userId).catch(() => null),
      ])
      if (startedIn !== generation || state.user?.id !== userId) return null
      // A profile that finally loads is worth keeping whatever happened to the
      // route lookup beside it.
      if (profile && !state.userProfile) set({ userProfile: profile })
      if (seq !== routeSeq) return null
      if (!resolved || !isHomeRoute(resolved.route)) return null

      // Only an answer counts as a confirmation; a failed check does not.
      confirmedAt = now()
      applyRoute(userId, resolved, askedAt, seq)
      return resolved.route
    })()

    asking = { generation: startedIn, at: lastAskAt, promise: run }
    const clear = () => {
      if (asking?.promise === run) asking = null
    }
    run.then(clear, clear)
    return run
  }

  /**
   * Route guards call this when they mount: a role given or taken away
   * elsewhere is picked up on the next move between areas, without asking on
   * every page (at most once a minute).
   */
  function revalidateRoute(): void {
    if (!state.user || state.confirmedHomeRoute === null || currentLoad()) return
    // Without a profile no role guard can draw its page: ask again much sooner.
    const wait = state.userProfile && !needsAnswer ? REVALIDATE_AFTER_MS : MISSING_PROFILE_RETRY_MS
    if (now() - Math.max(confirmedAt, lastAskAt) < wait) return
    void ask()
  }

  /**
   * Route guards call this before they send someone to another area. The
   * confirmed route may be minutes old, and redirecting on an out-of-date one
   * bounces the person between areas (the server sends them straight back).
   * Resolves to null when the server could not answer: do not redirect then.
   */
  function verifyRoute(): Promise<string | null> {
    if (!state.user) return Promise.resolve(null)
    const load = currentLoad()
    if (load) return load.promise
    if (state.confirmedHomeRoute === null) return Promise.resolve(null)
    const checking = asking && asking.generation === generation
    if (!checking && !needsAnswer && now() - confirmedAt < VERIFY_AFTER_MS) {
      return Promise.resolve(state.confirmedHomeRoute)
    }
    return ask()
  }

  /**
   * Ask the server again whoever this person is now, however recent the last
   * answer: something else it said does not agree with that one. Always a
   * question of its own: one on its way may be as old as the one in doubt, or
   * may never be answered. Resolves to null when it could not answer, or when
   * somebody else is here by then. Whoever waits for it sets the limit.
   */
  const reconfirmRoute = (): Promise<string | null> => ask(true)

  function signedOut() {
    generation += 1
    identity = null
    needsAnswer = false
    inDoubt = false
    inflight = null
    if (state.user) forget(state.user.id)
    set(SIGNED_OUT)
  }

  async function init(attempt: number): Promise<void> {
    try {
      const startedIn = generation
      const session = await deps.getSession()
      // Someone signed in or out while the session was being read: that is
      // newer than what this read found.
      if (startedIn !== generation) return
      if (session) {
        await loadUser(session)
      } else if (!state.user && !currentLoad()) {
        set(SIGNED_OUT)
      }
    } catch (error) {
      // Supabase aborts the first session read when two tabs race for the lock.
      if (isAbort(error) && attempt < 3) {
        setTimeout(() => void init(attempt + 1), 500)
        return
      }
      console.error('Auth error:', error)
      set({ loading: false })
    }
  }

  /**
   * Called whenever a component starts listening, which is what a navigation
   * looks like from here. If something is still missing (the profile, a real
   * home route, or the session itself after a failed read), try again now
   * instead of waiting for a timer. Both paths are rate limited.
   */
  let lastSessionRecheckAt = 0
  function recover() {
    if (state.user) {
      if (!state.userProfile || needsAnswer) revalidateRoute()
      return
    }
    if (state.loading || currentLoad()) return
    if (now() - lastSessionRecheckAt < MISSING_PROFILE_RETRY_MS) return
    lastSessionRecheckAt = now()
    const startedIn = generation
    void deps
      .getSession()
      .catch(() => null)
      .then((session) => {
        if (!session || startedIn !== generation || state.user) return
        void loadUser(session)
      })
  }

  function start() {
    if (started) {
      recover()
      return
    }
    started = true

    deps.onAuthEvent((event, session) => {
      if (event === 'SIGNED_OUT') {
        signedOut()
        return
      }
      if (event === 'SIGNED_IN' && session) {
        const sameIdentity = identity === session.user.id
        // Supabase repeats SIGNED_IN when a tab regains focus. Nothing changed.
        if (sameIdentity && state.user?.id === session.user.id && (state.userProfile || currentLoad())) return

        // Claim the identity NOW, not when the deferred load runs: a second
        // announcement, a sign-out or a late session read in between must see
        // that this one happened and is newer.
        if (!sameIdentity) {
          generation += 1
          identity = session.user.id
        }
        const announcedIn = generation
        // Supabase must not be called from inside its own auth callback.
        defer(() => {
          if (announcedIn !== generation) return
          void loadUser(session)
        })
      }
    })

    void init(0)
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      start()
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: (): AuthSnapshot => state,
    /** What the server renders: nobody is known yet. */
    getServerSnapshot: (): AuthSnapshot => INITIAL,
    loadUser,
    refresh,
    revalidateRoute,
    verifyRoute,
    reconfirmRoute,
    confirmPlace,
    signedOut,
  }
}

export type AuthStore = ReturnType<typeof createAuthStore>
