import { NextRequest } from 'next/server'
import { extractBearerToken } from '@/lib/validations'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { mostResponsible, staffMay } from '@/lib/permissions'
import { INSTITUTION_PRIVATE_FIELDS } from '@/lib/institutions/private-fields'


/**
 * GET /api/institutions/my-membership
 * Get the current user's institution membership
 */
export async function GET(request: NextRequest) {
  try {
    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      return ApiErrors.unauthorized()
    }

    // Find user's active memberships with institution details
    const { data: memberships, error } = await supabaseAdmin
      .from('institution_members')
      .select(`
        id,
        role,
        status,
        institution_id,
        institution:institutions(*)
      `)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .order('created_at', { ascending: false })

    if (error) {
      console.error('Error fetching membership:', error)
      return ApiErrors.internal('Failed to fetch membership')
    }

    // `?for=teaching`: the school a new course belongs to, so one where they
    // teach, and not one where they only read reports.
    const teaching = new URL(request.url).searchParams.get('for') === 'teaching'
    const membership = teaching
      ? memberships.find(({ role }) => role === 'instructor') ??
        mostResponsible(memberships.filter(({ role }) => staffMay(role, 'managePrograms')))
      : mostResponsible(memberships)
    if (!membership) {
      return ApiErrors.notFound('No institution membership found')
    }

    // Contact details and our review notes are for whoever runs the school.
    const institution: Record<string, unknown> = { ...membership.institution }
    if (!staffMay(membership.role, 'editSchool')) {
      for (const field of INSTITUTION_PRIVATE_FIELDS) delete institution[field]
    }

    return apiSuccess({ ...membership, institution })

  } catch (error) {
    console.error('My membership GET error:', error)
    return ApiErrors.internal()
  }
}