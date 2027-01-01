/**
 * The address a password email opens, `/auth/reset-password?code=…` or
 * `?token_hash=…`, is a key to the account. Left alone, the sign-in library
 * would use a code to sign this browser in, over whoever is signed in already,
 * and somebody who then walked away would leave their account open to the next
 * person. So the link is taken out of the address before the library starts
 * (lib/supabase.ts), and only the reset page sees it.
 *
 * It is kept for this tab until the server has answered, so a reload in between
 * does not lose a good link. Signing out, in any tab, makes it worthless: the
 * mark it was stored with goes with everything else (lib/leave.ts).
 */
export const RESET_PAGE = '/auth/reset-password'

/** What the server can exchange for proof that the email was opened. */
export type RecoveryLink = { code: string } | { tokenHash: string }
/** Opened with something that is no use: a refusal, or a session handed over in the address. */
export type LinkProblem = 'expired' | 'unsupported'

const LINK = 'sabitek-reset-link'
const MARK = 'sabitek-reset-mark'

export interface LinkBrowser {
  location: Pick<Location, 'pathname' | 'search' | 'hash'>
  history: Pick<History, 'state' | 'replaceState'>
  localStorage: Pick<Storage, 'getItem' | 'setItem'>
  sessionStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
}

let problem: LinkProblem | null = null
/** True when this page load brought the link, false when it was loaded again. */
let fresh = false
/** Only for a browser that keeps nothing. */
let held: RecoveryLink | null = null

export function holdRecoveryLink(browser: LinkBrowser = window): void {
  const { pathname, search, hash } = browser.location
  if (pathname.replace(/\/$/, '') !== RESET_PAGE) return
  const query = new URLSearchParams(search)
  const fragment = new URLSearchParams(hash.replace(/^#/, ''))
  const has = (name: string) => fragment.has(name) || query.has(name)

  const [code, tokenHash] = [query.get('code'), query.get('token_hash')]
  let link: RecoveryLink | null = null
  if (has('error') || has('error_code') || has('error_description')) problem = 'expired'
  else if (tokenHash) link = { tokenHash }
  else if (code) link = { code }
  // A session in the address does not say it came from a password email.
  else if (has('access_token')) problem = 'unsupported'
  else return

  browser.history.replaceState(browser.history.state, '', RESET_PAGE)
  forgetRecoveryLink(browser)
  if (!link) return
  fresh = true
  try {
    const mark = browser.localStorage.getItem(MARK) ?? crypto.randomUUID()
    browser.localStorage.setItem(MARK, mark)
    browser.sessionStorage.setItem(LINK, JSON.stringify({ link, mark }))
  } catch {
    held = link
  }
}

export function recoveryLink(browser: LinkBrowser = window): { link: RecoveryLink | null; problem: LinkProblem | null; fresh: boolean } {
  let link = held
  try {
    const kept = JSON.parse(browser.sessionStorage.getItem(LINK) ?? 'null') as { link: RecoveryLink; mark: string } | null
    if (kept && kept.mark === browser.localStorage.getItem(MARK)) link = kept.link
  } catch {
    // Nothing was kept.
  }
  return { link, problem, fresh }
}

/** The server has answered: the link is spent, or no good. */
export function forgetRecoveryLink(browser: LinkBrowser = window): void {
  held = null
  try {
    browser.sessionStorage.removeItem(LINK)
  } catch {
    // Nothing was kept.
  }
}
