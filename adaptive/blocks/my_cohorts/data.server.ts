import { today, type Facts } from '@/adaptive/blocks/facts.server'

export interface CohortRow {
  id: string
  name: string
  program: string
  /** Learners with a place. */
  places: number
  /** Of them, those who finished a lesson in the last seven days. */
  learned: number
  /** The day it starts, while that is still to come. */
  starts: string | null
  noFacilitator: boolean
}
export interface MyCohorts {
  rows: CohortRow[]
  more: number
}
const SHOWN = 6

export async function cohortRows(facts: Facts): Promise<CohortRow[]> {
  const [cohorts, places, learned, run] = await Promise.all([facts.cohorts(), facts.places(), facts.learned(), facts.withFacilitator()])
  const held = new Map<string, number>()
  const did = new Map<string, number>()
  for (const { cohort_id, user_id } of places) {
    held.set(cohort_id, (held.get(cohort_id) ?? 0) + 1)
    if (learned.has(`${cohort_id}:${user_id}`)) did.set(cohort_id, (did.get(cohort_id) ?? 0) + 1)
  }
  const day = today(facts.now)
  return cohorts.map(({ id, name, program, start_date }) => ({
    id, name, program,
    places: held.get(id) ?? 0,
    learned: did.get(id) ?? 0,
    starts: start_date && start_date > day ? start_date : null,
    noFacilitator: !run.has(id),
  }))
}

export async function load(facts: Facts): Promise<MyCohorts> {
  const rows = await cohortRows(facts)
  return { rows: rows.slice(0, SHOWN), more: Math.max(0, rows.length - SHOWN) }
}
