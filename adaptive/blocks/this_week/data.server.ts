import type { LearnerFacts } from '@/adaptive/blocks/learner-facts.server'

/** Monday to Sunday: did they finish a lesson or pass a quiz? */
export interface ThisWeek {
  days: boolean[]
}

export async function load(facts: LearnerFacts): Promise<ThisWeek> {
  return { days: (await facts.week()) ?? Array(7).fill(false) }
}
