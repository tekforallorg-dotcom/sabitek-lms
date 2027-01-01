/**
 * Going somewhere because of WHO is signed in: after signing in or out, or
 * because this area is not theirs.
 *
 * These are full page loads, never `router.push`. The browser keeps the answers
 * to pages it asked for earlier in the tab, refusals too. A school admin's
 * dashboard had asked for /instructor in advance and been sent to /dashboard;
 * the instructor who signed in next, in the same tab, was given that old answer
 * and never got in. A full load asks the server again, and leaves nothing of
 * the last person behind.
 */

const SENT = 'sabitek-sent'
/** Back at a page this soon after being sent away from it: the two disagree. */
const TOO_SOON_MS = 20_000

/** Where this page is being left for. A guard can ask twice before it is gone. */
let leavingFor: string | null = null

interface Browser {
  location: Pick<Location, 'assign' | 'replace'>
  sessionStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
}

export function enter(path: string, browser: Browser = window): void {
  arrived(browser)
  browser.location.assign(path)
}

/**
 * For guards: send this person to their own area. False when they were sent
 * there a moment ago and are back: sending them again would go on for ever, so
 * the guard has to say something instead.
 */
export function sendHome(path: string, browser: Browser = window, now = Date.now()): boolean {
  if (leavingFor === path) return true
  try {
    const [last, at] = (browser.sessionStorage.getItem(SENT) ?? '').split(' ')
    if (last === path && now - Number(at) < TOO_SOON_MS) return false
    browser.sessionStorage.setItem(SENT, `${path} ${now}`)
  } catch {
    // No storage, so no way to notice going round in circles: stay and say so.
    return false
  }
  leavingFor = path
  browser.location.replace(path)
  return true
}

/** A guard let somebody in, so wherever they were sent, they got there. */
export function arrived(browser: Browser = window): void {
  try {
    browser.sessionStorage.removeItem(SENT)
  } catch {
    // Nothing was kept.
  }
}
