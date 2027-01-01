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
/** Where somebody whose account was closed is told so: the same place the server sends them (middleware.ts). */
export const CLOSED_PAGE = '/auth/login?closed=1'

/** Sent to one place more than twice in this time, without getting in anywhere: the site disagrees with itself. */
const LATELY_MS = 120_000
const AT_MOST = 2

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
 * For guards: send this person to their own area. False when that has been tried
 * and they keep coming back, straight or by way of other pages: it would go on
 * for ever, so the guard has to say something instead.
 */
export function sendHome(path: string, browser: Browser = window, now = Date.now()): boolean {
  if (leavingFor === path) return true
  try {
    // "path time" for each time somebody was sent on since they last got in.
    const lately = (browser.sessionStorage.getItem(SENT) ?? '')
      .split('\n')
      .filter((sent) => sent && now - Number(sent.split(' ')[1]) < LATELY_MS)
    if (lately.filter((sent) => sent.split(' ')[0] === path).length >= AT_MOST) return false
    browser.sessionStorage.setItem(SENT, [...lately, `${path} ${now}`].join('\n'))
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
