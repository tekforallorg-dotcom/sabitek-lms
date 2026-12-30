/**
 * The figures at the top of an organisation's dashboard. Each one is read from
 * the organisation's own rows by /api/institutions/[id]/reports. A measure
 * with no source in the database does not belong here.
 */

export interface InstitutionTotals {
  programs: number
  /** People with a place in a cohort, each counted once. */
  active_learners: number
  team_members: number
  /** See countCohortCertificates in lib/cohorts/places.ts. */
  certificates: number
  /** Percent of cohort places completed; null when there are none. */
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
  words: { program_plural: string; learner_plural: string; cohort: string; cohort_plural: string }
): InstitutionStat[] {
  const count = (value: number | undefined) => (value === undefined ? NO_FIGURE : value.toLocaleString('en'))
  const rate = totals?.completion_rate

  const all: Record<InstitutionStatKey, Omit<InstitutionStat, 'key'>> = {
    members: { label: 'Team Members', value: count(totals?.team_members) },
    programs: { label: words.program_plural, value: count(totals?.programs) },
    learners: { label: `${words.learner_plural} in ${words.cohort_plural}`, value: count(totals?.active_learners) },
    completion: { label: `${words.cohort} Places Completed`, value: rate === null || rate === undefined ? NO_FIGURE : `${rate}%` },
    certificates: { label: `Certificates Earned in ${words.cohort_plural}`, value: count(totals?.certificates) },
  }

  const keys: InstitutionStatKey[] =
    type === 'other'
      ? ['members', 'programs', 'learners', 'certificates']
      : ['learners', 'programs', 'completion', 'certificates']

  return keys.map((key) => ({ key, ...all[key] }))
}
