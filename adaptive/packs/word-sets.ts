import type { InstitutionVerticalType } from '@/lib/vertical-packs'

/**
 * Ready-made ways of speaking. An organisation starts with the one of its type,
 * can take another, and can change any word of it.
 *
 * Written as people say them aloud, in the middle of a sentence. "Organisation"
 * is what they call the place itself: "Ask your school", "Your centre's results".
 */
export const WORD_KEYS = ['learner', 'cohort', 'program', 'instructor', 'course', 'lesson', 'organisation'] as const
export type WordKey = (typeof WORD_KEYS)[number]

/** One and many: "class, classes". */
type Pair = readonly [one: string, many: string]

export interface WordSet {
  /** As an admin sees it in a list. */
  name: string
  words: Record<WordKey, Pair>
}

const NEUTRAL: Record<WordKey, Pair> = {
  learner: ['learner', 'learners'],
  cohort: ['cohort', 'cohorts'],
  program: ['programme', 'programmes'],
  instructor: ['instructor', 'instructors'],
  course: ['course', 'courses'],
  lesson: ['lesson', 'lessons'],
  organisation: ['organisation', 'organisations'],
}
const set = (name: string, words: Partial<Record<WordKey, Pair>>): WordSet => ({ name, words: { ...NEUTRAL, ...words } })

export const WORD_SETS = {
  neutral: set('Any organisation', {}),
  training: set('Training centre', { organisation: ['centre', 'centres'] }),
  bootcamp: set('Bootcamp or academy', { learner: ['trainee', 'trainees'], program: ['track', 'tracks'], instructor: ['mentor', 'mentors'], organisation: ['academy', 'academies'] }),
  vocational: set('Skills and trades', { learner: ['trainee', 'trainees'], cohort: ['batch', 'batches'], course: ['skill', 'skills'], organisation: ['centre', 'centres'] }),
  primary: set('Primary school', { learner: ['pupil', 'pupils'], cohort: ['class', 'classes'], instructor: ['teacher', 'teachers'], course: ['subject', 'subjects'], organisation: ['school', 'schools'] }),
  school: set('Secondary school', { learner: ['student', 'students'], cohort: ['class', 'classes'], instructor: ['teacher', 'teachers'], course: ['subject', 'subjects'], organisation: ['school', 'schools'] }),
  university: set('University or college', { learner: ['student', 'students'], cohort: ['group', 'groups'], instructor: ['lecturer', 'lecturers'], organisation: ['institution', 'institutions'] }),
  ngo: set('NGO or development project', { learner: ['participant', 'participants'], instructor: ['facilitator', 'facilitators'], course: ['training', 'trainings'], lesson: ['session', 'sessions'] }),
  youth: set('Youth or fellowship programme', { learner: ['fellow', 'fellows'], instructor: ['mentor', 'mentors'] }),
  community: set('Community, association or faith group', { learner: ['member', 'members'], cohort: ['group', 'groups'], instructor: ['facilitator', 'facilitators'], lesson: ['session', 'sessions'] }),
  health: set('Health workers', { learner: ['health worker', 'health workers'], cohort: ['group', 'groups'], instructor: ['trainer', 'trainers'], course: ['training', 'trainings'], lesson: ['session', 'sessions'] }),
  government: set('Government programme', { learner: ['participant', 'participants'], cohort: ['batch', 'batches'], instructor: ['resource person', 'resource persons'], course: ['module', 'modules'], lesson: ['session', 'sessions'], organisation: ['agency', 'agencies'] }),
  public_service: set('Public service staff', { learner: ['officer', 'officers'], cohort: ['batch', 'batches'], instructor: ['resource person', 'resource persons'], course: ['module', 'modules'], organisation: ['ministry', 'ministries'] }),
  company: set('Company', { learner: ['employee', 'employees'], cohort: ['group', 'groups'], program: ['learning path', 'learning paths'], instructor: ['trainer', 'trainers'], course: ['training', 'trainings'], organisation: ['company', 'companies'] }),
} as const satisfies Record<string, WordSet>

export type WordSetId = keyof typeof WORD_SETS
export const isWordSet = (id: unknown): id is WordSetId => typeof id === 'string' && Object.hasOwn(WORD_SETS, id)

export const SET_OF_TYPE: Record<InstitutionVerticalType, WordSetId> = {
  school: 'school',
  ngo: 'ngo',
  government: 'government',
  training_center: 'training',
  company: 'company',
  other: 'neutral',
}

/** Whatever anybody calls it, anywhere: "my batches" is understood in a school too. */
const EXTRA: Partial<Record<WordKey, readonly string[]>> = {
  cohort: ['set', 'sets', 'intake', 'intakes', 'stream', 'streams', 'arm', 'arms', 'section', 'sections'],
  program: ['program', 'programs', 'curriculum', 'curricula', 'initiative', 'initiatives', 'project', 'projects', 'scheme', 'schemes'],
}
export const anybodysWords = (key: WordKey): string[] => [
  ...new Set([...Object.values(WORD_SETS).flatMap(({ words }) => [...words[key]]), ...(EXTRA[key] ?? [])]),
]
