'use client'
import { useSyncExternalStore } from 'react'

/**
 * Whoever went back to the old page on this browser has the old page and the old
 * menu until they say otherwise. Kept in the browser: it has to work when
 * nothing else does.
 */
const key = (userId: string) => `sabitek-old-home:${userId}`
const watching = new Set<() => void>()
/** For a browser that keeps nothing: until the site is loaded again. */
const forNow = new Map<string, boolean>()

const read = (userId: string | undefined): boolean => {
  if (!userId) return false
  try {
    return localStorage.getItem(key(userId)) === '1' || forNow.get(userId) === true
  } catch {
    return forNow.get(userId) === true
  }
}

export function chooseOldPage(userId: string, old: boolean): void {
  forNow.set(userId, old)
  try {
    if (old) localStorage.setItem(key(userId), '1')
    else localStorage.removeItem(key(userId))
  } catch { /* See forNow. */ }
  watching.forEach((tell) => tell())
}

export function useOldPage(userId: string | undefined): boolean {
  return useSyncExternalStore(
    (tell) => (watching.add(tell), () => void watching.delete(tell)),
    () => read(userId),
    () => false
  )
}
