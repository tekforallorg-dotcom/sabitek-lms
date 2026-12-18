/**
 * The QR look a person last chose, remembered in this browser and shared by
 * every QR code on the page (and other tabs). Read with useSyncExternalStore.
 *
 * It is a look, nothing else: no link, no token and nothing about the person
 * is stored.
 */
import { parseQrStyle, type QrStyle } from '@/lib/qr/art'

const KEY = 'sabitek:qr-look'

/** The latest value written here, for browsers that refuse storage. */
let memory: string | null = null
const listeners = new Set<() => void>()

export function subscribeQrLook(onChange: () => void): () => void {
  listeners.add(onChange)
  const onStorage = (event: StorageEvent) => {
    if (event.key !== KEY) return
    memory = event.newValue
    onChange()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener('storage', onStorage)
  }
}

/** The stored text as it is (a string compares by value, which is what the hook needs). */
export function readQrLook(): string | null {
  if (memory !== null) return memory
  try {
    return window.localStorage.getItem(KEY)
  } catch {
    return null
  }
}

export function writeQrLook(look: QrStyle): void {
  memory = JSON.stringify(look)
  try {
    window.localStorage.setItem(KEY, memory)
  } catch {
    // Remembering the look is a convenience; the page keeps it in memory.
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
