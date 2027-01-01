'use client'
import { useEffect, useState } from 'react'
import { useOldPage } from '@/adaptive/old-page'
import { useAuth } from '@/hooks/useAuth'

/** Nobody is kept waiting longer than this to hear which page is theirs. */
export const PATIENCE_MS = 3_000

/**
 * Which pages this person has: what the server said on this visit, or what they
 * chose. What the browser remembers from last time may be from before the switch
 * was turned, so it is never more than "perhaps": the server did not answer in
 * time, and a page that can ask it in another way may. Any other page is the old one.
 */
export function useWhichPage(): 'waiting' | 'new' | 'perhaps' | 'old' {
  const { user, menu, confirmedMenu } = useAuth()
  const wentBack = useOldPage(user?.id)
  const [late, setLate] = useState(false)
  const waiting = confirmedMenu === undefined

  useEffect(() => {
    if (!waiting) return
    const wait = setTimeout(() => setLate(true), PATIENCE_MS)
    return () => clearTimeout(wait)
  }, [waiting])

  if (wentBack) return 'old'
  if (waiting && !late) return 'waiting'
  if (waiting) return menu ? 'perhaps' : 'old'
  return confirmedMenu ? 'new' : 'old'
}
