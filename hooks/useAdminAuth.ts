'use client'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth, verifyHomeRoute } from '@/hooks/useAuth'
import { arrived, CLOSED_PAGE, sendHome } from '@/lib/enter'
import { isPlatformAdmin } from '@/lib/route-access'
import type { UserProfile } from '@/types'

interface AdminAuthReturn {
  isAdmin: boolean
  loading: boolean
  /** Not let in, and nowhere else to send them: say so. */
  stuck: boolean
  userProfile: UserProfile | null
}

/**
 * Who may use the admin pages, from the same profile and the same rule as the
 * rest of the site. It used to read the profile again and apply a rule of its
 * own: an admin it turned away was sent to /dashboard, which sent them straight
 * back here, without end.
 */
export function useAdminAuth(): AdminAuthReturn {
  const { user, userProfile, loading, accountClosed, confirmedHomeRoute } = useAuth()
  const [stuckFor, setStuckFor] = useState<string | null>(null)
  const router = useRouter()
  const isAdmin = isPlatformAdmin(userProfile) && !accountClosed

  useEffect(() => {
    if (loading) return
    if (!user) {
      router.replace('/auth/login')
      return
    }
    // Closed while they were here: seen out as everybody else is.
    if (accountClosed) {
      if (!sendHome(CLOSED_PAGE)) setStuckFor(user.id)
      return
    }
    // The profile is asked for until it comes (lib/auth-store.ts).
    if (!userProfile) return
    if (isAdmin) return arrived()
    if (confirmedHomeRoute === null) return

    let gone = false
    verifyHomeRoute().then((home) => {
      if (gone) return
      if (home === null || home === '/admin' || !sendHome(home)) setStuckFor(user.id)
    })
    return () => {
      gone = true
    }
  }, [user, userProfile, loading, isAdmin, accountClosed, confirmedHomeRoute, router])

  return {
    isAdmin,
    loading: loading || !userProfile,
    stuck: !isAdmin && stuckFor !== null && stuckFor === user?.id,
    userProfile,
  }
}
