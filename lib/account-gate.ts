/**
 * An account that was suspended, deactivated or deleted keeps its session until
 * it runs out. This is asked for every page and API call of a signed-in person,
 * so closing an account closes all of it, whichever route is called.
 *
 * The answer is remembered for a minute per person. When it cannot be read the
 * person is let through: each route still checks what they may do, and a slow
 * database must not put a whole school out. A route that has to be sure asks
 * `isClosed.active()`, which says null instead, and answers "try again".
 */
export const REMEMBER_FOR_MS = 60_000
const MOST = 10_000

export function createAccountGate(
  readStatus: (userId: string) => Promise<string | null>,
  now: () => number = Date.now
) {
  const remembered = new Map<string, { status: string | null; until: number }>()
  type Known = { status: string | null } | null
  const asking = new Map<string, Promise<Known>>()

  async function ask(userId: string): Promise<Known> {
    try {
      const status = await readStatus(userId)
      if (remembered.size >= MOST) remembered.clear()
      remembered.set(userId, { status, until: now() + REMEMBER_FOR_MS })
      return { status }
    } catch (error) {
      console.error('Account status not read:', error)
      return null
    } finally {
      asking.delete(userId)
    }
  }

  function known(userId: string): Promise<Known> {
    const last = remembered.get(userId)
    if (last && last.until > now()) return Promise.resolve({ status: last.status })
    const already = asking.get(userId)
    if (already) return already
    const answer = ask(userId)
    asking.set(userId, answer)
    return answer
  }

  const isClosed = async (userId: string): Promise<boolean> => {
    const account = await known(userId)
    // Nobody's record: a sign-up that has not finished. Not a closed account.
    return !!account && account.status !== null && account.status !== 'active'
  }
  /** True only for a record that says so; null when it could not be read. */
  const active = async (userId: string): Promise<boolean | null> => {
    const account = await known(userId)
    return account && account.status === 'active'
  }
  return Object.assign(isClosed, { active })
}
