import { hasLeft } from '@/lib/leave'

/** Where unsaved work is kept: this browser. Tests bring one of their own. */
export interface Device {
  /** The name of this page load. Two tabs never share one. */
  tab: string
  read: (key: string) => string | null
  /** False: there is no room, or no storage. It is then kept by the page alone, which outlives a move to another page of ours but not the tab. */
  write: (key: string, text: string) => boolean
  drop: (key: string) => void
  /** Tries again to write what there was no room for. True: nothing is held by the page alone. */
  settle: () => boolean
  keys: () => string[]
  /** Looks which tabs are open. Until then nobody's draft is taken for an abandoned one. */
  look: () => Promise<void>
  isOpen: (tab: string) => boolean
}

const LOCK = 'sabitek:work-tab:'

/** An id as the database makes them, on older phones too. */
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

/** The same id for the same words, on every page that asks: where two tabs make the same thing, they meet. */
export function idFrom(...words: string[]): string {
  let [a, b, c, d] = [1779033703, 3144134277, 1013904242, 2773480762]
  for (const ch of words.join('|')) {
    const k = ch.charCodeAt(0)
    a = b ^ Math.imul(a ^ k, 597399067)
    b = c ^ Math.imul(b ^ k, 2869860233)
    c = d ^ Math.imul(c ^ k, 951274213)
    d = a ^ Math.imul(d ^ k, 2716044179)
  }
  a = Math.imul(c ^ (a >>> 18), 597399067)
  b = Math.imul(d ^ (b >>> 22), 2869860233)
  c = Math.imul(a ^ (c >>> 17), 951274213)
  d = Math.imul(b ^ (d >>> 19), 2716044179)
  const hex = [a ^ b ^ c ^ d, b ^ a, c ^ a, d ^ a].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`
}

function makeDevice(): Device {
  const tab = newId()
  /** What the browser would not keep. */
  const here = new Map<string, string>()
  let open = new Set<string>()
  // Held for as long as this page is open: how another tab knows that a draft is still being written.
  const held = new Promise<void>((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.locks) return resolve()
    navigator.locks.request(LOCK + tab, () => { resolve(); return new Promise<void>(() => {}) }).catch(() => resolve())
  })
  const settle = () => {
    for (const [key, text] of here) {
      try {
        if (hasLeft()) return true
        window.localStorage.setItem(key, text)
        here.delete(key)
      } catch {
        // Still no room.
      }
    }
    if (here.size === 0) window.removeEventListener?.('beforeunload', closing)
    return here.size === 0
  }
  /** What only this page holds goes with the tab: the browser asks first, in its own words. */
  const closing = (event: BeforeUnloadEvent) => {
    if (!settle()) event.preventDefault()
  }
  return {
    tab,
    settle,
    read(key) {
      if (here.has(key)) return here.get(key)!
      try {
        return window.localStorage.getItem(key)
      } catch {
        return null
      }
    },
    write(key, text) {
      // Somebody has just signed out here: nothing of theirs is put back.
      if (hasLeft()) return false
      try {
        window.localStorage.setItem(key, text)
        here.delete(key)
        return true
      } catch {
        here.set(key, text)
        window.addEventListener?.('beforeunload', closing)
        return false
      }
    },
    drop(key) {
      here.delete(key)
      try {
        window.localStorage.removeItem(key)
      } catch {
        // No storage, so nothing to take away.
      }
    },
    keys() {
      try {
        const storage = window.localStorage
        return [...new Set([...here.keys(), ...Array.from({ length: storage.length }, (_, i) => storage.key(i)!)])]
      } catch {
        return [...here.keys()]
      }
    },
    async look() {
      await held
      const all = (await (typeof navigator === 'undefined' ? undefined : navigator.locks)?.query().catch(() => null))?.held ?? []
      open = new Set(all.flatMap(({ name }) => (name?.startsWith(LOCK) ? [name.slice(LOCK.length)] : [])))
    },
    isOpen: (one) => one === tab || open.has(one),
  }
}

let device: Device | null = null
export const thisDevice = (): Device => (device ??= makeDevice())
