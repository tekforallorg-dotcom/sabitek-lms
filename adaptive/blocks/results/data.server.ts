import type { Facts } from '@/adaptive/blocks/facts.server'

/** People, each counted once however many cohorts they are in. */
export interface Results {
  learners: number
  learned: number
}

export async function load(facts: Facts): Promise<Results> {
  const [places, learned] = await Promise.all([facts.places(), facts.learned()])
  return {
    learners: new Set(places.map(({ user_id }) => user_id)).size,
    learned: new Set([...learned].map((pair) => pair.split(':')[1])).size,
  }
}
