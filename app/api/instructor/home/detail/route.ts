import { NextRequest } from 'next/server'
import { requireActiveUser } from '@/lib/api-auth'
import { HomeError, loadLearnerDetail, loadLessonDetail } from '@/lib/instructor-home/load.server'
import { respond } from '@/lib/instructor-home/respond.server'

/**
 * What the side column adds when an instructor opens one learner or one lesson.
 * Asked for only then: 400 learners' quiz histories do not travel with the page.
 *
 * GET /api/instructor/home/detail?courseId=&learnerId=   quiz attempts and dates
 * GET /api/instructor/home/detail?courseId=&lessonId=    results per question
 */
export async function GET(request: NextRequest) {
  const auth = await requireActiveUser(request)
  if ('error' in auth) return auth.error

  return respond('this record', async () => {
    const params = request.nextUrl.searchParams
    const courseId = params.get('courseId')
    const learnerId = params.get('learnerId')
    const lessonId = params.get('lessonId')
    if (!courseId || !learnerId === !lessonId) {
      throw new HomeError('courseId and one of learnerId or lessonId required', 400)
    }
    return learnerId
      ? loadLearnerDetail(auth, courseId, learnerId)
      : loadLessonDetail(auth, courseId, lessonId!)
  })
}
