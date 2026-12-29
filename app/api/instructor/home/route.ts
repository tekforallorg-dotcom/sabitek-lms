import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/api-auth'
import { HomeError, loadInstructorHome } from '@/lib/instructor-home/load.server'

/**
 * Everything the instructor's home page draws, in one answer: their courses,
 * and for the selected course its lessons in order, where every learner stands
 * at each of them, and what changed recently.
 *
 * GET /api/instructor/home?courseId=  (no courseId: the course learners used last)
 *
 * The course's own instructor or a super admin only, checked for every id.
 */
export async function GET(request: NextRequest) {
  const auth = await requireUser(request)
  if ('error' in auth) return auth.error

  try {
    const courseId = request.nextUrl.searchParams.get('courseId')
    const home = await loadInstructorHome(auth.user.id, courseId)
    // Learners' records: never kept by a shared cache or the browser's disk.
    return NextResponse.json(home, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    if (error instanceof HomeError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error('instructor home error:', error)
    return NextResponse.json({ error: 'Failed to load the course' }, { status: 500 })
  }
}
