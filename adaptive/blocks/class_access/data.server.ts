import type { Facts } from '@/adaptive/blocks/facts.server'

/** Who signs in with a name made for them. How many, and where to go: never a name or a password. */
export interface ClassAccess {
  rows: { id: string; name: string; logins: number }[]
  more: number
  mayMake: boolean
}
const SHOWN = 5

export async function load(facts: Facts): Promise<ClassAccess> {
  facts.must('resetClassLogins')
  const { cohorts } = await facts.summary()
  const mayMake = facts.may('makeClassLogins')
  // Somebody who cannot make them has nothing to do where there are none.
  const theirs = cohorts.filter(({ logins }) => logins > 0 || mayMake)
  return {
    rows: theirs.slice(0, SHOWN).map(({ id, name, logins }) => ({ id, name, logins })),
    more: Math.max(0, theirs.length - SHOWN),
    mayMake,
  }
}
