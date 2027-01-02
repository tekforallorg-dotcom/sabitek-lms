'use client'
import { useState, useSyncExternalStore } from 'react'
import { User } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import { UserProfile } from '@/types'
import { RETURN_KEY, takeReturnPath } from '@/lib/post-auth-redirect'
import { enter } from '@/lib/enter'
import { arrive, hasLeft, leave } from '@/lib/leave'
import { createAuthStore, DEFAULT_HOME_ROUTE, type MenuItem, type PagePlace, type ResolvedRoute } from '@/lib/auth-store'

interface AuthReturn {
  user: User | null
  userProfile: UserProfile | null
  loading: boolean
  routeResolving: boolean
  displayRole: string | null
  institutionName: string | null
  /** Their own menu, where the new pages are on; null: the usual one; undefined: not known yet. */
  menu: MenuItem[] | null | undefined
  /** The server's answer on this visit: choose a page by this one, not by menu. */
  confirmedMenu: MenuItem[] | null | undefined
  /** When the server last said which menu is theirs. */
  menuHeardAt: number | null
  /** In which role and organisation they are here, as the server last confirmed it. undefined: not known, or in doubt. */
  confirmedPlace: PagePlace | null | undefined
  /** Suspended or closed since they signed in. */
  accountClosed: boolean
  /** Best guess, for menus: shown at once from the last visit. */
  homeRoute: string | null
  /** The server's answer for this page load. Redirect on this one, not on homeRoute. */
  confirmedHomeRoute: string | null
  /** Re-read the profile and home route after the person's role has changed. */
  refresh: () => Promise<string | null>
  /** `stayed`: no error, and nowhere to go either: somebody signed out in another tab meanwhile. */
  signIn: (email: string, password: string) => Promise<{ error: any; stayed?: boolean }>
  signUp: (email: string, password: string, fullName: string, role: string, inviteToken?: string | null) => Promise<{ error: any; needsVerification?: boolean }>
  /** Goes to the front page, or to `next`: a path on this site. */
  signOut: (next?: string) => Promise<void>
}

async function fetchProfile(userId: string): Promise<UserProfile | null> {
  try {
    const { data, error } = await supabase
      .from('users')
      .select('*')
      .eq('id', userId)
      .single()

    if (!error && data) return data as UserProfile
  } catch (error) {
    console.error('Error fetching user profile:', error)
  }
  return null
}

/**
 * Ask the server for the correct home route and display role.
 * Server uses service role (bypasses RLS on institution_members).
 */
