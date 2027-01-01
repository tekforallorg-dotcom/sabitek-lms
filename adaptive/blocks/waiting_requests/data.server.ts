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
  return (await facts.summary()).cohorts
    .filter(({ waiting }) => waiting > 0)
    .map(({ id, name, waiting, waiting_since }) => ({ id, name, people: waiting, since: waiting_since }))
    .sort((a, b) => (a.since ?? '9').localeCompare(b.since ?? '9'))
}
