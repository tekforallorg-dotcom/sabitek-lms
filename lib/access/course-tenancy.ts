import { supabaseAdmin } from '@/lib/supabase-admin'
import { maySeeCourse } from './course-open.server'

/** May this person see the course? By id, and no when it could not be read: for AI and quiz routes. */
export async function canAccessCourseContent(userId: string, courseId: string): Promise<boolean> {
  try {
    const { data: course } = await supabaseAdmin
      .from('courses')
      .select('id, status, instructor_id, institution_id, is_free, price')
      .eq('id', courseId)
      .maybeSingle()
    return course !== null && (await maySeeCourse(userId, course))
  } catch {
    return false
  }
}
