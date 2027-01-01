/**
 * What an organisation's figures count. The dashboard, the reports page and
 * its CSV all use these, so they cannot disagree. No database access.
 *
 * A place is one learner in one cohort. Someone in two cohorts has two places,
 * and can finish one and not the other.
 */

export interface CohortPlace {
  user_id: string
  cohort_id: string
  status: string
  completed_at: string | null
  /** Set when the learner got in, again on rejoining; empty for people only invited or waiting. */
  joined_at: string | null
  /** When the row was made. It stays when a learner leaves and rejoins. */
  created_at: string | null
  /** Set when the row began as an application or an invitation, before any place. */
  applied_at: string | null
  invited_at: string | null
}

/** `finished` comes from withProgress in member-progress.ts; null when it could not be read. */
type PlaceState = { status: string; finished: boolean | null }

/** Is this a learner in the cohort now, finished or not? Not: invited, waiting, removed, withdrawn. */
export const isPlace = (m: Pick<CohortPlace, 'status'>) => m.status === 'active' || m.status === 'completed'

/** Has the learner in this place finished the program? */
export const isCompletedPlace = (m: PlaceState) => isPlace(m) && m.finished === true

const TWO_WEEKS = 14 * 24 * 60 * 60 * 1000

/** Still has work to do, and has done nothing for two weeks (since joining, for somebody who has not started). */
export function isAtRisk(
  m: PlaceState & { progress_pct: number | null; last_activity_at?: string | null; joined_at: string | null },
  now = Date.now()
): boolean {
  if (!isPlace(m) || m.finished !== false || (m.progress_pct ?? 0) >= 100) return false
  const last = m.last_activity_at ?? m.joined_at
  return !last || now - Date.parse(last) > TWO_WEEKS
}

export interface PlaceFigures {
  places: number
  /** Null when who has finished could not be read. */
  completed: number | null
  /** Percent of places completed; null when there are none, or it could not be read. */
  completion_rate: number | null
}

export function placeFigures(members: PlaceState[]): PlaceFigures {
  const places = members.filter(isPlace)
  const completed = places.some((m) => m.finished === null) ? null : places.filter(isCompletedPlace).length
  return {
    places: places.length,
    completed,
    completion_rate: completed !== null && places.length > 0 ? Math.round((completed / places.length) * 100) : null,
  }
}

export interface EarnedCertificate {
  id: string
  user_id: string
  course_id: string | null
  program_id: string | null
  issued_at: string
}

/**
 * How many certificates the organisation's cohort learners earned with it.
 *
 * A certificate counts when its holder has, or had, a place in one of the
 * organisation's cohorts, it is for that cohort's program or a course in that
 * program, and it was issued neither before their start there nor before the
 * course was added to the program. Each counts once.
 *
 * Rejoining writes a new `joined_at` over the first one, but the row keeps its
 * `created_at`. For someone who joined directly, the row was made as they
 * joined, so that is their start. For someone who applied or was invited, the
 * row is older than their place, so only `joined_at` can be trusted.
 */
export function countCohortCertificates(
  certificates: EarnedCertificate[],
  members: Pick<CohortPlace, 'user_id' | 'cohort_id' | 'joined_at' | 'created_at' | 'applied_at' | 'invited_at'>[],
  organisation: {
    programOfCohort: Map<string, string>
    /** Program, then course, then when the course was added to it. */
    coursesOfProgram: Map<string, Map<string, string | null>>
  }
): number {
  const joins = new Map<string, { program: string | undefined; since: number }[]>()
  for (const m of members) {
    if (!m.joined_at) continue
    const list = joins.get(m.user_id) ?? []
    const joinedDirectly = !m.applied_at && !m.invited_at
    const since = Math.min(
      Date.parse(m.joined_at),
      Date.parse((joinedDirectly && m.created_at) || m.joined_at)
    )
    list.push({ program: organisation.programOfCohort.get(m.cohort_id), since })
    joins.set(m.user_id, list)
  }

  const counted = new Set<string>()
  for (const c of certificates) {
    const issued = Date.parse(c.issued_at)
    const earnedHere = (joins.get(c.user_id) ?? []).some(({ program, since }) => {
      if (!program || issued < since) return false
      if (c.program_id === program) return true
      const added = c.course_id ? organisation.coursesOfProgram.get(program)?.get(c.course_id) : undefined
      if (added === undefined) return false
      return added === null || issued >= Date.parse(added)
    })
    if (earnedHere) counted.add(c.id)
  }
  return counted.size
}
