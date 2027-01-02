import { NextRequest } from 'next/server'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { extractBearerToken } from '@/lib/validations'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { homeOf } from '@/lib/route-access'
import { mostResponsible } from '@/lib/permissions'
import { loadAreaFacts } from '@/lib/route-access.server'
import { menuFor, menuForLearner } from '@/adaptive/menu.server'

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

    const [facts, places] = await Promise.all([
      loadAreaFacts(user.id),
      supabaseAdmin
        .from('institution_members')
        .select('role, institution:institutions!inner(id, name, type, status, terminology_pack)')
        .eq('user_id', user.id)
        .eq('status', 'active')
        .order('created_at', { ascending: true }),
    ])

    // A failed lookup must not be answered as "this person is a learner": the
    // browser would take that as their confirmed home. Say it failed, so the
    // browser keeps what it had and asks again.
    if (!facts || places.error) {
      console.error('resolve-route lookup failed:', places.error)
      return ApiErrors.internal('Could not resolve the home route')
    }

    // The same school as on the school's own pages.
    const school = facts.isSuperAdmin ? null : mostResponsible(places.data ?? [])
    const route = homeOf(facts)
    // Closed while they were signed in. Where they would belong is answered as ever; that
    // they are nobody here now is said beside it, and the guards see them out.
    const closed = facts.closed === true
    // Their own menu, where the new pages are on. null: the menu everybody knows.
    const atSchool = school && !closed ? await menuFor(school.role, school.institution) : null
    const learning = !school && !closed && route === '/dashboard' ? await menuForLearner(user.id) : null
    return apiSuccess({
      route,
      display_role: facts.isSuperAdmin
        ? 'Platform Admin'
        : (school && ROLE_NAMES[school.role]) || (facts.role === 'instructor' ? 'Instructor' : 'Learner'),
      institution_name: school?.institution.name ?? null,
      menu: atSchool ?? learning?.menu ?? null,
      // In which role and organisation, by the rule of my-membership: what /api/home answers is held against it (adaptive/belongs.ts).
      closed,
      place: closed ? null : school
        ? { role: school.role, organisation: school.institution.id }
        : learning && { role: 'learner', organisation: learning.organisation },
    })
  } catch (error) {
    console.error('GET /api/auth/resolve-route error:', error)
    return ApiErrors.internal('Could not resolve the home route')
  }
}