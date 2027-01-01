import { supabaseAdmin } from '@/lib/supabase-admin'

/**
 * `users.role` lets somebody into the instructor's area wherever they work. A
 * school gives it by making them an instructor, so it goes again when the school
 * takes that away, unless they teach somewhere else or have public courses of
 * their own. Courses they wrote stay where they are.
 */
export async function matchTeachingRole(userId: string, { was, is }: { was: string | null; is: string | null }): Promise<void> {
  if (is === 'instructor') {
    const { error } = await supabaseAdmin.from('users').update({ role: 'instructor' }).eq('id', userId).eq('role', 'learner')
    if (error) throw new Error(error.message)
    return
  }
  if (was !== 'instructor') return
  const [elsewhere, ownCourses] = await Promise.all([
    supabaseAdmin.from('institution_members').select('id').eq('user_id', userId).eq('role', 'instructor').eq('status', 'active').limit(1),
    supabaseAdmin.from('courses').select('id').eq('instructor_id', userId).is('institution_id', null).limit(1),
  ])
  if (elsewhere.error || ownCourses.error) throw new Error((elsewhere.error ?? ownCourses.error)!.message)
  if (elsewhere.data.length > 0 || ownCourses.data.length > 0) return
  const { error } = await supabaseAdmin.from('users').update({ role: 'learner' }).eq('id', userId).eq('role', 'instructor')
  if (error) throw new Error(error.message)
}
