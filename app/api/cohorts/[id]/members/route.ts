import { NextRequest } from 'next/server'
import { extractBearerToken } from '@/lib/validations'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { cohortMemberQuerySchema } from '@/lib/validations/program'
import { z } from 'zod'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { CLASS_FULL, isClassFull } from '@/lib/cohorts/full'
import { roleMayInCohort } from '@/lib/permissions.server'
import { loadCohortProgress, withProgress } from '@/lib/cohorts/member-progress'
import { isCompletedPlace } from '@/lib/cohorts/places'
import { memberCounts } from '@/lib/cohorts/member-list'
import { readAll, readCount } from '@/lib/read-all'


interface RouteParams {
  params: Promise<{ id: string }>
}

// cohort_members has four links to users, so the embed names the one it means.
const MEMBER_COLUMNS = `
  id,
  cohort_id,
  user_id,
  status,
  sponsorship,
  joined_at,
  invited_at,
  applied_at,
  last_activity_at,
  completed_at,
  invited_by,
  approved_by,
  removed_by,
  removed_at,
  created_at,
  user:users!cohort_members_user_id_fkey!inner(id, full_name, email, avatar_url)
` as const

/**
 * The text as a value for `imatch`, which finds it anywhere in a column. Each
 * character with a meaning is escaped, first for the pattern and then for the
 * quotes around it. Not `ilike`: there the data API turns every * into a
 * wildcard, and nothing escapes it.
 */
const containing = (text: string) =>
  `"${text.replace(/[\\^$.|?*+()[\]{}]/g, '\\$&').replace(/[\\"]/g, '\\$&')}"`

