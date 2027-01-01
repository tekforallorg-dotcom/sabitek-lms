import { getDefaultTerminology, type InstitutionVerticalType } from '@/lib/vertical-packs'

/** An organisation's own words, for `{learner}` and the like in any sentence. Its settings win over the ones of its type. */
export type Words = Record<'learner' | 'learners' | 'cohort' | 'cohorts' | 'program' | 'programs' | 'instructor' | 'instructors', string>

export function wordsOf(type: InstitutionVerticalType, own: Partial<Record<string, string>> = {}): Words {
  const pack = { ...getDefaultTerminology(type), ...Object.fromEntries(Object.entries(own).filter(([, word]) => word?.trim())) }
  const low = (word: string) => word.toLowerCase()
  return {
    learner: low(pack.learner), learners: low(pack.learner_plural),
    cohort: low(pack.cohort), cohorts: low(pack.cohort_plural),
    program: low(pack.program), programs: low(pack.program_plural),
    instructor: low(pack.instructor), instructors: low(pack.instructor_plural),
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
