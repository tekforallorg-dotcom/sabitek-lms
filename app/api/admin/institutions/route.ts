import { NextRequest } from 'next/server'
import { validateQuery } from '@/lib/validations'
import { institutionQuerySchema } from '@/lib/validations/institution'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { requireSuperAdmin } from '@/lib/api-auth'
import { supabaseAdmin } from '@/lib/supabase-admin'


/**
 * GET /api/admin/institutions
 * List all institutions (platform admin only)
 */
export async function GET(request: NextRequest) {
  try {
    // 1. An active platform admin
    const auth = await requireSuperAdmin(request)
    if ('error' in auth) return auth.error

    // 3. Validate query params
    const queryValidation = validateQuery(
      institutionQuerySchema,
      request.nextUrl.searchParams
    )
    if (!queryValidation.success) return queryValidation.error

    const { page, limit, status, type, search } = queryValidation.data
    const offset = (page - 1) * limit

    // 4. Build query
    let query = supabaseAdmin
      .from('institutions')
      .select(`
        *,
        creator:users!created_by(id, full_name, email),
        reviewer:users!reviewed_by(id, full_name, email),
        member_count:institution_members(count)
      `, { count: 'exact' })

    if (status) query = query.eq('status', status)
    if (type) query = query.eq('type', type)
    if (search) query = query.ilike('name', `%${search}%`)

    query = query
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)

    const { data: institutions, error, count } = await query

    if (error) {
      console.error('Error fetching institutions:', error)
      return ApiErrors.internal('Failed to fetch institutions')
    }

    // Transform member_count from array to number
    const transformed = (institutions || []).map(inst => ({
      ...inst,
      member_count: inst.member_count?.[0]?.count || 0,
    }))

    return apiSuccess({
      institutions: transformed,
      total: count || 0,
      page,
      limit,
    })

  } catch (error) {
    console.error('Admin institutions GET error:', error)
    return ApiErrors.internal()
  }
}