'use client'
import { usePathname } from 'next/navigation'
import { useEffect, useRef } from 'react'
import { getAs, here } from '@/adaptive/ask'
import { onlyTheirs, type Heard, type HomePath } from '@/adaptive/belongs'
import type { Home } from '@/adaptive/home'
import { useOldPage } from '@/adaptive/old-page'
import { useAuth } from '@/hooks/useAuth'
import type { Answer } from '@/lib/ask-server'

/**
 * The page's figures, asked for while the guard is still finding out whether
 * this page is theirs. Asking decides nothing: /api/home answers from the token
 * alone, and what it says is held against what the server has confirmed by the
 * time it is shown (belongs.ts).
 */
const GOOD_FOR_MS = 15_000
/**
 * A menu heard of longer ago than this says nothing about now: the switch is
 * turned everywhere within half a minute, so that is how long it is believed.
 * In practice: somebody who has just signed in.
 */
export const BELIEVED_FOR_MS = 30_000
let early: { userId: string; path: string; at: number; answer: Promise<Answer<Home>> } | null = null

export function startHome(userId: string): void {
  const path = here()
  early = { userId, path, at: Date.now(), answer: getAs<Home>(userId, path) }
}

/** The answer that is on its way, once, for the same person and the same page; or else a new one. */
async function firstAnswer(userId: string): Promise<Answer<Home>> {
  const path = here()
  const started = early
  early = null
  if (started && started.userId === userId && started.path === path && Date.now() - started.at < GOOD_FOR_MS) {
    const answer = await started.answer
    if (answer.kind === 'ok') return answer
  }
  return getAs<Home>(userId, path)
}

/** For a page that opens. */
export const askHome = (userId: string, at: HomePath): Promise<Heard> => onlyTheirs(userId, at, () => firstAnswer(userId))

const HOMES = ['/dashboard', '/institution/dashboard']

/** Beside the guard, in the layouts of both homes. Where the switch is off, or was turned off since, nothing more is asked. */
export default function HomeHeadStart() {
  const { user, menu, confirmedMenu, menuHeardAt } = useAuth()
  const wentBack = useOldPage(user?.id)
  const pathname = usePathname()
  const started = useRef<string | null>(null)
  const wanted = user && menu && !wentBack && HOMES.includes(pathname ?? '') ? user.id : null
  const confirmed = !!confirmedMenu
  useEffect(() => {
    if (!wanted || started.current === wanted) return
    if (!confirmed && !(menuHeardAt !== null && Date.now() - menuHeardAt < BELIEVED_FOR_MS)) return
    started.current = wanted
    startHome(wanted)
  }, [wanted, confirmed, menuHeardAt])
  return null
}
