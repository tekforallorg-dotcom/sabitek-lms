import { NextRequest } from 'next/server'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { requireSuperAdmin } from '@/lib/api-auth'
import { supabaseAdmin } from '@/lib/supabase-admin'


/**
 * GET /api/admin/institutions/[id]
 * Get single institution with full details (platform admin only)
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params

    // 1. An active platform admin
    const auth = await requireSuperAdmin(request)
    if ('error' in auth) return auth.error

    // 3. Fetch institution with relations
    const { data: institution, error } = await supabaseAdmin
      .from('institutions')
      .select(`
        *,
        creator:users!created_by(id, full_name, email, avatar_url),
        reviewer:users!reviewed_by(id, full_name, email),
        members:institution_members(
          id,
          role,
          status,
          created_at,
          user:users!user_id(id, full_name, email, avatar_url)
        )
      `)
      .eq('id', id)
      .single()

    if (error || !institution) {
      return ApiErrors.notFound('Institution not found')
    }

    return apiSuccess(institution)

  } catch (error) {
    console.error('Admin institution GET error:', error)
    return ApiErrors.internal()
  }
}