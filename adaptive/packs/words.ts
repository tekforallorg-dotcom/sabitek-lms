import { getDefaultTerminology, type InstitutionVerticalType, type TerminologyPack } from '@/lib/vertical-packs'
import { isWordSet, SET_OF_TYPE, WORD_KEYS, WORD_SETS, type WordKey, type WordSetId } from './word-sets'

/** An organisation's own words, for `{learner}`, `{Cohorts}` and the like in any sentence. */
export type Words = Record<WordKey | `${WordKey}s`, string>

/**
 * `own` is what the organisation saved (institutions.terminology_pack). It names
 * the set it began from in `set`. Saved before there were sets, it holds a copy
 * of every old default: those nobody chose, so only what differs from them counts.
 */
export function wordsOf(type: InstitutionVerticalType, own: Partial<Record<string, string>> | null = {}): Words {
  const base = WORD_SETS[isWordSet(own?.set) ? own.set : (SET_OF_TYPE[type] ?? 'neutral')].words
  const old = own?.set ? null : (getDefaultTerminology(type) as unknown as Record<string, string>)
  const chosen = (key: string): string | null => {
    const word = own?.[key]?.trim()
    return word && word !== old?.[key] ? word.toLowerCase() : null
  }
  return Object.fromEntries(
    WORD_KEYS.flatMap((key) => [
      [key, chosen(key) ?? base[key][0]],
      [`${key}s`, chosen(`${key}_plural`) ?? base[key][1]],
    ])
  ) as Words
}

/** A ready-made set as the settings page saves it. */
export function packOf(id: WordSetId): Partial<TerminologyPack> & { set: WordSetId } {
  const upper = (word: string) => word[0].toUpperCase() + word.slice(1)
  const { learner, cohort, program, instructor, course } = WORD_SETS[id].words
  return {
    set: id,
    learner: upper(learner[0]), learner_plural: upper(learner[1]),
    cohort: upper(cohort[0]), cohort_plural: upper(cohort[1]),
    program: upper(program[0]), program_plural: upper(program[1]),
    instructor: upper(instructor[0]), instructor_plural: upper(instructor[1]),
    course: upper(course[0]), course_plural: upper(course[1]),
  }
}

/** "{Learners} who are stuck" with the organisation's words. A capital in the braces is a capital in the word. */
export function say(sentence: string, words: Words): string {
  return sentence.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const word = words[name.toLowerCase() as keyof Words]
    if (!word) return whole
    return name[0] === name[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word
  })
}

/** "1 pupil", "12 pupils", "No pupils". */
export const count = (n: number, key: WordKey, words: Words): string => `${n === 0 ? 'No' : n.toLocaleString('en')} ${words[n === 1 ? key : (`${key}s` as const)]}`

/** "a cohort", "an intake": by sound, near enough for these words. */
export const a = (word: string): string => `${/^[aeio]/i.test(word) ? 'an' : 'a'} ${word}`
