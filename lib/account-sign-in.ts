/**
 * Whether somebody can sign in is kept by the sign-in service, apart from their
 * account's status. This makes the first follow the second, and looks again
 * afterwards: when two admins open and close an account at the same moment,
 * whoever finishes last leaves the two saying the same.
 */
export async function matchSignIn(deps: {
  /** The account's status now. Throws when it cannot be read. */
  status: () => Promise<string | null>
  /** Throws when the sign-in service did not take it. */
  setSignIn: (open: boolean) => Promise<void>
}): Promise<void> {
  let open = (await deps.status()) === 'active'
  for (let round = 0; round < 3; round++) {
    await deps.setSignIn(open)
    const now = (await deps.status()) === 'active'
    if (now === open) return
    open = now
  }
  throw new Error('The account keeps changing')
}
