import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireActiveUser } from '@/lib/api-auth'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { loadPupilToday, startToday } from '@/lib/cohorts/today.server'

/** GET: today's lesson of each class the caller is in. */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireActiveUser(request)
    if ('error' in auth) return auth.error
    return apiSuccess({ lessons: await loadPupilToday(auth.userId) })
  } catch (error) {
    console.error("Learner's today error:", error)
    return ApiErrors.internal()
  }
}

/** POST { cohort_id }: start it. Enrols them in the course when they are not yet, and says where to go. */
export async function POST(request: NextRequest) {
  try {
    const auth = await requireActiveUser(request)
    if ('error' in auth) return auth.error
    const parsed = z.object({ cohort_id: z.string().uuid() }).safeParse(await request.json().catch(() => null))
    if (!parsed.success) return ApiErrors.badRequest('Choose a class')
    const href = await startToday(auth.userId, parsed.data.cohort_id)
    if (!href) return ApiErrors.conflict('Your teacher has changed the lesson. Look again.')
    return apiSuccess({ href })
  } catch (error) {
    console.error("Learner's today start error:", error)
    return ApiErrors.internal('The lesson could not be opened. Please try again.')
  }
}
