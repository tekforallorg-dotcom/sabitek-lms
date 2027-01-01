import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireActiveUser } from '@/lib/api-auth'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { schoolDay } from '@/lib/cohorts/today'
import { loadClassToday } from '@/lib/cohorts/today.server'
import { mayInCohort } from '@/lib/permissions.server'
import { supabaseAdmin } from '@/lib/supabase-admin'

type RouteParams = { params: Promise<{ id: string }> }

const bodySchema = z.object({ lesson_id: z.string().uuid().nullable() })

async function classFor(request: NextRequest, cohortId: string) {
  const auth = await requireActiveUser(request)
  if ('error' in auth) return auth
  if (!(await mayInCohort(auth.userId, cohortId, 'runCohorts'))) {
    return { error: ApiErrors.forbidden('You do not run this class') }
  }
  const { data: cohort, error } = await supabaseAdmin
    .from('cohorts')
    .select('id, program_id, status')
    .eq('id', cohortId)
    .single()
  if (error) throw new Error(error.message)
  return { cohort, userId: auth.userId }
}

/** GET: today's lesson of this class, how many have opened and finished it, and what can be chosen. */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params
    const found = await classFor(request, id)
    if ('error' in found) return found.error
    return apiSuccess(await loadClassToday(id, found.cohort.program_id))
  } catch (error) {
    console.error("Today's lesson GET error:", error)
    return ApiErrors.internal("Today's lesson could not be loaded. Please try again.")
  }
}

/** PUT { lesson_id }: put a lesson on every pupil's home screen for today; null takes it off. */
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params
    const found = await classFor(request, id)
    if ('error' in found) return found.error
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return ApiErrors.badRequest('Choose a lesson')
    const { lesson_id } = parsed.data

    if (lesson_id === null) {
      const { error } = await supabaseAdmin.from('cohort_today').delete().eq('cohort_id', id)
      if (error) throw new Error(error.message)
      return apiSuccess(await loadClassToday(id, found.cohort.program_id))
    }

    if (found.cohort.status !== 'active') return ApiErrors.badRequest('Open this class first')
    const now = await loadClassToday(id, found.cohort.program_id)
    const course = now.courses.find((one) => one.lessons.some((lesson) => lesson.id === lesson_id))
    if (!course) return ApiErrors.badRequest("That lesson is not in this class's courses")
    const { error } = await supabaseAdmin.from('cohort_today').upsert(
      { cohort_id: id, lesson_id, course_id: course.id, day: schoolDay(), set_by: found.userId, set_at: new Date().toISOString() },
      { onConflict: 'cohort_id' }
    )
    if (error) throw new Error(error.message)
    return apiSuccess(await loadClassToday(id, found.cohort.program_id))
  } catch (error) {
    console.error("Today's lesson PUT error:", error)
    return ApiErrors.internal('That could not be saved. Please try again.')
  }
}
