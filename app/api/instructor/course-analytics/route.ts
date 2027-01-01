import { NextRequest, NextResponse } from 'next/server'
import { requireActiveUser } from '@/lib/api-auth'
import { respond } from '@/lib/instructor-home/respond.server'
import { loadCourseResults } from '@/lib/instructor-home/results.server'

/**
 * How one course is going: each learner's place, and how its quizzes went.
 *
 * GET /api/instructor/course-analytics?slug=
 *
 * An active account only, and the course's own instructor only. Names, never
 * addresses; which answers were wrong, never which answer is right.
 */
export async function GET(request: NextRequest) {
  const auth = await requireActiveUser(request)
  if ('error' in auth) return auth.error

  const slug = request.nextUrl.searchParams.get('slug')
  if (!slug) return NextResponse.json({ error: 'slug required' }, { status: 400 })
  return respond('the course results', () => loadCourseResults(auth, slug))
}
