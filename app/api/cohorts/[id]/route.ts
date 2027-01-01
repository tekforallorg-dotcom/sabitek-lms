import { NextRequest } from 'next/server'
import { extractBearerToken } from '@/lib/validations'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { updateCohortSchema } from '@/lib/validations/program'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isSchoolOpen, roleMayInCohort } from '@/lib/permissions.server'
import { staffMay } from '@/lib/permissions'
import { loadCohortMemberProgress, memberKey } from '@/lib/cohorts/member-progress'
import { isPlace, placeFigures } from '@/lib/cohorts/places'
import { readAll } from '@/lib/read-all'


interface RouteParams {
  params: Promise<{ id: string }>
}

/**
 * GET /api/cohorts/[id]
 * Get a single cohort with details
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params

    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      return ApiErrors.unauthorized()
    }

    // First fetch the cohort with program info
    const { data: cohort, error } = await supabaseAdmin
      .from('cohorts')
      .select(`
        *,
        program:programs(
          id,
          name,
          slug,
          institution_id,
          institution:institutions(id, name, slug, logo_url)
        )
      `)
      .eq('id', id)
      .single()

    if (error || !cohort) {
      console.error('Cohort fetch error:', error)
      return ApiErrors.notFound('Cohort not found')
    }

    // Verify user has access
    const { data: membership } = await supabaseAdmin
      .from('institution_members')
      .select('role')
      .eq('institution_id', cohort.program.institution_id)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .single()

    // Check if user is a cohort member
    const { data: userMembership } = await supabaseAdmin
      .from('cohort_members')
      .select('id')
      .eq('cohort_id', id)
      .eq('user_id', user.id)
      // Somebody taken off the class is not in it.
      .in('status', ['active', 'completed', 'invited', 'pending_approval'])
      .maybeSingle()

    const runsIt = await roleMayInCohort(user.id, id, membership?.role, 'runCohorts')
    if (!runsIt && !userMembership) {
      return ApiErrors.forbidden('Not authorized to view this cohort')
    }

    // Every member, however many: the figures below are counted from these.
    const members = await readAll(() =>
      supabaseAdmin
        .from('cohort_members')
        .select(`
          id,
          user_id,
          status,
          sponsorship,
          progress_pct,
          joined_at,
          completed_at
        `)
        .eq('cohort_id', id)
    ).catch((membersError) => {
      console.error('Members fetch error:', membersError)
      return null
    })

    // progress_pct is a column nothing writes; fill it from real course progress.
    // Null when that could not be read: not the same as 0%.
    const memberProgress = await loadCohortMemberProgress(
      [{ id, program_id: cohort.program_id }],
      (members || []).map((m) => ({ cohort_id: id, user_id: m.user_id }))
    )
    for (const m of members || []) {
      m.progress_pct = memberProgress ? memberProgress.get(memberKey(id, m.user_id)) ?? 0 : null
    }

    // The class list is for the organisation's staff. A learner gets their own
    // row; the figures below are of the whole class for both.
    const shown = (members || []).filter((m) => runsIt || m.user_id === user.id)
    const { data: users } = shown.length > 0
      ? await supabaseAdmin
          .from('users')
          .select('id, full_name, email, avatar_url')
          .in('id', shown.map((m) => m.user_id))
      : { data: [] }
    const usersMap = new Map((users || []).map((u) => [u.id, u]))

    // Calculate stats. Completed and average progress as in the organisation's report.
    const everyone = members || []
    const places = everyone.filter(isPlace)
    const stats = {
      member_count: everyone.length,
      active_count: everyone.filter((m) => m.status === 'active').length,
      // Null when the members could not be read: not the same as none.
      completed_count: members === null ? null : placeFigures(everyone).completed,
      pending_count: everyone.filter((m) =>
        ['pending_approval', 'invited'].includes(m.status)
      ).length,
      average_progress: !memberProgress || members === null
        ? null
        : places.length > 0
          ? places.reduce((sum, m) => sum + (m.progress_pct || 0), 0) / places.length
          : 0,
    }

    // The code opens the class to whoever has it: for those who run it.
    const { access_code, ...withoutCode } = cohort
    return apiSuccess({
      ...withoutCode,
      ...(runsIt && { access_code }),
      can_run: runsIt,
      can_manage: staffMay(membership?.role, 'manageCohorts'),
      cohort_members: shown.map((m) => ({ ...m, user: usersMap.get(m.user_id) || null })),
      stats,
    })

  } catch (error) {
    console.error('Cohort GET error:', error)
    return ApiErrors.internal()
  }
}

const NOT_EMPTY = 'The program can only be changed while the cohort is a draft with nobody in it.'
const OTHER_SCHOOL = 'Choose a program of the same school.'
const NAME_TAKEN = 'That program already has a cohort with this name. Create a new cohort there instead.'

/** What stands in the way of moving a cohort to another program, in words for the page; null: nothing. */
async function whyNotMove(
  cohort: { id: string; status: string; program: { institution_id: string } },
  programId: string
): Promise<string | null> {
  const [people, program] = await Promise.all([
    supabaseAdmin.from('cohort_members').select('id').eq('cohort_id', cohort.id).limit(1),
    supabaseAdmin.from('programs').select('institution_id, status').eq('id', programId).maybeSingle(),
  ])
  const error = people.error ?? program.error
  if (error) throw new Error(error.message)
  if (cohort.status !== 'draft' || people.data!.length > 0) return NOT_EMPTY
  if (program.data?.institution_id !== cohort.program.institution_id) return OTHER_SCHOOL
  return program.data.status === 'archived' ? 'That program is archived. Choose another one.' : null
}

