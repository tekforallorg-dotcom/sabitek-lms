/**
 * The figures at the top of an organisation's dashboard. Each one is read from
 * the organisation's own rows by /api/institutions/[id]/reports. A measure
 * with no source in the database does not belong here.
 */

export interface InstitutionTotals {
  programs: number
  active_learners: number
  team_members: number
  certificates: number
  /** Percent of cohort learners who finished; null when there are no learners yet. */
  completion_rate: number | null
}

export type InstitutionStatKey = 'members' | 'programs' | 'learners' | 'completion' | 'certificates'

export interface InstitutionStat {
  key: InstitutionStatKey
  label: string
  value: string
}

/** Shown where there is no figure to show. */
export const NO_FIGURE = '—'

/**
 * The four figures for an organisation type. `totals` is null while they are
 * loading or when they could not be loaded; every value is then a dash.
 */
export function institutionStats(
  type: string,
  totals: InstitutionTotals | null,
  words: { program_plural: string; learner_plural: string }
): InstitutionStat[] {
  const count = (value: number | undefined) => (value === undefined ? NO_FIGURE : value.toLocaleString('en'))
  const rate = totals?.completion_rate

  const all: Record<InstitutionStatKey, Omit<InstitutionStat, 'key'>> = {
    members: { label: 'Team Members', value: count(totals?.team_members) },
    programs: { label: words.program_plural, value: count(totals?.programs) },
    learners: { label: `Active ${words.learner_plural}`, value: count(totals?.active_learners) },
    completion: { label: 'Completion Rate', value: rate === null || rate === undefined ? NO_FIGURE : `${rate}%` },
    certificates: { label: 'Certificates Issued', value: count(totals?.certificates) },
  }

  const keys: InstitutionStatKey[] =
    type === 'other'
      ? ['members', 'programs', 'learners', 'certificates']
      : ['learners', 'programs', 'completion', 'certificates']

  return keys.map((key) => ({ key, ...all[key] }))
}

interface CohortPlace {
  user_id: string
  status: string
  completed_at: string | null
}

const isLearner = (m: CohortPlace) => m.status === 'active' || m.status === 'completed'

/**
 * Percent of cohort places whose learner finished the program. Null when no
 * learner has joined a cohort yet. Counts places, not people: someone in two
 * cohorts can finish one and not the other.
 */
export function completionRate(members: CohortPlace[]): number | null {
  const learners = members.filter(isLearner)
  if (learners.length === 0) return null
  const finished = learners.filter((m) => m.status === 'completed' || m.completed_at)
  return Math.round((finished.length / learners.length) * 100)
}

/**
 * How many certificates the institution's training has produced: every one for
 * its own courses and programs, and those its cohort learners earned in the
 * shared catalogue courses its programs use (which other people take too).
 */
export function countCertificates(
  own: { id: string }[],
  shared: { id: string; user_id: string }[],
  members: CohortPlace[]
): number {
  const learners = new Set(members.filter(isLearner).map((m) => m.user_id))
  return new Set([...own, ...shared.filter((c) => learners.has(c.user_id))].map((c) => c.id)).size
}
