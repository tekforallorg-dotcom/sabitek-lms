import { getFlag } from '@/lib/feature-flags'

/** The roles at an organisation whose new pages are built. The others keep theirs until it is their turn. */
export const READY: readonly string[] = ['institution_admin', 'program_manager']

const named = (value: unknown, institutionId: string | null) => institutionId !== null && Array.isArray(value) && value.includes(institutionId)

/** Is the new home on for this organisation? Anything that is not a clear yes is the page everybody knows. */
export async function newHomeFor(institutionId: string): Promise<boolean> {
  const value = await getFlag('adaptive_home')
  return value === true || named(value, institutionId)
}

/** The same for learners, with a switch of its own. Somebody who learns without an organisation (null) is in no list. */
export async function newLearnerHomeFor(institutionId: string | null): Promise<boolean> {
  const value = await getFlag('adaptive_home_learners')
  return value === true || named(value, institutionId)
}
/** False: nothing has to be looked up for a learner at all. */
export const someLearnersHaveIt = async (): Promise<boolean> => {
  const value = await getFlag('adaptive_home_learners')
  return value === true || (Array.isArray(value) && value.length > 0)
}

/**
 * May a wish the rules do not understand go to DeepSeek? Off at first: somebody
 * can type a learner's name, and no notice above a box prevents that.
 */
export const aiMayHelp = async (): Promise<boolean> => (await getFlag('adaptive_ai')) === true
