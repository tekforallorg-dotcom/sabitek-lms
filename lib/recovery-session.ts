/**
 * Whether a session came from opening a link in the account's own email, just
 * now. The sign-in service signs into every session how it began (`amr`): a
 * password email gives `recovery`, or `otp` when the link was checked by its
 * hash. Somebody who signed in with a password has `password`, and may not
 * choose a new one without the email. Nothing in the address is trusted for this.
 *
 * Only for a token the sign-in service has just confirmed: the signature is not
 * checked here.
 */
const FROM_EMAIL = ['recovery', 'otp', 'magiclink']
/** As long as a session token lasts. */
const GOOD_FOR_S = 60 * 60

export function openedFromEmail(token: string, now: number = Date.now()): boolean {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const { amr } = JSON.parse(atob(payload)) as { amr?: unknown }
    if (!Array.isArray(amr) || amr.length === 0) return false
    return amr.every(
      (how: { method?: unknown; timestamp?: unknown } | null) =>
        FROM_EMAIL.includes(String(how?.method)) &&
        typeof how?.timestamp === 'number' &&
        now / 1000 - how.timestamp < GOOD_FOR_S
    )
  } catch {
    return false
  }
}
