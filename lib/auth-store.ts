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
 *     at once, then replaced by the server's answer when it arrives.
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
  /** null until the first answer (remembered or from the server) is in. */
  homeRoute: string | null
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
}

/** Where someone with no special role belongs. */
export const DEFAULT_HOME_ROUTE = '/dashboard'

const INITIAL: AuthSnapshot = {
  user: null,
  userProfile: null,
  loading: true,
  displayRole: null,
  institutionName: null,
  homeRoute: null,
}

const SIGNED_OUT: AuthSnapshot = {
  user: null,
  userProfile: null,
  loading: false,
  displayRole: null,
  institutionName: null,
  homeRoute: DEFAULT_HOME_ROUTE,
}

const cacheKey = (userId: string) => `sabitek-home:${userId}`

function isAbort(error: unknown): boolean {
  return typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError'
}

export function createAuthStore(deps: AuthStoreDeps) {
  let state: AuthSnapshot = INITIAL
  const listeners = new Set<() => void>()
  let started = false
  let inflight: { userId: string; promise: Promise<string> } | null = null
  // Bumped on sign-out so answers that arrive afterwards are dropped.
  let generation = 0

  const defer = deps.defer ?? ((fn: () => void) => void setTimeout(fn, 0))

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
      if (typeof parsed.route !== 'string' || !parsed.route.startsWith('/')) return null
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

  /**
   * Load the profile and home route for a signed-in user. Resolves to the home
   * route the SERVER gave (or the best fallback when it could not answer), so
   * a sign-in can redirect to the right place. Calls for a user that is already
   * loading share one request.
   */
  function loadUser(session: AuthSession, options: { fresh?: boolean } = {}): Promise<string> {
    const { user, accessToken } = session

    if (inflight && inflight.userId === user.id) return inflight.promise

    if (!options.fresh && state.user?.id === user.id && state.userProfile && state.homeRoute) {
      return Promise.resolve(state.homeRoute)
    }

    const startedIn = generation

    const run = (async (): Promise<string> => {
      const remembered = readRemembered(user.id)
      const switchingUser = state.user !== null && state.user.id !== user.id

      set({
        user,
        ...(switchingUser
          ? { userProfile: null, loading: true, displayRole: null, institutionName: null, homeRoute: null }
          : {}),
        ...(remembered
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
      if (startedIn !== generation) return DEFAULT_HOME_ROUTE

      // The page can start its own work now; the home route follows.
      set({ userProfile: profile, loading: false })

      const resolved = await routeRequest
      if (startedIn !== generation) return DEFAULT_HOME_ROUTE

      if (resolved) {
        remember(user.id, resolved)
        set({
          homeRoute: resolved.route,
          displayRole: resolved.displayRole,
          institutionName: resolved.institutionName,
        })
        return resolved.route
      }

      // No answer from the server: keep what was remembered, else the default.
      const fallback = state.homeRoute ?? DEFAULT_HOME_ROUTE
      set({ homeRoute: fallback })
      return fallback
    })()

    inflight = { userId: user.id, promise: run }
    const clear = () => {
      if (inflight?.promise === run) inflight = null
    }
    run.then(clear, clear)
    return run
  }

  function signedOut() {
    generation += 1
    inflight = null
    if (state.user) forget(state.user.id)
    set(SIGNED_OUT)
  }

  async function init(attempt: number): Promise<void> {
    try {
      const session = await deps.getSession()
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
        if (state.user?.id === session.user.id && state.userProfile) return
        // Supabase must not be called from inside its own auth callback.
        defer(() => void loadUser(session))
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
    signedOut,
  }
}

export type AuthStore = ReturnType<typeof createAuthStore>
