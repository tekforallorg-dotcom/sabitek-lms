/**
 * The QR look a person last chose, remembered in this browser and shared by
 * every QR code on the page and by other tabs. Read with useSyncExternalStore.
 *
 * It is a look, nothing else: no link, no token and nothing about the person
 * is stored.
 *
 * The browser's storage is the source of truth, so a look chosen in another
 * tab is seen here the next time it is read. Memory takes over only when the
 * browser refuses storage (private windows, blocked site data).
 */
import { parseQrStyle, type QrStyle } from '@/lib/qr/art'

export const QR_LOOK_KEY = 'sabitek:qr-look'

/** Set once a write to storage has failed; from then on the page keeps the look itself. */
let storageRefused = false
let memory: string | null = null
const listeners = new Set<() => void>()

export function subscribeQrLook(onChange: () => void): () => void {
  listeners.add(onChange)
  // `key` is null when the whole storage is cleared.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === QR_LOOK_KEY) onChange()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener('storage', onStorage)
  }
}

/** The stored text as it is (a string compares by value, which is what the hook needs). */
export function readQrLook(): string | null {
  if (storageRefused) return memory
  try {
    return window.localStorage.getItem(QR_LOOK_KEY)
  } catch {
    return memory
  }
}

export function writeQrLook(look: QrStyle): void {
  const text = JSON.stringify(look)
  memory = text
  try {
    window.localStorage.setItem(QR_LOOK_KEY, text)
    storageRefused = false
  } catch {
    // Remembering the look is a convenience; the page keeps it in memory.
    storageRefused = true
  }
  listeners.forEach((listener) => listener())
}

/** Anything unreadable, or written by something else, falls back to the default look. */
export function storedQrLook(raw: string | null): QrStyle | null {
  if (!raw) return null
  try {
    return parseQrStyle(JSON.parse(raw))
  } catch {
    return null
  }
}
