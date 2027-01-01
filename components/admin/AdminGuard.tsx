'use client'
import { useEffect } from 'react'
import { useAdminAuth } from '@/hooks/useAdminAuth'
import { revalidateHomeRoute, useAuth } from '@/hooks/useAuth'
import GuardWait from '@/components/auth/GuardWait'

/**
 * Layout-level admin guard: every /admin route is protected here once,
 * instead of each page opting into useAdminAuth individually (previously
 * applications, billing, and the sabiquiz pages had no guard at all).
 * useAdminAuth redirects non-admins; we render nothing until it settles.
 */
export default function AdminGuard({ children }: { children: React.ReactNode }) {
  const { isAdmin, loading, stuck } = useAdminAuth()
  const { user, refresh } = useAuth()
  const person = user?.id

  // The profile is kept for as long as the tab is open. Coming into the admin
  // area it is read again: the account may have been suspended, or let back in.
  useEffect(() => {
    if (person) void refresh()
  }, [person, refresh])

  // And when they come back to a page that stood open, at most once a minute.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') revalidateHomeRoute()
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [])

  if (loading || !isAdmin) {
    return (
      <GuardWait text="Loading admin..." stuck={stuck} />
    )
  }

  return <>{children}</>
}
