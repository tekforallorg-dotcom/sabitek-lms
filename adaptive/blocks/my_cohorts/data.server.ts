import { today, type CohortFacts, type Facts } from '@/adaptive/blocks/facts.server'

export interface CohortRow extends Pick<CohortFacts, 'id' | 'name' | 'program' | 'places' | 'learned'> {
  /** The day it starts, while that is still to come. */
  starts: string | null
  noFacilitator: boolean
}
export interface MyCohorts {
  rows: CohortRow[]
  more: number
}
const SHOWN = 6

export async function load(facts: Facts): Promise<MyCohorts> {
  const { cohorts } = await facts.summary()
  const day = today(facts.now)
  return {
    rows: cohorts.slice(0, SHOWN).map(({ id, name, program, places, learned, start, led }) => ({
      id, name, program, places, learned,
      starts: start && start > day ? start : null,
      noFacilitator: !led,
    })),
    more: Math.max(0, cohorts.length - SHOWN),
  }
}
