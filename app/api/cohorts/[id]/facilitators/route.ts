import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireUser } from '@/lib/api-auth'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { mayInCohort, schoolOfCohort } from '@/lib/permissions.server'
import { notify } from '@/lib/notifications'
import { supabaseAdmin } from '@/lib/supabase-admin'

type RouteParams = { params: Promise<{ id: string }> }

const bodySchema = z.object({ user_id: z.string().uuid(), runs: z.boolean() })

/** GET: the school's facilitators, and which of them run this class. For those who manage classes. */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: cohortId } = await params
    const auth = await requireUser(request)
    if ('error' in auth) return auth.error
    if (!(await mayInCohort(auth.user.id, cohortId, 'manageCohorts'))) {
      return ApiErrors.forbidden('Only your school admin or programme manager can change who runs a class')
    }
    const school = (await schoolOfCohort(cohortId))!

    const [team, assigned] = await Promise.all([
      supabaseAdmin
        .from('institution_members')
        .select('user_id, user:users!institution_members_user_id_fkey(full_name, email, status)')
        .eq('institution_id', school)
        .eq('role', 'facilitator')
        .eq('status', 'active'),
      supabaseAdmin.from('cohort_facilitators').select('user_id').eq('cohort_id', cohortId),
    ])
    if (team.error || assigned.error) throw new Error((team.error ?? assigned.error)!.message)

    const runs = new Set(assigned.data.map((row) => row.user_id))
    return apiSuccess({
      facilitators: team.data
        .filter((one) => one.user?.status === 'active')
        .map((one) => ({
          user_id: one.user_id,
          full_name: one.user?.full_name || one.user?.email || 'Facilitator',
          email: one.user?.email ?? '',
          runs: runs.has(one.user_id),
        }))
        .sort((a, b) => a.full_name.localeCompare(b.full_name)),
    })
  } catch (error) {
    console.error('Cohort facilitators GET error:', error)
    return ApiErrors.internal('The facilitators could not be loaded. Please try again.')
  }
}

/** PUT { user_id, runs }: put a facilitator on this class, or take them off it. */
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: cohortId } = await params
    const auth = await requireUser(request)
    if ('error' in auth) return auth.error
    if (!(await mayInCohort(auth.user.id, cohortId, 'manageCohorts'))) {
      return ApiErrors.forbidden('Only your school admin or programme manager can change who runs a class')
    }
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return ApiErrors.badRequest('Choose a facilitator')
    const { user_id, runs } = parsed.data

    if (runs) {
      const { data: added, error } = await supabaseAdmin
        .from('cohort_facilitators')
        .upsert(
          { cohort_id: cohortId, user_id, added_by: auth.user.id },
          { onConflict: 'cohort_id,user_id', ignoreDuplicates: true }
        )
        .select('user_id')
      // The database takes only a facilitator of the school that has the class.
      if (error?.message.includes('not_a_facilitator_here')) {
        return ApiErrors.badRequest('They are not a facilitator at your school any more')
      }
      if (error) throw new Error(error.message)
      if (added.length > 0) {
        const { data: cohort } = await supabaseAdmin.from('cohorts').select('name').eq('id', cohortId).maybeSingle()
        notify(user_id, {
          type: 'cohort',
          title: `You now run ${cohort?.name ?? 'a class'}`,
          body: 'Open it to see its learners and approve new ones.',
          href: `/institution/cohorts/${cohortId}`,
        })
      }
    } else {
      const { error } = await supabaseAdmin
        .from('cohort_facilitators')
        .delete()
        .eq('cohort_id', cohortId)
        .eq('user_id', user_id)
      if (error) throw new Error(error.message)
    }

    await supabaseAdmin.from('audit_logs').insert({
      actor_user_id: auth.user.id,
      action: runs ? 'cohort.facilitator_added' : 'cohort.facilitator_removed',
      entity_type: 'cohort',
      entity_id: cohortId,
      after: { user_id },
    })
    return apiSuccess({ user_id, runs })
  } catch (error) {
    console.error('Cohort facilitators PUT error:', error)
    return ApiErrors.internal('That could not be saved. Please try again.')
  }
}
