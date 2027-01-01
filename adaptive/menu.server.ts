import { newPageOf, readLearner } from '@/adaptive/learner.server'
import { MENUS, type MenuItem } from '@/adaptive/packs/menus'
import { say, wordsOf, type Words } from '@/adaptive/packs/words'
import { newHomeFor, READY, someLearnersHaveIt } from '@/adaptive/switch.server'
import type { InstitutionVerticalType } from '@/lib/vertical-packs'

interface School {
  id: string
  type: string
  status: string
  terminology_pack: unknown
}

const inWords = (role: keyof typeof MENUS, words: Words) => MENUS[role].map(({ label, href }) => ({ label: say(label, words), href }))

/** Somebody's menu in their organisation's words. null: the usual one. */
export async function menuFor(role: string, school: School): Promise<MenuItem[] | null> {
  if (!READY.includes(role) || school.status !== 'approved' || !(await newHomeFor(school.id))) return null
  return inWords(role as keyof typeof MENUS, wordsOf(school.type as InstitutionVerticalType, school.terminology_pack as Record<string, string> | null))
}

/** The same for a learner, by the rule of their page (askedBy). Where the switch is off nothing is read. Any doubt is the usual one. */
export async function menuForLearner(userId: string): Promise<MenuItem[] | null> {
  try {
    if (!(await someLearnersHaveIt())) return null
    const learner = await readLearner(userId)
    const setting = learner && (await newPageOf(learner))
    return setting && inWords('learner', setting.words)
  } catch (error) {
    console.error("[adaptive] a learner's menu could not be read:", error)
    return null
  }
}
