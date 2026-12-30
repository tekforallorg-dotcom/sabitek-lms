import { NextRequest } from 'next/server'
import { requireActiveUser } from '@/lib/api-auth'
import { loadCourseList } from '@/lib/instructor-home/load.server'
import { respond } from '@/lib/instructor-home/respond.server'

/**
 * The instructor's courses, for the course cards and the choice of course. Its
 * own route, so that a register that cannot be read never stands between an
 * instructor and their courses.
 */
export async function GET(request: NextRequest) {
  const auth = await requireActiveUser(request)
  if ('error' in auth) return auth.error

  return respond('your courses', () => loadCourseList(auth))
}
