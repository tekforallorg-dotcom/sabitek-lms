import { staffMay } from '@/lib/permissions'

/**
 * Which courses somebody is shown in lists. The owner's rule (January 2027):
 * everybody sees the courses their own work is about.
 *
 *   platform admin        every published course
 *   school admin, manager their school's courses, and the public ones a programme can use
 *   facilitator           the courses of their school's programmes
 *   instructor            their own courses
 *   viewer                none
 *   learner               the courses of their cohorts
 *
 * Everybody also keeps what they have already joined. A learner who was here
 * before the rule and is in no cohort still sees the public courses; one who
 * came after it waits for a cohort.
 *
 * A public course is still public: its teacher can send somebody the link.
 * This is about what is offered, not about what is secret (see course-open).
 */
export const LEARNERS_KEEP_PUBLIC_BEFORE = '2027-01-02T00:00:00Z'

export interface CataloguePerson {
  isAdmin: boolean
  role: string | null
  createdAt: string | null
  /** Active places on school teams. */
  staff: { role: string; institutionId: string }[]
  /** In a cohort now, or finished with one. */
  cohorts: number
}

export interface CatalogueScope {
  everything: boolean
  public: boolean
  /** Every published course of these schools. */
  schools: string[]
  /** The courses in these schools' programmes. */
  programsOf: string[]
  /** What a page says when the list is empty. */
  empty: 'none' | 'own' | 'waiting' | 'not-yours'
}

export function catalogueScope(person: CataloguePerson): CatalogueScope {
  const at = (may: (role: string) => boolean) => [...new Set(person.staff.filter((s) => may(s.role)).map((s) => s.institutionId))]
  const managing = at((role) => staffMay(role, 'seeCourseLibrary'))
  const running = at((role) => staffMay(role, 'seePrograms')).filter((id) => !managing.includes(id))
  const teaches = person.role === 'instructor' || person.staff.some((s) => s.role === 'instructor')
  const learnsAlone = !teaches && person.staff.length === 0 && person.cohorts === 0
  const wasHere = person.createdAt !== null && Date.parse(person.createdAt) < Date.parse(LEARNERS_KEEP_PUBLIC_BEFORE)

  return {
    everything: person.isAdmin,
    public: managing.length > 0 || (learnsAlone && wasHere),
    schools: managing,
    programsOf: running,
    empty: teaches ? 'own' : person.cohorts > 0 ? 'none' : person.staff.length > 0 ? 'not-yours' : 'waiting',
  }
}
