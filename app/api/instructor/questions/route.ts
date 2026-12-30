import { NextRequest } from 'next/server'
import { requireActiveUser } from '@/lib/api-auth'
import { loadInbox } from '@/lib/instructor-home/load.server'
import { respond } from '@/lib/instructor-home/respond.server'

/**
 * Instructor questions inbox. The database lets an instructor read only
 * answered questions and their own, so the ones that are waiting come from
 * here, always from the first.
 *
 * GET /api/instructor/questions?courseId=&show=answered&size=
 *
 *   courseId  one course; without it, all of the instructor's own
 *   show      "answered" for those; otherwise the ones waiting for an answer
 *   size      how many, twenty or more
 */
export async function GET(request: NextRequest) {
  const auth = await requireActiveUser(request)
  if ('error' in auth) return auth.error

  const params = request.nextUrl.searchParams
  return respond('the questions', () =>
    loadInbox(auth, {
      courseId: params.get('courseId'),
      answered: params.get('show') === 'answered',
      size: Number(params.get('size')),
    })
  )
}