async function fetchRoute(accessToken: string): Promise<ResolvedRoute | null> {
  try {
    const res = await fetch('/api/auth/resolve-route', {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    if (!res.ok) return null

    const json = await res.json()
    const payload = json.data || json
    return {
      route: payload.route || DEFAULT_HOME_ROUTE,
      displayRole: payload.display_role ?? null,
      institutionName: payload.institution_name ?? null,
      menu: payload.menu ?? null,
      place: payload.place ?? null,
      closed: payload.closed === true,
    }
  } catch (err) {
    console.error('Error resolving post-login route:', err)
    return null
  }
}

// One store for the whole tab: every useAuth() caller reads the same state, so
// the profile and the home route are fetched once per page load, not once per
// component (see lib/auth-store.ts).
const authStore = createAuthStore({
  async getSession() {
    const { data: { session } } = await supabase.auth.getSession()
    return session?.user ? { user: session.user, accessToken: session.access_token } : null
  },
  fetchProfile,
  fetchRoute,
  onAuthEvent(handler) {
    supabase.auth.onAuthStateChange((event, session) => {
      // A refreshed token after a failed session read is how a session comes
      // back: treat it as a sign-in. (For someone already loaded it is a no-op.)
      if (event === 'TOKEN_REFRESHED') {
        if (session?.user) handler('SIGNED_IN', { user: session.user, accessToken: session.access_token })
        return
      }
      if (event !== 'SIGNED_IN' && event !== 'SIGNED_OUT') return
      handler(event, session?.user ? { user: session.user, accessToken: session.access_token } : null)
    })
  },
  storage: () => (typeof window === 'undefined' ? null : window.sessionStorage),
})

/**
 * Tell `listener` who is signed in, now and at every change, for as long as the
 * tab is open. For data kept outside React: a page that unmounts at sign-out
 * hears of it too late, or not at all.
 */
export function watchPerson(listener: (userId: string | null) => void) {
  const tell = () => listener(authStore.getSnapshot().user?.id ?? null)
  authStore.subscribe(tell)
  tell()
}

if (typeof window !== 'undefined') {
  // Before anything else that follows the person: they start with a clean browser.
  watchPerson((userId) => {
    if (userId) arrive(userId, RETURN_KEY)
  })
  // "Back" can bring a page out of the browser's memory as it was left, with
  // the last person's work on it. It is loaded afresh when they are gone.
  window.addEventListener('pageshow', async (event) => {
    if (!event.persisted) return
    const { data: { session } } = await supabase.auth.getSession()
    if (hasLeft() || (session?.user.id ?? null) !== (authStore.getSnapshot().user?.id ?? null)) window.location.reload()
  })
}

/**
 * Ask the server for the home route again if the last answer is over a minute
 * old. Route guards call this when they mount.
 */
export const revalidateHomeRoute = () => authStore.revalidateRoute()

/**
 * Ask the server where this person belongs before redirecting them. Resolves
 * to null when the server could not answer: do not redirect in that case.
 */
export const verifyHomeRoute = () => authStore.verifyRoute()

/** Ask the server again who this person is now, because two of its answers do not agree. null: it could not say. */
export const reconfirmHomeRoute = () => authStore.reconfirmRoute()

/** What the server has confirmed by now about the person who is here. Read at the moment it is needed, not as a page was drawn. */
export function confirmedNow(): { userId: string | null; route: string | null; place: PagePlace | null | undefined; newPage: boolean; closed: boolean } {
  const { user, confirmedHomeRoute, confirmedPlace, confirmedMenu, accountClosed } = authStore.getSnapshot()
  return { userId: user?.id ?? null, route: confirmedHomeRoute, place: confirmedPlace, newPage: !!confirmedMenu, closed: accountClosed }
}

/** What the server just told somebody else about the person who is here: the organisation guard, or a home page by its figures. */
export const confirmPlace = (userId: string, place: PagePlace | null) => authStore.confirmPlace(userId, place)

export function useAuth(): AuthReturn {
  const auth = useSyncExternalStore(authStore.subscribe, authStore.getSnapshot, authStore.getServerSnapshot)
  // True while THIS caller's sign-in, sign-up or sign-out is running.
  const [busy, setBusy] = useState(false)
  const [routeResolving, setRouteResolving] = useState(false)

  const signIn = async (email: string, password: string) => {
    try {
      setBusy(true)
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      })

      if (error) {
        setBusy(false)
        return { error }
      }

      if (data.user && data.session) {
        setRouteResolving(true)
        const route = await authStore.loadUser(
          { user: data.user, accessToken: data.session.access_token },
          { fresh: true }
        )
        // null: someone else signed in or out meanwhile, so this redirect is void.
        if (route === null) {
          setRouteResolving(false)
          setBusy(false)
          return { error: null, stayed: true }
        }
        // Go back to the page that asked for sign-in, if there was one.
        enter(takeReturnPath() ?? route)
        // Keep routeResolving true: the page is being left.
      }

      setBusy(false)
      return { error: null }
    } catch (error) {
      setBusy(false)
      return { error }
    }
  }

  const signUp = async (
    email: string,
    password: string,
    fullName: string,
    role: string,
    inviteToken?: string | null
  ) => {
    try {
      setBusy(true)
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            full_name: fullName,
            role: role,
            // While sign-up is invite-only the database checks this token
            // before it will create the account (see enforce_signup_gate).
            ...(inviteToken ? { invite_token: inviteToken } : {}),
          },
          emailRedirectTo: `${window.location.origin}/auth/callback`,
        }
      })

      if (error) {
        setBusy(false)
        return { error }
      }

      const needsVerification = data.user && !data.session

      if (needsVerification) {
        setBusy(false)
        return { error: null, needsVerification: true }
      }

      if (data.user && data.session) {
        setRouteResolving(true)
        const route = await authStore.loadUser(
          { user: data.user, accessToken: data.session.access_token },
          { fresh: true }
        )
        // null: someone else signed in or out meanwhile, so this redirect is void.
        if (route === null) {
          setRouteResolving(false)
          setBusy(false)
          return { error: null }
        }
        // Go back to the page that asked for sign-in, if there was one.
        enter(takeReturnPath() ?? route)
      }

      setBusy(false)
      return { error: null, needsVerification: false }
    } catch (error) {
      setBusy(false)
      return { error }
    }
  }

  const signOut = async (next = '/') => {
    setBusy(true)
    // This computer only: whoever left it signed in keeps their own phone.
    await leave(() => supabase.auth.signOut({ scope: 'local' }))
    authStore.signedOut()
    setRouteResolving(false)
    enter(next)
    setBusy(false)
  }

  return {
    user: auth.user,
    userProfile: auth.userProfile,
    loading: auth.loading || busy,
    routeResolving,
    displayRole: auth.displayRole,
    institutionName: auth.institutionName,
    menu: auth.menu,
    confirmedMenu: auth.confirmedMenu,
    menuHeardAt: auth.menuHeardAt,
    confirmedPlace: auth.confirmedPlace,
    accountClosed: auth.accountClosed,
    homeRoute: auth.homeRoute,
    confirmedHomeRoute: auth.confirmedHomeRoute,
    refresh: authStore.refresh,
    signIn,
    signUp,
    signOut,
  }
}
