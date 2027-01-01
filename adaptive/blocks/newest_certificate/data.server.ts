import type { LearnerFacts } from '@/adaptive/blocks/learner-facts.server'

/** null: none yet. The page then leaves the block out. */
export interface NewestCertificate {
  newest: { id: string; title: string | null; issued: string } | null
}

export async function load(facts: LearnerFacts): Promise<NewestCertificate> {
  return { newest: await facts.certificate() }
}
