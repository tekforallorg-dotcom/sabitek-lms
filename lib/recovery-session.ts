/**
 * Whether the session a code was exchanged for came from a password email. The
 * same kind of code is sent for confirming a new account, so the code alone
 * does not say. The sign-in service signs into the session how it began
 * (`amr`): `recovery` for a password email asked for here.
 *
 * Only for a session the sign-in service has just handed to this server. A link
 * checked by its hash needs no such look: the server asks for it as a password
 * link, and is refused if it is any other (its session says only `otp`, as a
 * new account's does, which is why no session is ever taken from a browser).
 */
const GOOD_FOR_S = 60 * 60

export function fromPasswordEmail(token: string, now: number = Date.now()): boolean {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const { amr } = JSON.parse(atob(payload)) as { amr?: unknown }
    if (!Array.isArray(amr) || amr.length === 0) return false
    return amr.every(
      (how: { method?: unknown; timestamp?: unknown } | null) =>
        how?.method === 'recovery' && typeof how.timestamp === 'number' && now / 1000 - how.timestamp < GOOD_FOR_S
    )
  } catch {
    return false
  }
}
