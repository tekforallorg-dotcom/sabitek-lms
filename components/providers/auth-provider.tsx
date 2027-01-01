'use client'
import { createContext, useContext, useEffect, useState } from 'react'
import { User } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import { enter } from '@/lib/enter'
import { hasLeft, leave } from '@/lib/leave'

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
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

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
      (event, session) => {
        setUser(session?.user ?? null)
        setLoading(false)

        // An old session that has run out is announced like this too, on any
        // page. The front page and the sign-in pages are right where they are.
        const here = window.location.pathname
        // Signed out on this page: whoever did it goes where they are sent.
        if (event === 'SIGNED_OUT' && !hasLeft() && here !== '/' && !here.startsWith('/auth/')) enter('/')
        // Signing in is followed by whoever did it (useAuth, the callback page):
        // they know where the person was going.
      }
    )

    return () => {
      subscription.unsubscribe()
    }
  }, [])

  const signOut = async () => {
    // This computer only: whoever left it signed in keeps their own phone.
    await leave(() => supabase.auth.signOut({ scope: 'local' }))
    enter('/')
  }

  return (
    <AuthContext.Provider value={{ user, loading, signOut }}>
      {children}
    </AuthContext.Provider>
  )
}