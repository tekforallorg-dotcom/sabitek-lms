'use client'
import { useState, useSyncExternalStore } from 'react'
import { User } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import { useRouter } from 'next/navigation'
import { UserProfile } from '@/types'
import { takeReturnPath } from '@/lib/post-auth-redirect'
import { createAuthStore, DEFAULT_HOME_ROUTE, type ResolvedRoute } from '@/lib/auth-store'

interface AuthReturn {
  user: User | null
  userProfile: UserProfile | null
  loading: boolean
  routeResolving: boolean
  displayRole: string | null
  institutionName: string | null
  homeRoute: string | null
  signIn: (email: string, password: string) => Promise<{ error: any }>
  signUp: (email: string, password: string, fullName: string, role: string, inviteToken?: string | null) => Promise<{ error: any; needsVerification?: boolean }>
  signOut: () => Promise<void>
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
      if (event !== 'SIGNED_IN' && event !== 'SIGNED_OUT') return
      handler(event, session?.user ? { user: session.user, accessToken: session.access_token } : null)
    })
  },
  storage: () => (typeof window === 'undefined' ? null : window.sessionStorage),
})

export function useAuth(): AuthReturn {
  const auth = useSyncExternalStore(authStore.subscribe, authStore.getSnapshot, authStore.getServerSnapshot)
  // True while THIS caller's sign-in, sign-up or sign-out is running.
  const [busy, setBusy] = useState(false)
  const [routeResolving, setRouteResolving] = useState(false)
  const router = useRouter()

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
        // Go back to the page that asked for sign-in, if there was one.
        router.push(takeReturnPath() ?? route)
        // Keep routeResolving true — the page navigation will unmount this
        // so we don't need to set it false. If push fails, fall through.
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
        // Go back to the page that asked for sign-in, if there was one.
        router.push(takeReturnPath() ?? route)
      }

      setBusy(false)
      return { error: null, needsVerification: false }
    } catch (error) {
      setBusy(false)
      return { error }
    }
  }

  const signOut = async () => {
    try {
      setBusy(true)
      await supabase.auth.signOut()
      authStore.signedOut()
      setRouteResolving(false)
      router.push('/')
      setBusy(false)
    } catch (error) {
      console.error('Error signing out:', error)
      setBusy(false)
    }
  }

  return {
    user: auth.user,
    userProfile: auth.userProfile,
    loading: auth.loading || busy,
    routeResolving,
    displayRole: auth.displayRole,
    institutionName: auth.institutionName,
    homeRoute: auth.homeRoute,
    signIn,
    signUp,
    signOut,
  }
}
