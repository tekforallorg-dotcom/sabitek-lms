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

export interface ResolvedRoute {
  route: string
  displayRole: string | null
  institutionName: string | null
}

export interface AuthSnapshot {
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
  now?: () => number
}

/** Where someone with no special role belongs. */
export const DEFAULT_HOME_ROUTE = '/dashboard'

/** Every route /api/auth/resolve-route can answer. Nothing else is remembered. */
export const HOME_ROUTES = [
  '/dashboard',
  '/admin',
  '/institution/dashboard',
  '/institution/reports',
  '/instructor',
] as const

const isHomeRoute = (value: unknown): value is string =>
  typeof value === 'string' && (HOME_ROUTES as readonly string[]).includes(value)

/** A guard asks for a fresh home route at most this often. */
const REVALIDATE_AFTER_MS = 60_000

const INITIAL: AuthSnapshot = {
  user: null,
  userProfile: null,
  loading: true,
  displayRole: null,
  institutionName: null,
  homeRoute: null,
  confirmedHomeRoute: null,
}

const SIGNED_OUT: AuthSnapshot = {
  user: null,
  userProfile: null,
  loading: false,
  displayRole: null,
  institutionName: null,
  homeRoute: DEFAULT_HOME_ROUTE,
  confirmedHomeRoute: DEFAULT_HOME_ROUTE,
}

const cacheKey = (userId: string) => `sabitek-home:${userId}`

function isAbort(error: unknown): boolean {
  return typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError'
}

export function createAuthStore(deps: AuthStoreDeps) {
  let state: AuthSnapshot = INITIAL
  const listeners = new Set<() => void>()
  let started = false
  let inflight: { userId: string; promise: Promise<string | null> } | null = null
  // Bumped whenever the person changes (sign-out, or a different person signs
  // in), so answers still on their way for the previous person are dropped.
  let generation = 0
  let confirmedAt = 0

  const defer = deps.defer ?? ((fn: () => void) => void setTimeout(fn, 0))
  const now = deps.now ?? (() => Date.now())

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

  function readRemembered(userId: string): ResolvedRoute | null {
    try {
      const raw = storage()?.getItem(cacheKey(userId))
      if (!raw) return null
      const parsed = JSON.parse(raw) as Partial<ResolvedRoute>
      if (!isHomeRoute(parsed.route)) return null
      return {
        route: parsed.route,
        displayRole: typeof parsed.displayRole === 'string' ? parsed.displayRole : null,
        institutionName: typeof parsed.institutionName === 'string' ? parsed.institutionName : null,
      }
    } catch {
      return null
    }
  }

  function remember(userId: string, resolved: ResolvedRoute) {
    try {
      storage()?.setItem(cacheKey(userId), JSON.stringify(resolved))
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

  function applyRoute(userId: string, resolved: ResolvedRoute) {
    remember(userId, resolved)
    set({
      homeRoute: resolved.route,
      confirmedHomeRoute: resolved.route,
      displayRole: resolved.displayRole,
      institutionName: resolved.institutionName,
    })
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

    if (inflight && inflight.userId === user.id) {
      if (!options.force) return inflight.promise
      const retry = () => loadUser(session, { fresh: true })
      return inflight.promise.then(retry, retry)
    }

    const newIdentity = state.user?.id !== user.id

    if (!newIdentity && !options.fresh && !options.force && state.userProfile && state.confirmedHomeRoute) {
      return Promise.resolve(state.confirmedHomeRoute)
    }

    // A different person: whatever was loading for the previous one is void.
    if (newIdentity) generation += 1
    const startedIn = generation
    const stillCurrent = () => startedIn === generation && state.user?.id === user.id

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
              homeRoute: null,
              confirmedHomeRoute: null,
            }
          : {}),
        ...(newIdentity && remembered
          ? {
              homeRoute: remembered.route,
              displayRole: remembered.displayRole,
              institutionName: remembered.institutionName,
            }
          : {}),
      })

      // Both at once: neither needs the other's answer.
      const routeRequest = deps.fetchRoute(accessToken).catch(() => null)
      const profile = await deps.fetchProfile(user.id).catch(() => null)
      if (!stillCurrent()) return null

      // The page can start its own work now; the home route follows.
      set({ userProfile: profile ?? state.userProfile, loading: false })

      const resolved = await routeRequest
      if (!stillCurrent()) return null

      confirmedAt = now()

      if (resolved && isHomeRoute(resolved.route)) {
        applyRoute(user.id, resolved)
        return resolved.route
      }

      // No answer from the server. Menus keep what was remembered; guards and
      // redirects fall back to the learner home, which everyone may open.
      const confirmed = state.confirmedHomeRoute ?? DEFAULT_HOME_ROUTE
      set({ homeRoute: state.homeRoute ?? DEFAULT_HOME_ROUTE, confirmedHomeRoute: confirmed })
      return confirmed
    })()

    inflight = { userId: user.id, promise: run }
    const clear = () => {
      if (inflight?.promise === run) inflight = null
    }
    run.then(clear, clear)
    return run
  }

  /**
   * Re-read the profile and home route of whoever is signed in. Call it after
   * anything that changes their role (accepting a staff invite, for example)
   * and before sending them to their new area.
   */
  async function refresh(): Promise<string | null> {
    const session = await deps.getSession().catch(() => null)
    if (!session) return null
    return loadUser(session, { force: true })
  }

  /**
   * Ask the server for the home route again if the last answer is more than a
   * minute old. Route guards call this when they mount, so a role given or
   * taken away elsewhere is picked up on the next move between areas without
   * asking on every page.
   */
  function revalidateRoute(): void {
    if (!state.user || inflight || state.confirmedHomeRoute === null) return
    if (now() - confirmedAt < REVALIDATE_AFTER_MS) return

    const userId = state.user.id
    const startedIn = generation
    confirmedAt = now()

    void (async () => {
      const session = await deps.getSession().catch(() => null)
      if (!session || session.user.id !== userId) return
      const resolved = await deps.fetchRoute(session.accessToken).catch(() => null)
      if (startedIn !== generation || state.user?.id !== userId) return
      if (!resolved || !isHomeRoute(resolved.route)) return
      applyRoute(userId, resolved)
    })()
  }

  function signedOut() {
    generation += 1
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
      } else if (!state.user && !inflight) {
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

  function start() {
    if (started) return
    started = true

    deps.onAuthEvent((event, session) => {
      if (event === 'SIGNED_OUT') {
        signedOut()
        return
      }
      if (event === 'SIGNED_IN' && session) {
        // Supabase repeats SIGNED_IN when a tab regains focus. Nothing changed.
        if (state.user?.id === session.user.id && (state.userProfile || inflight)) return
        // Supabase must not be called from inside its own auth callback, so
        // the load is deferred. If the person signs out (or someone else signs
        // in) before it runs, it must not bring this session back.
        const announcedIn = generation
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
    signedOut,
  }
}

export type AuthStore = ReturnType<typeof createAuthStore>
