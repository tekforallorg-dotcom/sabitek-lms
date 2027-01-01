import type { Facts } from '@/adaptive/blocks/facts.server'

export interface WaitingRow {
  id: string
  name: string
  people: number
  /** When the one who has waited longest asked. */
  since: string | null
}

/** By cohort, the longest wait first. */
export async function load(facts: Facts): Promise<WaitingRow[]> {
  const [cohorts, waiting] = await Promise.all([facts.cohorts(), facts.waiting()])
  return cohorts
    .map(({ id, name }) => {
      const asked = waiting.filter(({ cohort_id }) => cohort_id === id)
      return { id, name, people: asked.length, since: asked.map((one) => one.applied_at ?? one.created_at ?? '').filter(Boolean).sort()[0] ?? null }
    })
    .filter(({ people }) => people > 0)
    .sort((a, b) => (a.since ?? '9').localeCompare(b.since ?? '9'))
}
