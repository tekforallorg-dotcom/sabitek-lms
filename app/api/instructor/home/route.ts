import { NextRequest } from 'next/server'
import { requireActiveUser } from '@/lib/api-auth'
import { loadInstructorHome } from '@/lib/instructor-home/load.server'
import { respond } from '@/lib/instructor-home/respond.server'

/**
 * Everything the instructor's home page draws, in one answer: their courses,
 * and for the selected course its lessons in order, each learner's place, and
 * what changed recently.
 *
 * GET /api/instructor/home?courseId=  (no courseId: the course learners used last)
 *
 * An active account only, and for each course its own instructor or a super
 * admin only, checked for every id.
 */
export async function GET(request: NextRequest) {
  const auth = await requireActiveUser(request)
  if ('error' in auth) return auth.error

  return respond('the register', () =>
    loadInstructorHome(auth, request.nextUrl.searchParams.get('courseId'))
  )
}
