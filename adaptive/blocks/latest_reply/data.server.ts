import type { LearnerFacts } from '@/adaptive/blocks/learner-facts.server'

/** null: no answer they have not seen. The page then leaves the block out. */
export interface LatestReply {
  reply: { question: string; answer: string; lesson: string; href: string; notification: string | null } | null
}

export async function load(facts: LearnerFacts): Promise<LatestReply> {
  return { reply: await facts.reply() }
}
