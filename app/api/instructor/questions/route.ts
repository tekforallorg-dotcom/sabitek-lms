import { NextRequest } from 'next/server'
import { loadInbox } from '@/lib/instructor-home/load.server'
import { respond } from '@/lib/instructor-home/respond.server'

/**
 * Instructor questions inbox. The database lets an instructor read only
 * answered questions and their own, so the ones that are waiting come from
 * here, twenty at a time.
 *
 * GET /api/instructor/questions?courseId=&show=answered&after=
 *
 *   courseId  one course; without it, all of the instructor's own
 *   show      "answered" for those; otherwise the ones waiting for an answer
 *   after     where the last page ended
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  return respond(request, 'the questions', (viewer) =>
    loadInbox(viewer, {
      courseId: params.get('courseId'),
      answered: params.get('show') === 'answered',
      after: params.get('after'),
    })
  )
}
