/**
 * An account that was suspended, deactivated or deleted keeps its session until
 * it runs out. This is asked for every page and API call of a signed-in person,
 * so closing an account closes all of it, whichever route is called.
 *
 * The answer is remembered for a minute per person. When it cannot be read the
 * person is let through: each route still checks what they may do, and a slow
 * database must not put a whole school out. A route that has to be sure asks
 * `isClosed.known()`, which says null instead, and answers "try again".
 */
export const REMEMBER_FOR_MS = 60_000
const MOST = 10_000

export function createAccountGate(
  readStatus: (userId: string) => Promise<string | null>,
  now: () => number = Date.now
) {
  const remembered = new Map<string, { closed: boolean; until: number }>()
  const asking = new Map<string, Promise<boolean | null>>()

  async function ask(userId: string): Promise<boolean | null> {
    try {
      const status = await readStatus(userId)
      // Nobody's record: a sign-up that has not finished. Not a closed account.
      const closed = status !== null && status !== 'active'
      if (remembered.size >= MOST) remembered.clear()
      remembered.set(userId, { closed, until: now() + REMEMBER_FOR_MS })
      return closed
    } catch (error) {
      console.error('Account status not read:', error)
      return null
    } finally {
      asking.delete(userId)
    }
  }

  function known(userId: string): Promise<boolean | null> {
    const last = remembered.get(userId)
    if (last && last.until > now()) return Promise.resolve(last.closed)
    const already = asking.get(userId)
    if (already) return already
    const answer = ask(userId)
    asking.set(userId, answer)
    return answer
  }

  const isClosed = async (userId: string): Promise<boolean> => (await known(userId)) ?? false
  return Object.assign(isClosed, { known })
}
