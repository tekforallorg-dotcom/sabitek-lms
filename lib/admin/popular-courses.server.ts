import { isMissingFunction } from '@/lib/missing-function'
import { readAll } from '@/lib/read-all'
import { supabaseAdmin } from '@/lib/supabase-admin'

interface PopularCourse {
  id: string
  title: string
  thumbnail: string
  enrollments: number
}

interface PopularCourses {
  courses: PopularCourse[]
  /** How many courses somebody is enrolled in. */
  withEnrollments: number
}

/** The courses most people are enrolled in, of all time. Counted in the database. */
export async function popularCourses(limit: number): Promise<PopularCourses> {
  const { data, error } = await supabaseAdmin.rpc('popular_courses', { p_limit: limit })
  if (isMissingFunction(error)) return countedHere(limit)
  if (error) throw new Error(error.message)
  const answer = data as unknown as { courses: PopularCourse[]; courses_with_enrollments: number }
  return { courses: answer.courses, withEnrollments: answer.courses_with_enrollments }
}

/** Until 20270105_faster_and_setup.sql has been run: from every enrolment there is. */
async function countedHere(limit: number): Promise<PopularCourses> {
  const enrollments = await readAll(() =>
    supabaseAdmin.from('course_enrollments').select('id, course_id, courses!inner(title, thumbnail_url)')
  )
  const counts = new Map<string, PopularCourse>()
  for (const { course_id: id, courses: course } of enrollments) {
    const counted = counts.get(id) ?? { id, title: course?.title || 'Unknown Course', thumbnail: course?.thumbnail_url || '', enrollments: 0 }
    counts.set(id, { ...counted, enrollments: counted.enrollments + 1 })
  }
  const courses = [...counts.values()].sort((a, b) => b.enrollments - a.enrollments).slice(0, limit)
  return { courses, withEnrollments: counts.size }
}
