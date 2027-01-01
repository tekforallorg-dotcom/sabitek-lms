import { NextRequest } from 'next/server'
import { validateBody } from '@/lib/validations'
import { approveInstitutionSchema } from '@/lib/validations/institution'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { requireSuperAdmin } from '@/lib/api-auth'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { TablesUpdate } from '@/types/supabase'


/**
 * POST /api/admin/institutions/[id]/approve
 * Approve or reject an institution (platform admin only)
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params

    // 1. An active platform admin
    const auth = await requireSuperAdmin(request)
    if ('error' in auth) return auth.error

    // 3. Validate request body
    const body = await request.json()
    const validation = validateBody(approveInstitutionSchema, body)
    if (!validation.success) return validation.error

    const { status, review_notes, rejection_reason } = validation.data

    // 4. Fetch current institution
    const { data: institution, error: fetchError } = await supabaseAdmin
      .from('institutions')
      .select('*')
      .eq('id', id)
      .single()

    if (fetchError || !institution) {
      return ApiErrors.notFound('Institution not found')
    }

    // 5. Check if already processed
    if (institution.status !== 'pending') {
      return ApiErrors.conflict(`Institution already ${institution.status}`)
    }

    // 6. Build update object
    const updateData: Record<string, unknown> = {
      status,
      reviewed_by: auth.userId,
      review_notes: review_notes || null,
      updated_at: new Date().toISOString(),
    }

    if (status === 'approved') {
      updateData.verified_at = new Date().toISOString()
      updateData.rejection_reason = null
    } else if (status === 'rejected') {
      updateData.rejection_reason = rejection_reason || null
      updateData.verified_at = null
    }

    // 7. Update institution
    const { data: updated, error: updateError } = await supabaseAdmin
      .from('institutions')
      .update(updateData as TablesUpdate<'institutions'>)
      .eq('id', id)
      .select(`
        *,
        creator:users!created_by(id, full_name, email),
        reviewer:users!reviewed_by(id, full_name, email)
      `)
      .single()

    if (updateError) {
      console.error('Error updating institution:', updateError)
      return ApiErrors.internal('Failed to update institution')
    }

    // 8. Log audit
    await supabaseAdmin.from('audit_logs').insert({
      actor_user_id: auth.userId,
      action: status === 'approved' ? 'institution.approved' : 'institution.rejected',
      entity_type: 'institution',
      entity_id: id,
      before: { status: institution.status },
      after: { status, review_notes, rejection_reason },
      reason: review_notes || rejection_reason || null,
    })

    // TODO: Send email notification to institution creator

    return apiSuccess({
      ...updated,
      message: `Institution ${status} successfully`,
    })

  } catch (error) {
    console.error('Admin institution approve error:', error)
    return ApiErrors.internal()
  }
}