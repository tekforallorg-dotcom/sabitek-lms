import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { requireInstitutionAdmin } from '@/lib/api-auth'
import { loadCohortMemberProgress, memberKey } from '@/lib/cohorts/member-progress'
import { completionRate, countCertificates } from '@/lib/institutions/dashboard-stats'
import { readAll } from '@/lib/read-all'

/**
 * Institution reports: the numbers an admin shows their board or funder.
 * Cohort-level progress and completion, program/course inventory, and
 * headline totals - all computed from live rows, never self-reported.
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

    const { data: programs, error: programsError } = await supabaseAdmin
      .from('programs')
      .select('id, name, status')
      .eq('institution_id', institutionId)
    if (programsError) throw programsError
    const programIds = (programs || []).map((p) => p.id)

    const [cohortsRes, coursesRes, membersRes, programCoursesRes] = await Promise.all([
      programIds.length > 0
        ? supabaseAdmin
            .from('cohorts')
            .select('id, name, status, start_date, end_date, seat_limit, program_id')
            .in('program_id', programIds)
        : Promise.resolve({ data: [] as any[], error: null }),
      supabaseAdmin
        .from('courses')
        .select('id, title, status')
        .eq('institution_id', institutionId),
      supabaseAdmin
        .from('institution_members')
        .select('id, role, status')
        .eq('institution_id', institutionId),
      programIds.length > 0
        ? supabaseAdmin.from('program_courses').select('course_id').in('program_id', programIds)
        : Promise.resolve({ data: [] as { course_id: string }[], error: null }),
    ])
    // A query that failed must not be reported as "none".
    for (const { error } of [cohortsRes, coursesRes, membersRes, programCoursesRes]) {
      if (error) throw error
    }

    const cohorts = cohortsRes.data || []
    const cohortIds = cohorts.map((c) => c.id)

    // One query for all cohort members, aggregated in memory
    const cohortMembers =
      cohortIds.length > 0
        ? await readAll((from, to) =>
            supabaseAdmin
              .from('cohort_members')
              .select('cohort_id, user_id, status, progress_pct, courses_completed, completed_at, last_activity_at')
              .in('cohort_id', cohortIds)
              .order('id')
              .range(from, to)
          )
        : []

    const ownCourseIds = (coursesRes.data || []).map((c) => c.id)
    const sharedCourseIds = [...new Set((programCoursesRes.data || []).map((c) => c.course_id))].filter(
      (courseId) => !ownCourseIds.includes(courseId)
    )
    const certificatesFor = async (column: 'program_id' | 'course_id', ids: string[]) =>
      ids.length > 0
        ? readAll((from, to) =>
            supabaseAdmin
              .from('certificates')
              .select('id, user_id')
              .in(column, ids)
              .is('revoked_at', null)
              .order('id')
              .range(from, to)
          )
        : []
    const [programCerts, ownCourseCerts, sharedCourseCerts] = await Promise.all([
      certificatesFor('program_id', programIds),
      certificatesFor('course_id', ownCourseIds),
      certificatesFor('course_id', sharedCourseIds),
    ])

    // progress_pct is a column nothing writes; fill it from real course progress.
    const memberProgress = await loadCohortMemberProgress(cohorts, cohortMembers)
    for (const m of cohortMembers) {
      m.progress_pct = memberProgress.get(memberKey(m.cohort_id, m.user_id)) ?? 0
    }

    const byCohort = new Map<string, any[]>()
    for (const m of cohortMembers) {
      const list = byCohort.get(m.cohort_id) || []
      list.push(m)
      byCohort.set(m.cohort_id, list)
    }

    const programName = new Map((programs || []).map((p) => [p.id, p.name]))
    const twoWeeksAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)

    const cohortReports = cohorts.map((c) => {
      const members = (byCohort.get(c.id) || []).filter((m) => m.status === 'active')
      const avgProgress =
        members.length > 0
          ? Math.round(members.reduce((s, m) => s + (Number(m.progress_pct) || 0), 0) / members.length)
          : 0
      const completed = members.filter((m) => m.completed_at).length
      const atRisk = members.filter(
        (m) =>
          !m.completed_at &&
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
        completed,
        at_risk: atRisk,
      }
    })

    const allActiveMembers = cohortMembers.filter((m) => m.status === 'active')
    // One person in two cohorts is one learner.
    const activeLearnerCount = new Set(allActiveMembers.map((m) => m.user_id)).size

    return apiSuccess({
      totals: {
        programs: (programs || []).length,
        cohorts: cohorts.length,
        courses: (coursesRes.data || []).length,
        published_courses: (coursesRes.data || []).filter((c) => c.status === 'published').length,
        team_members: (membersRes.data || []).filter((m) => m.status === 'active').length,
        active_learners: activeLearnerCount,
        completions: allActiveMembers.filter((m) => m.completed_at).length,
        completion_rate: completionRate(cohortMembers),
        certificates: countCertificates([...programCerts, ...ownCourseCerts], sharedCourseCerts, cohortMembers),
        avg_progress:
          allActiveMembers.length > 0
            ? Math.round(
                allActiveMembers.reduce((s, m) => s + (Number(m.progress_pct) || 0), 0) /
                  allActiveMembers.length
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
