import { supabaseAdmin } from '@/lib/supabase-admin'
import { must, type CourseFacts } from '@/lib/access/course-open.server'
import type { CourseAccessType } from '@/lib/course-access'

/**
 * Whether somebody bought a course, and which of their cohorts have it. May
 * they go on learning, how did they get the course, and is it still locked
 * behind an earlier one: each of those used to read the same four tables for
 * itself. A route that asks more than one reads this once and hands it on.
 */
export interface CourseCover {
  bought: boolean
  /** Their places, now or finished, in cohorts whose programme has this course. */
  places: { status: string; cohorts: { status: string | null; program_id: string } }[]
}

const isFree = (course: CourseFacts) => course.is_free === true || !course.price

/** False when no answer about this person and course can depend on the cover. */
export function needsCover(userId: string, course: CourseFacts): boolean {
  return course.instructor_id !== userId && !(isFree(course) && !course.institution_id)
}

/** Throws when something could not be read: that is an error to report, not an answer. */
export async function readCourseCover(userId: string, courseId: string): Promise<CourseCover> {
  const [places, purchases] = await Promise.all([
    supabaseAdmin
      .from('cohort_members')
      .select('status, cohorts!inner(status, program_id)')
      .eq('user_id', userId)
      .in('status', ['active', 'completed'])
      .then(must),
    supabaseAdmin
      .from('course_purchases')
      .select('id')
      .eq('user_id', userId)
      .eq('course_id', courseId)
      .eq('status', 'successful')
      .limit(1)
      .then(must),
  ])
  const programIds = [...new Set((places ?? []).map((place) => place.cohorts.program_id))]
  const rows =
    programIds.length === 0
      ? []
      : must(await supabaseAdmin.from('program_courses').select('program_id').eq('course_id', courseId).in('program_id', programIds))
  const having = new Set((rows ?? []).map((row) => row.program_id))
  return {
    bought: (purchases ?? []).length > 0,
    places: (places ?? []).filter((place) => having.has(place.cohorts.program_id)),
  }
}

/** The same answer as `checkCourseAccess` in lib/course-access.ts, from facts already read. */
export function accessTypeOf(course: CourseFacts, cover: CourseCover | null): CourseAccessType {
  if (isFree(course)) return 'free'
  if (cover?.bought) return 'purchased'
  return cover?.places.some((place) => place.cohorts.status === 'active') ? 'cohort_sponsored' : 'none'
}

/**
 * Does the order of a programme hold for this person in this course? Only when
 * a cohort pays for it: what costs nothing or was bought is open whatever comes
 * before it, and nobody is held up in a course of their own. Asked by the home,
 * "continue" and the locks of a single lesson; the loaders of the course page and
 * the lesson page say the same in their own words (tests/learner-home.test.ts
 * holds them together).
 */
export function followsProgramOrder(userId: string, course: CourseFacts, cover: CourseCover | null): boolean {
  return course.instructor_id !== userId && accessTypeOf(course, cover) === 'cohort_sponsored'
}

/** The programmes whose order of courses applies to this person: those of the cohorts they are in now. */
export function programsInPlay(cover: CourseCover | null): string[] {
  const now = (cover?.places ?? []).filter((place) => place.status === 'active')
  return [...new Set(now.map((place) => place.cohorts.program_id))]
}
