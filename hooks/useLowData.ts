'use client'
import { useCallback, useSyncExternalStore } from 'react'

/** In the browser until the pupil signs out (lib/leave.ts empties it). */
const KEY = 'sabitek:low-data'
const CHANGED = 'sabitek:low-data-changed'

interface Line {
  saveData?: boolean
  effectiveType?: string
}

function read(): boolean {
  try {
    const chosen = window.localStorage.getItem(KEY)
    if (chosen !== null) return chosen === 'on'
  } catch {
    // No storage: go by the line.
  }
  const line = (navigator as Navigator & { connection?: Line }).connection
  return !!line && (line.saveData === true || line.effectiveType === '2g' || line.effectiveType === 'slow-2g')
}

function listen(onChange: () => void) {
  window.addEventListener(CHANGED, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(CHANGED, onChange)
    window.removeEventListener('storage', onChange)
  }
}

/** Words first, pictures on a tap. On by itself where the browser says the line is very slow or asks to save data. */
export function useLowData(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(listen, read, () => false)
  const set = useCallback((next: boolean) => {
    try {
      window.localStorage.setItem(KEY, next ? 'on' : 'off')
    } catch {
      // Nothing to keep it in; it goes back to the line's own answer.
    }
    window.dispatchEvent(new Event(CHANGED))
  }, [])
  return [on, set]
}
