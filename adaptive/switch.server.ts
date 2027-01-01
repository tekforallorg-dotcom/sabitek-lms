import { getFlag } from '@/lib/feature-flags'

/** The roles whose new pages are built. The others keep theirs until it is their turn. */
export const READY: readonly string[] = ['institution_admin', 'program_manager']

/** Is the new home on for this organisation? Anything that is not a clear yes is the page everybody knows. */
export async function newHomeFor(institutionId: string): Promise<boolean> {
  const value = await getFlag('adaptive_home')
  return value === true || (Array.isArray(value) && value.includes(institutionId))
}

/**
 * May a wish the rules do not understand go to DeepSeek? Off at first: somebody
 * can type a learner's name, and no notice above a box prevents that.
 */
export const aiMayHelp = async (): Promise<boolean> => (await getFlag('adaptive_ai')) === true
