import { NextRequest } from 'next/server'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { extractBearerToken } from '@/lib/validations'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isPlatformAdmin } from '@/lib/route-access'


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

    // Both lookups at once: neither needs the other's answer, and this route
    // runs on every page load.
    const [profileResult, membershipResult] = await Promise.all([
      supabaseAdmin
        .from('users')
        .select('role, is_super_admin, status')
        .eq('id', user.id)
        .maybeSingle(),
      // Institution membership (bypasses RLS via service role)
      supabaseAdmin
        .from('institution_members')
        .select('role, institution:institutions!inner(name)')
        .eq('user_id', user.id)
        .eq('status', 'active')
        .in('role', ['institution_admin', 'program_manager', 'facilitator', 'instructor', 'viewer'])
        .limit(1)
        .maybeSingle(),
    ])

    // A failed lookup must not be answered as "this person is a learner": the
    // browser would take that as their confirmed home. Say it failed, so the
    // browser keeps what it had and asks again.
    if (profileResult.error || membershipResult.error) {
      console.error('resolve-route lookup failed:', profileResult.error || membershipResult.error)
      return ApiErrors.internal('Could not resolve the home route')
    }
    const adminProfile = profileResult.data
    const institutionMembership = membershipResult.data

    const profileRow = adminProfile as { role: string; is_super_admin?: boolean; status?: string } | null

    // Platform super admins land in the admin console, not the learner
    // dashboard (previously they were stranded on /dashboard).
    if (isPlatformAdmin(profileRow)) {
      return apiSuccess({ route: '/admin', display_role: 'Platform Admin', institution_name: null })
    }

    if (institutionMembership) {
      const row = institutionMembership as unknown as {
        role: string
        institution: { name: string }[] | { name: string }
      }
      const inst = Array.isArray(row.institution) ? row.institution[0] : row.institution
      const roleLabels: Record<string, string> = {
        institution_admin: 'Institution Admin',
        program_manager: 'Program Manager',
        facilitator: 'Facilitator',
        instructor: 'Instructor',
        viewer: 'Viewer',
      }
      const route = ['institution_admin', 'program_manager'].includes(row.role)
        ? '/institution/dashboard'
        : row.role === 'instructor'
        ? '/instructor'
        : row.role === 'viewer'
        ? '/institution/reports'
        : '/dashboard'
      return apiSuccess({
        route,
        display_role: roleLabels[row.role] || row.role,
        institution_name: inst?.name || null,
      })
    }

    if (profileRow?.role === 'instructor') {
      return apiSuccess({ route: '/instructor', display_role: 'Instructor', institution_name: null })
    }

    return apiSuccess({ route: '/dashboard', display_role: profileRow?.role || 'Learner', institution_name: null })
  } catch (error) {
    console.error('GET /api/auth/resolve-route error:', error)
    return apiSuccess({ route: '/dashboard', display_role: 'Learner', institution_name: null })
  }
}