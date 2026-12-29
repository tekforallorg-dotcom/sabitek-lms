import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/api-auth'
import { HomeError, loadLearnerDetail, loadLessonDetail } from '@/lib/instructor-home/load.server'

/**
 * What the side column adds when an instructor opens one learner or one lesson.
 * Asked for only then: 400 learners' quiz histories do not travel with the page.
 *
 * GET /api/instructor/home/detail?courseId=&learnerId=   quiz attempts and dates
 * GET /api/instructor/home/detail?courseId=&lessonId=    results per question
 */
export async function GET(request: NextRequest) {
  const auth = await requireUser(request)
  if ('error' in auth) return auth.error

  try {
    const params = request.nextUrl.searchParams
    const courseId = params.get('courseId')
    const learnerId = params.get('learnerId')
    const lessonId = params.get('lessonId')
    if (!courseId || !learnerId === !lessonId) {
      return NextResponse.json({ error: 'courseId and one of learnerId or lessonId required' }, { status: 400 })
    }
    const detail = learnerId
      ? await loadLearnerDetail(auth.user.id, courseId, learnerId)
      : await loadLessonDetail(auth.user.id, courseId, lessonId!)
    return NextResponse.json(detail, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    if (error instanceof HomeError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error('instructor home detail error:', error)
    return NextResponse.json({ error: 'Failed to load this record' }, { status: 500 })
  }
}
