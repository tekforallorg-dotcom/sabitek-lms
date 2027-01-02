import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireActiveUser } from '@/lib/api-auth'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { startCourse } from '@/lib/learner/resume.server'

/** POST { course_id }: the first lesson they can open in a course of their cohort. Enrols them when they are not yet. */
export async function POST(request: NextRequest) {
  try {
    const auth = await requireActiveUser(request)
    if ('error' in auth) return auth.error
    const parsed = z.object({ course_id: z.string().uuid() }).safeParse(await request.json().catch(() => null))
    if (!parsed.success) return ApiErrors.badRequest('Choose a course')
    const href = await startCourse(auth.userId, parsed.data.course_id)
    if (!href) return ApiErrors.conflict('This has changed since you opened the page. Look again.')
    return apiSuccess({ href })
  } catch (error) {
    console.error('Start course error:', error)
    return ApiErrors.internal('The lesson could not be opened. Please try again.')
  }
}
