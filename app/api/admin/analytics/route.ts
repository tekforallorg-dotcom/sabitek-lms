import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { requireSuperAdmin } from '@/lib/api-auth'
import { countPerDay, percentOf } from '@/lib/admin/figures'
import { popularCourses } from '@/lib/admin/popular-courses.server'
import { readAll, readCount } from '@/lib/read-all'

export async function GET(request: NextRequest) {
  try {
    const auth = await requireSuperAdmin(request)
    if ('error' in auth) return auth.error

    // Parse query parameters
    const searchParams = request.nextUrl.searchParams
    const days = parseInt(searchParams.get('days') || '30')

    // Calculate date range
    const endDate = new Date()
    const startDate = new Date()
    startDate.setDate(startDate.getDate() - days)
    
    const sevenDaysAgo = new Date()
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7)
    
    const oneDayAgo = new Date()
    oneDayAgo.setDate(oneDayAgo.getDate() - 1)

    const thirtyDaysAgo = new Date()
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30)

    // Fetch all data in parallel. Every row is read (one answer stops at
    // 1000), and a query that fails fails the request instead of counting as 0.
    const [
      totalUsersResult,
      newUsers,
      enrollments,
      certificates,
      recentEnrollments,
      recentProgress,
      popular,
    ] = await Promise.all([
      // Total users (exclude soft deleted)
      supabaseAdmin
        .from('users')
        .select('id', { count: 'exact', head: true })
        .neq('status', 'soft_deleted'),

      // Users who joined in the period
      readAll(() =>
        supabaseAdmin
          .from('users')
          .select('id, created_at')
          .neq('status', 'soft_deleted')
          .gte('created_at', startDate.toISOString())
      ),

      // Enrollments made in the period
      readAll(() =>
        supabaseAdmin
          .from('course_enrollments')
          .select('id, enrolled_at, completed_at')
          .gte('enrolled_at', startDate.toISOString())
      ),

      // Certificates issued in the period
      readAll(() =>
        supabaseAdmin
          .from('certificates')
          .select('id, issued_at, grade_percentage')
          .gte('issued_at', startDate.toISOString())
      ),

      // Enrollments in the last 30 days, for the active user figures. The same
      // accounts as the total they are set against: not the soft deleted ones.
      readAll(() =>
        supabaseAdmin
          .from('course_enrollments')
          .select('id, user_id, enrolled_at, users!inner(status)')
          .neq('users.status', 'soft_deleted')
          .gte('enrolled_at', thirtyDaysAgo.toISOString())
      ),

      // Lessons completed in the last 30 days, for the active user figures
      readAll(() =>
        supabaseAdmin
          .from('user_progress')
          .select('id, user_id, completed_at, users!inner(status)')
          .neq('users.status', 'soft_deleted')
          .gte('completed_at', thirtyDaysAgo.toISOString())
      ),

      // All time
      popularCourses(10),
    ])

    // A user is active when they enrolled in a course or completed a lesson.
    const activity = [
      ...recentEnrollments.map((e) => ({ userId: e.user_id, at: e.enrolled_at })),
      ...recentProgress.map((p) => ({ userId: p.user_id, at: p.completed_at })),
    ]
    const activeSince = (since: Date) =>
      new Set(activity.filter((a) => a.at && new Date(a.at) >= since).map((a) => a.userId)).size

    // User growth by day, starting from everyone who joined before the period
    const totalUsers = readCount(totalUsersResult)
    let runningTotal = totalUsers - newUsers.length
    const userGrowthSeries = countPerDay(newUsers.map((u) => u.created_at), startDate, endDate).map(
      ({ date, count }) => {
        runningTotal += count
        return { date, count: runningTotal, newUsers: count }
      }
    )

    // Average grade, over the certificates that have one
    const grades = certificates.map((c) => c.grade_percentage).filter((g): g is number => g !== null)
    const averageGrade =
      grades.length > 0 ? Math.round(grades.reduce((sum, g) => sum + g, 0) / grades.length) : null

    return NextResponse.json({
      dateRange: {
        start: startDate.toISOString(),
        end: endDate.toISOString(),
        days,
      },
      userGrowth: userGrowthSeries,
      enrollmentTrend: countPerDay(enrollments.map((e) => e.enrolled_at), startDate, endDate),
      certificateTrend: countPerDay(certificates.map((c) => c.issued_at), startDate, endDate),
      popularCourses: popular.courses,
      metrics: {
        // All time
        totalUsers,
        coursesWithEnrollments: popular.withEnrollments,
        activeUsers: {
          dau: activeSince(oneDayAgo),
          wau: activeSince(sevenDaysAgo),
          mau: activeSince(thirtyDaysAgo),
        },
        // In the period
        newUsers: newUsers.length,
        newEnrollments: enrollments.length,
        completionRate: percentOf(enrollments.filter((e) => e.completed_at).length, enrollments.length),
        certificatesIssued: certificates.length,
        averageGrade,
      },
    })

  } catch (error) {
    console.error('Analytics API error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}