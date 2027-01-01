import { NextRequest } from 'next/server'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { extractBearerToken } from '@/lib/validations'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { homeOf } from '@/lib/route-access'
import { loadAreaFacts } from '@/lib/route-access.server'

const ROLE_NAMES: Record<string, string> = {
  institution_admin: 'Institution Admin',
  program_manager: 'Program Manager',
  facilitator: 'Facilitator',
  instructor: 'Instructor',
  viewer: 'Viewer',
}


/**
 * GET /api/auth/resolve-route
 *
 * Returns the correct post-login redirect path AND display role
 * for the authenticated user. Uses service role to bypass RLS.
 */
export async function GET(request: NextRequest) {
  try {
    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) return ApiErrors.unauthorized()

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) return ApiErrors.unauthorized()

    const [facts, membership] = await Promise.all([
      loadAreaFacts(user.id),
      // The newest, as the school's own pages have it.
      supabaseAdmin
        .from('institution_members')
        .select('role, institution:institutions!inner(name)')
        .eq('user_id', user.id)
        .eq('status', 'active')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ])

    // A failed lookup must not be answered as "this person is a learner": the
    // browser would take that as their confirmed home. Say it failed, so the
    // browser keeps what it had and asks again.
    if (!facts || membership.error) {
      console.error('resolve-route lookup failed:', membership.error)
      return ApiErrors.internal('Could not resolve the home route')
    }

    const school = facts.isSuperAdmin ? null : membership.data
    return apiSuccess({
      route: homeOf(facts),
      display_role: facts.isSuperAdmin
        ? 'Platform Admin'
        : (school && ROLE_NAMES[school.role]) || (facts.role === 'instructor' ? 'Instructor' : 'Learner'),
      institution_name: school?.institution.name ?? null,
    })
  } catch (error) {
    console.error('GET /api/auth/resolve-route error:', error)
    return ApiErrors.internal('Could not resolve the home route')
  }
}