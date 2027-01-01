/**
 * The address a password email opens, `/auth/reset-password?code=…` or
 * `#access_token=…`, is a key to the account. Left alone, the sign-in library
 * would use it to sign this browser in, over whoever is signed in already, and
 * somebody who then walked away would leave their account open to the next
 * person. So the link is taken out of the address before the library starts
 * (lib/supabase.ts), and only the reset page sees it.
 */
export const RESET_PAGE = '/auth/reset-password'

export type RecoveryLink = { code: string } | { accessToken: string } | { failed: true }

let held: RecoveryLink | null = null

export interface LinkBrowser {
  location: Pick<Location, 'pathname' | 'search' | 'hash'>
  history: Pick<History, 'state' | 'replaceState'>
}

export function holdRecoveryLink(browser: LinkBrowser = window): void {
  const { pathname, search, hash } = browser.location
  if (pathname.replace(/\/$/, '') !== RESET_PAGE) return
  const query = new URLSearchParams(search)
  const fragment = new URLSearchParams(hash.replace(/^#/, ''))
  const either = (name: string) => fragment.get(name) ?? query.get(name)

  const [code, accessToken] = [query.get('code'), fragment.get('access_token')]
  if (either('error') || either('error_code') || either('error_description')) held = { failed: true }
  else if (accessToken) held = { accessToken }
  else if (code) held = { code }
  else return
  browser.history.replaceState(browser.history.state, '', RESET_PAGE)
}

/** The link this page was opened with, or null: opened without one, or loaded again. */
export const heldRecoveryLink = (): RecoveryLink | null => held
