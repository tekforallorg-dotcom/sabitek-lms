import { NextRequest } from 'next/server'
import { extractBearerToken } from '@/lib/validations'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { sendCourseInLibraryEmail } from '@/lib/email'
import { supabaseAdmin } from '@/lib/supabase-admin'


/**
 * After an institution instructor publishes, ping the institution admins
 * (bell + email) so the course gets attached to a program instead of
 * sitting unnoticed in the Course Library.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) return ApiErrors.unauthorized()

    const { data: { user } } = await supabaseAdmin.auth.getUser(token)
    if (!user) return ApiErrors.unauthorized()

    const { data: course } = await supabaseAdmin
      .from('courses')
      .select('id, title, status, instructor_id, institution_id, instructor:users!courses_instructor_id_fkey(full_name)')
      .eq('id', id)
      .single()

    if (!course || course.instructor_id !== user.id) return ApiErrors.notFound('Course not found')
    if (!course.institution_id || course.status !== 'published') {
      return apiSuccess({ notified: 0 })
    }

    const { data: admins, error: adminsError } = await supabaseAdmin
      .from('institution_members')
      .select('user_id, user:users!institution_members_user_id_fkey(email, full_name)')
      .eq('institution_id', course.institution_id)
      .eq('role', 'institution_admin')
      .eq('status', 'active')
    if (adminsError) throw new Error(adminsError.message)

    const instructor: any = Array.isArray(course.instructor) ? course.instructor[0] : course.instructor
    const instructorName = instructor?.full_name || 'An instructor'

    // Waited for, so the teacher hears what really happened. An admin counts as
    // told when the bell or the email reached them.
    const told = await Promise.all(
      admins.map(async (admin) => {
        const adminUser: any = Array.isArray(admin.user) ? admin.user[0] : admin.user
        const [bell, email] = await Promise.all([
          supabaseAdmin.from('notifications').insert({
            user_id: admin.user_id,
            type: 'system',
            title: 'New course in your Library',
            body: `${instructorName} published "${course.title}". Add it to a program to run it with cohorts.`,
            href: '/institution/courses',
          }),
          adminUser?.email
            ? sendCourseInLibraryEmail({
                to: adminUser.email,
                adminName: adminUser.full_name || 'there',
                instructorName,
                courseTitle: course.title,
              })
            : { success: false },
        ])
        if (bell.error) console.error('publish notification failed:', bell.error.message)
        return !bell.error || email.success
      })
    )
    const notified = told.filter(Boolean).length

    return apiSuccess({ notified })
  } catch (error) {
    console.error('notify-published error:', error)
    return ApiErrors.internal()
  }
}
