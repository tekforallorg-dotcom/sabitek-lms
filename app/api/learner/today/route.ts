import { NextRequest } from 'next/server'
import { requireUser } from '@/lib/api-auth'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { loadPupilToday } from '@/lib/cohorts/today.server'

/** GET: today's lesson of each class the caller is in. */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request)
    if ('error' in auth) return auth.error
    return apiSuccess({ lessons: await loadPupilToday(auth.user.id) })
  } catch (error) {
    console.error("Learner's today error:", error)
    return ApiErrors.internal()
  }
}