/**
 * PATCH /api/cohorts/[id]
 * Update a cohort
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params

    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      return ApiErrors.unauthorized()
    }

    // Fetch existing cohort
    const { data: existingCohort, error: fetchError } = await supabaseAdmin
      .from('cohorts')
      .select(`
        *,
        program:programs(institution_id)
      `)
      .eq('id', id)
      .single()

    if (fetchError || !existingCohort) {
      return ApiErrors.notFound('Cohort not found')
    }

    // Verify user can manage
    const { data: membership } = await supabaseAdmin
      .from('institution_members')
      .select('role')
      .eq('institution_id', existingCohort.program.institution_id)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .single()

    if (!staffMay(membership?.role, 'manageCohorts')) {
      return ApiErrors.forbidden('Not authorized to update this cohort')
    }
    if (!(await isSchoolOpen(existingCohort.program.institution_id))) {
      return ApiErrors.forbidden('Your school is still waiting for approval. This opens once it is approved.')
    }

    const body = await request.json()
    const validatedData = updateCohortSchema.parse(body)

    if (validatedData.program_id && validatedData.program_id !== existingCohort.program_id) {
      const refusal = await whyNotMove(existingCohort, validatedData.program_id)
      if (refusal) return ApiErrors.conflict(refusal)
    }

    const { data: cohort, error } = await supabaseAdmin
      .from('cohorts')
      .update({
        ...validatedData,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select(`
        *,
        program:programs(id, name, slug, institution_id)
      `)
      .single()

    if (error?.message.includes('seats_taken')) {
      return ApiErrors.badRequest(`${error.details} learners already have a place in this class. Remove some first, or set the limit to ${error.details} or more.`)
    }
    if (error) {
      console.error('Error updating cohort:', error)
      // The database looks once more, with the class locked (cohorts_keep_program).
      if (error.message?.includes('cohort_not_empty')) return ApiErrors.conflict(NOT_EMPTY)
      if (error.message?.includes('program_of_other_school')) return ApiErrors.conflict(OTHER_SCHOOL)
      if (validatedData.program_id && error.code === '23505') return ApiErrors.conflict(NAME_TAKEN)
      return ApiErrors.internal('Failed to update cohort')
    }

    // Audit log
    try {
      await supabaseAdmin.from('audit_logs').insert({
        actor_user_id: user.id,
        action: 'cohort.updated',
        entity_type: 'cohort',
        entity_id: cohort.id,
        before: existingCohort,
        after: cohort,
      })
    } catch (auditErr) {
      console.log('Audit log insert failed (non-fatal):', auditErr)
    }

    return apiSuccess(cohort)

  } catch (error) {
    if (error instanceof Error && error.name === 'ZodError') {
      return ApiErrors.badRequest('Invalid input')
    }
    console.error('Cohort PATCH error:', error)
    return ApiErrors.internal()
  }
}

/**
 * DELETE /api/cohorts/[id]
 * Archive a cohort
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params

    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      return ApiErrors.unauthorized()
    }

    const { data: existingCohort, error: fetchError } = await supabaseAdmin
      .from('cohorts')
      .select(`*, program:programs(institution_id)`)
      .eq('id', id)
      .single()

    if (fetchError || !existingCohort) {
      return ApiErrors.notFound('Cohort not found')
    }

    const { data: membership } = await supabaseAdmin
      .from('institution_members')
      .select('role')
      .eq('institution_id', existingCohort.program.institution_id)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .single()

    if (!staffMay(membership?.role, 'manageCohorts')) {
      return ApiErrors.forbidden('Not authorized to delete this cohort')
    }

    // Soft delete
    const { error } = await supabaseAdmin
      .from('cohorts')
      .update({
        status: 'archived',
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)

    if (error) {
      console.error('Error archiving cohort:', error)
      return ApiErrors.internal('Failed to archive cohort')
    }

    try {
      await supabaseAdmin.from('audit_logs').insert({
        actor_user_id: user.id,
        action: 'cohort.archived',
        entity_type: 'cohort',
        entity_id: id,
        before: existingCohort,
      })
    } catch (auditErr) {
      console.log('Audit log insert failed (non-fatal):', auditErr)
    }

    return apiSuccess({ message: 'Cohort archived successfully' })

  } catch (error) {
    console.error('Cohort DELETE error:', error)
    return ApiErrors.internal()
  }
}