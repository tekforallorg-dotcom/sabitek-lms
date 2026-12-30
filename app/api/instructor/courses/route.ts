import { NextRequest } from 'next/server'
import { loadCourseList } from '@/lib/instructor-home/load.server'
import { respond } from '@/lib/instructor-home/respond.server'

/**
 * The instructor's courses, for the course list, the menu and the search. Its
 * own route, so that a register that cannot be read never stands between an
 * instructor and their courses.
 */
export async function GET(request: NextRequest) {
  return respond(request, 'your courses', loadCourseList)
}
