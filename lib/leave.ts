/**
 * Leaving a computer other people use. Whatever this site keeps in the browser
 * belongs to whoever was signed in: lesson drafts, the class they were looking
 * at, where they were on their way to. All of it goes with them, so nothing has
 * to be listed here when a new page starts keeping something.
 */

const LAST_PERSON = 'sabitek:last-person'
const NOBODY = 'nobody'
/** Which password reset is open in this browser; see lib/recovery-cookie.ts. */
export const RESET_OPEN_COOKIE = 'sabitek-reset-open'
/** A school's connection can be down at the end of a lesson. */
const WAIT_MS = 5_000

interface Browser {
  localStorage: Pick<Storage, 'clear' | 'getItem' | 'setItem'>
  sessionStorage: Pick<Storage, 'clear'>
  document: { cookie: string }
  addEventListener: (type: 'pagehide', listener: () => void, options: { once: true }) => void
}

let left = false
/** True once somebody has signed out on this page: what it shows is theirs. */
export const hasLeft = () => left

function emptyStores(browser: Browser, keep: string[] = []): void {
  // One at a time: either can be blocked.
  try {
    const kept = keep.map((key) => [key, browser.localStorage.getItem(key)] as const)
    browser.localStorage.clear()
    for (const [key, value] of kept) if (value !== null) browser.localStorage.setItem(key, value)
  } catch {
    // Nothing was kept.
  }
  try {
    browser.sessionStorage.clear()
  } catch {
    // Nothing was kept.
  }
}

/** The session lives in cookies named sb-…; see lib/supabase.ts. */
function dropSessionCookies(browser: Browser): void {
  for (const cookie of browser.document.cookie.split(';')) {
    const name = cookie.split('=')[0].trim()
    if (name.startsWith('sb-')) browser.document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`
  }
}

/**
 * A reset begins: this browser's mark, made before the link is sent. Signing
 * out takes it away, so an answer that is still on its way then comes back to a
 * browser where it is worth nothing. A second link shares the mark.
 */
export function beginReset(browser: Pick<Browser, 'document'> = window): void {
  if (left) return
  const mark = browser.document.cookie.match(new RegExp(`(?:^|; )${RESET_OPEN_COOKIE}=([\\w-]+)`))?.[1] ?? crypto.randomUUID()
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : ''
  browser.document.cookie = `${RESET_OPEN_COOKIE}=${mark}; Path=/; Max-Age=900; SameSite=Strict${secure}`
}

/**
 * A password somebody was choosing here is not for the next person to choose.
 * Taking the number away is enough, connection or not: the proof, which scripts
 * cannot reach, is worth nothing without it. The server is told as well, when
 * it can be, and ends the proof itself.
 */
export function endReset(browser: Pick<Browser, 'document'> = window): void {
  if (!browser.document.cookie.includes(`${RESET_OPEN_COOKIE}=`)) return
  browser.document.cookie = `${RESET_OPEN_COOKIE}=; Path=/; Max-Age=0; SameSite=Strict`
  void fetch('/auth/reset-password/link', { method: 'DELETE', keepalive: true }).catch(() => undefined)
}

/**
 * Ends the session, then empties the browser. When the sign-in service cannot
 * be reached it reports an error and leaves the session where it is, so the
 * cookies are taken away here whatever it says: nobody who has pressed
 * "Sign out" stays signed in on this computer.
 */
export async function leave(
  endSession: () => Promise<unknown>,
  browser: Browser = window,
  waitMs: number = WAIT_MS
): Promise<void> {
  left = true
  endReset(browser)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([endSession(), new Promise((resolve) => (timer = setTimeout(resolve, waitMs)))])
  } catch {
    // Not reached. What is on this computer goes all the same.
  }
  clearTimeout(timer)
  const empty = () => {
    endReset(browser)
    dropSessionCookies(browser)
    emptyStores(browser)
    try {
      // Another tab may still write something: whoever comes next starts clean.
      browser.localStorage.setItem(LAST_PERSON, NOBODY)
    } catch {
      // Nothing can be written there either.
    }
  }
  empty()
  // A page can still be writing (a draft is saved a second after the last key).
  browser.addEventListener('pagehide', empty, { once: true })
}

/**
 * Somebody signed in. If the last person here was somebody else, and left
 * without signing out, their things go now. Where the sign-in form was asked to
 * return to stays: it was remembered for the one signing in.
 */
export function arrive(userId: string, returnKey: string, browser: Browser = window): void {
  try {
    const last = browser.localStorage.getItem(LAST_PERSON)
    if (last === userId) return
    if (last) emptyStores(browser, [returnKey])
    if (last && last !== NOBODY) endReset(browser)
    browser.localStorage.setItem(LAST_PERSON, userId)
  } catch {
    // No storage, so nothing of anybody's.
  }
}
