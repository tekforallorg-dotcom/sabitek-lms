import type { Facts } from '@/adaptive/blocks/facts.server'

/** People, each counted once however many cohorts they are in. */
export interface Results {
  learners: number
  learned: number
}

export async function load(facts: Facts): Promise<Results> {
  facts.must('seeReports')
  const { learners, learned } = await facts.summary()
  return { learners, learned }
}
