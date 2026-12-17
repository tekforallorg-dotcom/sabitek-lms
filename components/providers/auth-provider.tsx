'use client'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { User } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import { useRouter, usePathname } from 'next/navigation'

interface AuthContextType {
  user: User | null
  loading: boolean
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  signOut: async () => {},
})

export const useAuthContext = () => useContext(AuthContext)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUserState] = useState<User | null>(null)
  // Supabase announces the same session several times while a page loads
  // (the stored session, the initial event, a token refresh), each time with a
  // new user object. Pages that load their data "when the user changes" then
  // loaded it once per announcement: the lesson page asked for the same lesson
  // three times. Keep the object we already have while it is the same person.
  const setUser = useCallback((next: User | null) => {
    setUserState((current) => (current && next && current.id === next.id ? current : next))
  }, [])
  const [loading, setLoading] = useState(true)
  const router = useRouter()
  const pathname = usePathname()

  useEffect(() => {
    // Check active session
    const initializeAuth = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession()
        setUser(session?.user ?? null)
        setLoading(false)
      } catch (error) {
        console.error('Error getting session:', error)
        setLoading(false)
      }
    }

    initializeAuth()

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, session) => {
        console.log('Auth event:', event)
        setUser(session?.user ?? null)
        setLoading(false)

        // Handle sign out
        if (event === 'SIGNED_OUT') {
          router.push('/')
        }
        // Handle sign in
        else if (event === 'SIGNED_IN' && pathname?.startsWith('/auth/')) {
          // Don't auto-redirect from reset-password page - user needs to update password first
          if (pathname === '/auth/reset-password') {
            console.log('Auth event: SIGNED_IN on reset-password page, skipping auto-redirect')
            return
          }

          // Get user role and redirect accordingly
          if (session?.user) {
            const { data: profile } = await supabase
              .from('users')
              .select('role')
              .eq('id', session.user.id)
              .single()

            if (profile?.role === 'instructor') {
              router.push('/instructor')
            } else {
              router.push('/dashboard')
            }
          }
        }
      }
    )

    return () => {
      subscription.unsubscribe()
    }
  }, [router, pathname, setUser])

  const signOut = async () => {
    await supabase.auth.signOut()
    router.push('/')
  }

  return (
    <AuthContext.Provider value={{ user, loading, signOut }}>
      {children}
    </AuthContext.Provider>
  )
}