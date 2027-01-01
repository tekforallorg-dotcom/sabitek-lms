'use client'
import { useEffect, useState } from 'react'
import { useOldPage } from '@/adaptive/old-page'
import { useAuth } from '@/hooks/useAuth'

/** Nobody is kept waiting longer than this to hear which page is theirs. */
export const PATIENCE_MS = 3_000

/**
 * Which pages this person has: what the server said on this visit, or what they
 * chose. What the browser remembers from last time may be from before the switch
 * was turned, so it only counts when the server does not answer in time, and a
 * new page then still asks the server before it is drawn.
 */
export function useWhichPage(): 'waiting' | 'new' | 'old' {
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
  return (waiting ? menu : confirmedMenu) ? 'new' : 'old'
}
