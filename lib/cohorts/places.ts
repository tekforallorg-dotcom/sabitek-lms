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
  /** Set when the learner got in; empty for people only invited or waiting for approval. */
  joined_at: string | null
}

type PlaceState = Pick<CohortPlace, 'status' | 'completed_at'>

/** Is this a learner in the cohort now, finished or not? Not: invited, waiting, removed, withdrawn. */
export const isPlace = (m: PlaceState) => m.status === 'active' || m.status === 'completed'

/** Has the learner in this place finished the program? */
export const isCompletedPlace = (m: PlaceState) => isPlace(m) && (m.status === 'completed' || !!m.completed_at)

export interface PlaceFigures {
  places: number
  completed: number
  /** Percent of places completed; null when there are none. */
  completion_rate: number | null
}

export function placeFigures(members: PlaceState[]): PlaceFigures {
  const places = members.filter(isPlace).length
  const completed = members.filter(isCompletedPlace).length
  return { places, completed, completion_rate: places > 0 ? Math.round((completed / places) * 100) : null }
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
 * organisation's cohorts, the certificate is for that cohort's program, for a
 * course in that program or for a course the organisation owns, and it was
 * issued on or after the day they joined that cohort. Each counts once.
 */
export function countCohortCertificates(
  certificates: EarnedCertificate[],
  members: Pick<CohortPlace, 'user_id' | 'cohort_id' | 'joined_at'>[],
  organisation: {
    programOfCohort: Map<string, string>
    coursesOfProgram: Map<string, Set<string>>
    ownCourses: Set<string>
  }
): number {
  const joins = new Map<string, { program: string | undefined; since: number }[]>()
  for (const m of members) {
    if (!m.joined_at) continue
    const list = joins.get(m.user_id) ?? []
    list.push({ program: organisation.programOfCohort.get(m.cohort_id), since: Date.parse(m.joined_at) })
    joins.set(m.user_id, list)
  }

  const counted = new Set<string>()
  for (const c of certificates) {
    const issued = Date.parse(c.issued_at)
    const earnedHere = (joins.get(c.user_id) ?? []).some(({ program, since }) => {
      if (issued < since) return false
      if (c.program_id && c.program_id === program) return true
      if (!c.course_id) return false
      return (
        organisation.ownCourses.has(c.course_id) ||
        (!!program && !!organisation.coursesOfProgram.get(program)?.has(c.course_id))
      )
    })
    if (earnedHere) counted.add(c.id)
  }
  return counted.size
}
