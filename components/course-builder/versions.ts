import { hasLeft } from '@/lib/leave'

/**
 * Two people, or one person in two tabs, saved different versions of the same
 * thing. One of them is in the course; the other one is kept here, on this
 * device, until somebody brings it back or deletes it. Signing out empties it
 * with everything else (lib/leave.ts).
 */
export interface KeptVersion<T> {
  form: T
  at: number
}

/** More than this and the oldest goes. */
const MOST = 5
const keyOf = (id: string) => `sabitek-other-versions-${id}`
const text = (form: unknown) => JSON.stringify(form)

export function keptVersions<T>(id: string): KeptVersion<T>[] {
  try {
    const kept = JSON.parse(window.localStorage.getItem(keyOf(id)) ?? '[]')
    return Array.isArray(kept) ? kept.filter((one) => one?.form && typeof one.at === 'number') : []
  } catch {
    return []
  }
}

function put<T>(id: string, kept: KeptVersion<T>[]): boolean {
  try {
    if (hasLeft()) return false
    if (kept.length === 0) window.localStorage.removeItem(keyOf(id))
    else window.localStorage.setItem(keyOf(id), JSON.stringify(kept))
    return true
  } catch {
    return false
  }
}

/** Newest first. False: this device has no room for it, so it is not kept anywhere. */
export function keepVersion<T>(id: string, form: T, now = Date.now()): boolean {
  const others = keptVersions<T>(id).filter((one) => text(one.form) !== text(form))
  return put(id, [{ form, at: now }, ...others].slice(0, MOST))
}

export function dropVersion<T>(id: string, form: T): void {
  const kept = keptVersions<T>(id)
  const left = kept.filter((one) => text(one.form) !== text(form))
  if (left.length < kept.length) put(id, left)
}
