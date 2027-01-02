import { supabaseAdmin } from '@/lib/supabase-admin'
import { isPlatformAdmin } from '@/lib/route-access'
import { staffMay } from '@/lib/permissions'
import type { CourseCover } from '@/lib/access/course-cover.server'

/**
 * May this person see a course, and may an enrolled learner go on with it?
 * For routes that use the service role, which the database rules do not cover.
 * Both throw when something could not be read: that is an error to report, not
 * an answer.
 */
export interface CourseFacts {
  id: string
  status: string | null
  instructor_id: string | null
  institution_id: string | null
  is_free: boolean | null
  price: number | null
}

export const must = <T>({ data, error }: { data: T; error: { message: string } | null }): T => {
  if (error) throw new Error(error.message)
  return data
}

/** In a cohort, now or finished, whose programme has this course. Somebody taken off a cohort is not. */
export async function coveredByCohort(userId: string, courseId: string): Promise<boolean> {
  const places = must(
    await supabaseAdmin
      .from('cohort_members')
      .select('cohorts!inner(program_id)')
      .eq('user_id', userId)
      .in('status', ['active', 'completed'])
  )
  const programIds = [...new Set((places ?? []).map((place) => place.cohorts.program_id))]
  if (programIds.length === 0) return false
  const rows = must(
    await supabaseAdmin.from('program_courses').select('id').eq('course_id', courseId).in('program_id', programIds).limit(1)
  )
  return (rows ?? []).length > 0
}

/**
 * Is a cohort giving them this course now: their own place is not over, and
 * neither is the cohort? That is what enrolling somebody for the first time
 * needs, here as in the browser's own rule (can_self_enroll), and no less.
 * What they enrolled in before is not asked about this (mayGoOnLearning).
 */
export async function givenByCohort(userId: string, courseId: string): Promise<boolean> {
  const places = must(
    await supabaseAdmin
      .from('cohort_members')
      .select('cohorts!inner(program_id, status)')
      .eq('user_id', userId)
      .eq('status', 'active')
  )
  const programIds = [...new Set((places ?? []).filter((place) => place.cohorts.status === 'active').map((place) => place.cohorts.program_id))]
  if (programIds.length === 0) return false
  const rows = must(
    await supabaseAdmin.from('program_courses').select('id').eq('course_id', courseId).in('program_id', programIds).limit(1)
  )
  return (rows ?? []).length > 0
}

/** Paid for, so it stays theirs whatever school or cohort they are in. */
async function bought(userId: string, courseId: string): Promise<boolean> {
  const rows = must(
    await supabaseAdmin
      .from('course_purchases')
      .select('id')
      .eq('user_id', userId)
      .eq('course_id', courseId)
      .eq('status', 'successful')
      .limit(1)
  )
  return (rows ?? []).length > 0
}

/** Runs the school this course belongs to, or its cohorts. */
async function worksWithCourse(userId: string, institutionId: string): Promise<boolean> {
  const member = must(
    await supabaseAdmin
      .from('institution_members')
      .select('role')
      .eq('institution_id', institutionId)
      .eq('user_id', userId)
      .eq('status', 'active')
      .maybeSingle()
  )
  return staffMay(member?.role, 'runCohorts')
}

async function isAdmin(userId: string): Promise<boolean> {
  return isPlatformAdmin(must(await supabaseAdmin.from('users').select('is_super_admin, status').eq('id', userId).maybeSingle()))
}

/** In a cohort that has it, or bought it. `cover` is for a route that has read it already. */
async function coveredOrBought(userId: string, courseId: string, cover?: CourseCover): Promise<boolean> {
  if (cover) return cover.bought || cover.places.length > 0
  const reasons = await Promise.all([coveredByCohort(userId, courseId), bought(userId, courseId)])
  return reasons.some(Boolean)
}

/** A course that is not published is its author's and a platform admin's only. A school's own course stays in the school. */
export async function maySeeCourse(userId: string | null, course: CourseFacts, cover?: CourseCover): Promise<boolean> {
  if (course.status === 'published' && !course.institution_id) return true
  if (!userId) return false
  if (course.instructor_id === userId) return true
  if (course.status === 'published' && course.institution_id) {
    const reasons = await Promise.all([
      worksWithCourse(userId, course.institution_id),
      coveredOrBought(userId, course.id, cover),
    ])
    if (reasons.some(Boolean)) return true
  }
  return isAdmin(userId)
}

/**
 * An enrolment says somebody was let in once. Lessons also stop when the course
 * is taken down, or when they leave the cohort that gave them the course.
 */
export async function mayGoOnLearning(userId: string, course: CourseFacts, cover?: CourseCover): Promise<boolean> {
  if (course.status !== 'published') return false
  const free = course.is_free === true || !course.price
  if (free && !course.institution_id) return true
  if (await coveredOrBought(userId, course.id, cover)) return true
  return course.institution_id ? worksWithCourse(userId, course.institution_id) : false
}
