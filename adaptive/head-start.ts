'use client'
import { usePathname } from 'next/navigation'
import { useEffect } from 'react'
import { getAs, here } from '@/adaptive/ask'
import type { Home } from '@/adaptive/home'
import { useOldPage } from '@/adaptive/old-page'
import { useAuth } from '@/hooks/useAuth'
import type { Answer } from '@/lib/ask-server'

/**
 * The page's figures, asked for while the guard is still finding out whether
 * this page is theirs. Asking decides nothing: /api/home answers from the token
 * alone, with the page of whoever that is or with word that theirs is the old
 * one, and what it says is drawn only after the guard has let them in and the
 * server has said, on this visit, that they have the new page.
 */
const GOOD_FOR_MS = 15_000
let early: { userId: string; path: string; at: number; answer: Promise<Answer<Home>> } | null = null

export function startHome(userId: string): void {
  const path = here()
  early = { userId, path, at: Date.now(), answer: getAs<Home>(userId, path) }
}

/** The answer that is on its way, once, for the same person and the same page; or else a new one. */
export async function askHome(userId: string): Promise<Answer<Home>> {
  const path = here()
  const started = early
  early = null
  if (started && started.userId === userId && started.path === path && Date.now() - started.at < GOOD_FOR_MS) {
    const answer = await started.answer
    if (answer.kind === 'ok') return answer
  }
  return getAs<Home>(userId, path)
}

const HOMES = ['/dashboard', '/institution/dashboard']

/**
 * Beside the guard, in the layouts of both homes. Only for somebody who had the
 * new page when this tab last heard from the server (signing in is enough), so
 * where the switch is off there is still not one request more.
 */
export default function HomeHeadStart() {
  const { user, menu } = useAuth()
  const wentBack = useOldPage(user?.id)
  const pathname = usePathname()
  const wanted = user && menu && !wentBack && HOMES.includes(pathname ?? '') ? user.id : null
  useEffect(() => {
    if (wanted) startHome(wanted)
  }, [wanted])
  return null
}