/**
 * GET /api/cohorts/[id]/members
 * Get members of a cohort with pagination
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: cohortId } = await params

    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      return ApiErrors.unauthorized()
    }

    // Verify cohort exists and get institution_id
    const { data: cohort, error: cohortError } = await supabaseAdmin
      .from('cohorts')
      .select(`
        id,
        program_id
      `)
      .eq('id', cohortId)
      .single()

    if (cohortError || !cohort) {
      return ApiErrors.notFound('Cohort not found')
    }

    // Get program's institution_id
    const { data: program } = await supabaseAdmin
      .from('programs')
      .select('institution_id')
      .eq('id', cohort.program_id)
      .single()

    if (!program) {
      return ApiErrors.notFound('Program not found')
    }

    // Verify user has access
    const { data: membership } = await supabaseAdmin
      .from('institution_members')
      .select('role')
      .eq('institution_id', program.institution_id)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .single()

    if (!(await roleMayInCohort(user.id, cohortId, membership?.role, 'runCohorts'))) {
      return ApiErrors.forbidden('Not authorized to view cohort members')
    }

    // Parse query params with defaults
    const { searchParams } = new URL(request.url)
    const query = cohortMemberQuerySchema.parse({
      page: searchParams.get('page') || undefined,
      limit: searchParams.get('limit') || undefined,
      status: searchParams.get('status') || undefined,
      search: searchParams.get('search') || undefined,
    })

    const { limit, status, search } = query

    // Who matches, over the whole cohort. The database does the filtering, so
    // a page is cut from the people who match and the total is all of them.
    const matching = (countOnly = false) => {
      let rows = supabaseAdmin
        .from('cohort_members')
        .select(MEMBER_COLUMNS, countOnly ? { count: 'exact', head: true } : undefined)
        .eq('cohort_id', cohortId)
      // Who has completed is not in a column: see below.
      if (status && status !== 'completed') rows = rows.eq('status', status)
      if (search?.trim()) {
        const text = containing(search.trim())
        rows = rows.or(`full_name.imatch.${text},email.imatch.${text}`, { referencedTable: 'user' })
      }
      return rows
    }

    const everyRow = await readAll(() =>
      supabaseAdmin.from('cohort_members').select('id, cohort_id, user_id, status, completed_at').eq('cohort_id', cohortId)
    )
    // Null when it could not be read: not the same as 0%.
    const progress = await loadCohortProgress([{ id: cohortId, program_id: cohort.program_id }], everyRow)
    const everyone = withProgress(everyRow, progress)
    const counts = memberCounts(everyone)

    if (status === 'completed') {
      if (counts.completed === null) return ApiErrors.internal('Failed to fetch members')
      const finished = new Set(everyone.filter(isCompletedPlace).map((m) => m.id))
      const name = (m: { user: { full_name: string | null } | null }) => m.user?.full_name ?? '\uffff'
      const found = withProgress((await readAll(() => matching())).filter((m) => finished.has(m.id)), progress).sort(
        (a, b) => name(a).localeCompare(name(b)) || (a.id < b.id ? -1 : 1)
      )
      const total_pages = Math.ceil(found.length / limit)
      const page = Math.min(query.page, Math.max(total_pages, 1))
      return apiSuccess({
        members: found.slice((page - 1) * limit, page * limit),
        pagination: { page, limit, total: found.length, total_pages },
        counts,
      })
    }

    const total = readCount(await matching(true))

    // The last page may have emptied since it was offered: give the one before it.
    const total_pages = Math.ceil(total / limit)
    const page = Math.min(query.page, Math.max(total_pages, 1))
    const offset = (page - 1) * limit

    // By name, then id: people with the same name keep one order, so nobody
    // is on two pages or on none.
    const { data: members, error: membersError } = await matching()
      .order('user(full_name)', { ascending: true, nullsFirst: false })
      .order('id')
      .range(offset, offset + limit - 1)

    if (membersError) {
      console.error('Error fetching members:', membersError)
      return ApiErrors.internal('Failed to fetch members')
    }

    return apiSuccess({
      members: withProgress(members || [], progress),
      pagination: { page, limit, total, total_pages },
      counts,
    })

  } catch (error) {
    if (error instanceof z.ZodError) {
      return ApiErrors.badRequest('Invalid query parameters: ' + error.errors.map(e => e.message).join(', '))
    }
    console.error('Cohort members GET error:', error)
    return ApiErrors.internal()
  }
}

/**
 * POST /api/cohorts/[id]/members
 * Add a member to a cohort (invite)
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: cohortId } = await params

    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      return ApiErrors.unauthorized()
    }

    // Verify cohort exists
    const { data: cohort, error: cohortError } = await supabaseAdmin
      .from('cohorts')
      .select(`
        id,
        seat_limit,
        program_id
      `)
      .eq('id', cohortId)
      .single()

    if (cohortError || !cohort) {
      return ApiErrors.notFound('Cohort not found')
    }

    // Get program's institution_id
    const { data: program } = await supabaseAdmin
      .from('programs')
      .select('institution_id')
      .eq('id', cohort.program_id)
      .single()

    if (!program) {
      return ApiErrors.notFound('Program not found')
    }

    // Verify user can manage
    const { data: membership } = await supabaseAdmin
      .from('institution_members')
      .select('role')
      .eq('institution_id', program.institution_id)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .single()

    if (!(await roleMayInCohort(user.id, cohortId, membership?.role, 'runCohorts'))) {
      return ApiErrors.forbidden('Not authorized to add members')
    }

    const body = await request.json()
    const { user_id, email, sponsorship = 'institution_sponsored' } = body

    let targetUserId = user_id

    // If email provided, find user
    if (!targetUserId && email) {
      const { data: targetUser } = await supabaseAdmin
        .from('users')
        .select('id')
        .eq('email', email)
        .single()

      if (!targetUser) {
        return ApiErrors.badRequest('User not found with this email')
      }
      targetUserId = targetUser.id
    }

    if (!targetUserId) {
      return ApiErrors.badRequest('user_id or email is required')
    }

    // Check if already a member
    const { data: existing } = await supabaseAdmin
      .from('cohort_members')
      .select('id, status')
      .eq('cohort_id', cohortId)
      .eq('user_id', targetUserId)
      .single()

    if (existing) {
      if (['active', 'invited', 'pending_approval'].includes(existing.status)) {
        return ApiErrors.badRequest('User is already a member or has a pending invitation')
      }
      // Re-invite if previously removed/withdrawn
      const { data: updated, error: updateError } = await supabaseAdmin
        .from('cohort_members')
        .update({
          status: 'invited',
          invited_by: user.id,
          removed_by: null,
          removed_at: null,
        })
        .eq('id', existing.id)
        .select()
        .single()

      if (isClassFull(updateError)) return ApiErrors.badRequest('This class has no seats left')
      if (updateError) {
        return ApiErrors.internal('Failed to re-invite member')
      }

      return apiSuccess(updated)
    }

    // Check seat limit
    if (cohort.seat_limit) {
      const { count } = await supabaseAdmin
        .from('cohort_members')
        .select('id', { count: 'exact' })
        .eq('cohort_id', cohortId)
        .in('status', ['active', 'invited', 'pending_approval'])

      if ((count || 0) >= cohort.seat_limit) {
        return ApiErrors.badRequest('Cohort has reached its seat limit')
      }
    }

    // Create member
    const { data: member, error: createError } = await supabaseAdmin
      .from('cohort_members')
      .insert({
        cohort_id: cohortId,
        user_id: targetUserId,
        status: 'invited',
        sponsorship,
        invited_by: user.id,
      })
      .select()
      .single()

    if (isClassFull(createError)) return ApiErrors.badRequest('This class has no seats left')
    if (createError) {
      console.error('Error creating member:', createError)
      return ApiErrors.internal('Failed to add member')
    }

    return apiSuccess(member)

  } catch (error) {
    console.error('Cohort members POST error:', error)
    return ApiErrors.internal()
  }
}