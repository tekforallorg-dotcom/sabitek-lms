import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { requireInstitutionAdmin } from '@/lib/api-auth'
import { memberKey, readCohortMemberProgress } from '@/lib/cohorts/member-progress'
import { countCohortCertificates, isCompletedPlace, isPlace, placeFigures } from '@/lib/cohorts/places'
import type { InstitutionTotals } from '@/lib/institutions/dashboard-stats'
import { readAll, readAllIn } from '@/lib/read-all'

/**
 * Institution reports: the numbers an admin shows their board or funder.
 * Cohort-level progress and completion, program/course inventory, and
 * headline totals - all computed from live rows, never self-reported.
 *
 * `?only=totals` is for the dashboard: its five figures, without reading how far
 * each learner has got in each course. None of the five may depend on that.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: institutionId } = await params
    const auth = await requireInstitutionAdmin(request, institutionId, [
      'institution_admin',
      'program_manager',
      'viewer',
    ])
    if ('error' in auth) return auth.error
    const totalsOnly = request.nextUrl.searchParams.get('only') === 'totals'

    // Every query reads all its rows, and one that fails fails the report: a
    // figure is either right or not shown.
    const [programs, courses, teamMembers] = await Promise.all([
      readAll(() => supabaseAdmin.from('programs').select('id, name, status').eq('institution_id', institutionId)),
      readAll(() => supabaseAdmin.from('courses').select('id, title, status').eq('institution_id', institutionId)),
      readAll(() =>
        supabaseAdmin.from('institution_members').select('id, role, status').eq('institution_id', institutionId)
      ),
    ])
    const programIds = programs.map((p) => p.id)

    const [cohorts, programCourses] = await Promise.all([
      readAllIn(programIds, (batch) =>
        supabaseAdmin
          .from('cohorts')
          .select('id, name, status, start_date, end_date, seat_limit, program_id')
          .in('program_id', batch)
      ),
      readAllIn(programIds, (batch) =>
        supabaseAdmin.from('program_courses').select('id, program_id, course_id, added_at').in('program_id', batch)
      ),
    ])

    const cohortMembers = await readAllIn(
      cohorts.map((c) => c.id),
      (batch) =>
        supabaseAdmin
          .from('cohort_members')
          .select('id, cohort_id, user_id, status, progress_pct, joined_at, created_at, applied_at, invited_at, completed_at, last_activity_at')
          .in('cohort_id', batch)
    )

    const certificates = await readAllIn(
      cohortMembers.filter((m) => m.joined_at).map((m) => m.user_id),
      (batch) =>
        supabaseAdmin
          .from('certificates')
          .select('id, user_id, course_id, program_id, issued_at')
          .in('user_id', batch)
          .is('revoked_at', null)
    )

    const coursesOfProgram = new Map<string, Map<string, string | null>>()
    for (const pc of programCourses) {
      const added = coursesOfProgram.get(pc.program_id) ?? new Map<string, string | null>()
      coursesOfProgram.set(pc.program_id, added.set(pc.course_id, pc.added_at))
    }

    // progress_pct is a column nothing writes; fill it from real course progress.
    const memberProgress = totalsOnly ? new Map<string, number>() : await readCohortMemberProgress(cohorts, cohortMembers)
    for (const m of cohortMembers) {
      m.progress_pct = memberProgress.get(memberKey(m.cohort_id, m.user_id)) ?? 0
    }

    const byCohort = new Map<string, any[]>()
    for (const m of cohortMembers) {
      const list = byCohort.get(m.cohort_id) || []
      list.push(m)
      byCohort.set(m.cohort_id, list)
    }

    const programName = new Map(programs.map((p) => [p.id, p.name]))
    const twoWeeksAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)

    const cohortReports = cohorts.map((c) => {
      const members = (byCohort.get(c.id) || []).filter(isPlace)
      const avgProgress =
        members.length > 0
          ? Math.round(members.reduce((s, m) => s + (Number(m.progress_pct) || 0), 0) / members.length)
          : 0
      const atRisk = members.filter(
        (m) =>
          !isCompletedPlace(m) &&
          (!m.last_activity_at || new Date(m.last_activity_at) < twoWeeksAgo)
      ).length
      return {
        id: c.id,
        name: c.name,
        program_name: programName.get(c.program_id) || '',
        status: c.status,
        start_date: c.start_date,
        end_date: c.end_date,
        seat_limit: c.seat_limit,
        active_members: members.length,
        avg_progress: avgProgress,
        completed: placeFigures(members).completed,
        at_risk: atRisk,
      }
    })

    const places = cohortMembers.filter(isPlace)
    const figures = placeFigures(cohortMembers)
    // One person in two cohorts is one learner.
    const learnerCount = new Set(places.map((m) => m.user_id)).size

    const certificateCount = countCohortCertificates(certificates, cohortMembers, {
      programOfCohort: new Map(cohorts.map((c) => [c.id, c.program_id])),
      coursesOfProgram,
    })
    if (totalsOnly) {
      const totals: InstitutionTotals = {
        programs: programs.length,
        active_learners: learnerCount,
        team_members: teamMembers.filter((m) => m.status === 'active').length,
        certificates: certificateCount,
        completion_rate: figures.completion_rate,
      }
      return apiSuccess({ totals })
    }

    return apiSuccess({
      totals: {
        programs: programs.length,
        cohorts: cohorts.length,
        courses: courses.length,
        published_courses: courses.filter((c) => c.status === 'published').length,
        team_members: teamMembers.filter((m) => m.status === 'active').length,
        active_learners: learnerCount,
        places: figures.places,
        completions: figures.completed,
        completion_rate: figures.completion_rate,
        certificates: certificateCount,
        avg_progress:
          places.length > 0
            ? Math.round(
                places.reduce((s, m) => s + (Number(m.progress_pct) || 0), 0) /
                  places.length
              )
            : 0,
      },
      cohorts: cohortReports,
    })
  } catch (error) {
    console.error('Institution reports error:', error)
    return ApiErrors.internal()
  }
}
