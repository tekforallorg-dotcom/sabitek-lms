import type { Facts } from '@/adaptive/blocks/facts.server'

export interface Team {
  people: { name: string; role: string }[]
  more: number
  /** Asked, and not accepted yet. */
  invited: number
}

export async function load(facts: Facts): Promise<Team> {
  const { people, total, invited } = await facts.team()
  return { people, more: Math.max(0, total - people.length), invited }
}
