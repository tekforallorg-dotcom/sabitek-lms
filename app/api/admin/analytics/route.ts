import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { supabase } from '@/lib/supabase'
import { countPerDay, percentOf } from '@/lib/admin/figures'
import { readAll, readCount } from '@/lib/read-all'

export async function GET(request: NextRequest) {
  try {
    // Verify admin authentication
    const authHeader = request.headers.get('authorization')
    if (!authHeader) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { data: { user }, error: authError } = await supabase.auth.getUser(
      authHeader.replace('Bearer ', '')
    )

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Verify user is super admin
    const { data: adminProfile, error: profileError } = await supabaseAdmin
      .from('users')
      .select('is_super_admin')
      .eq('id', user.id)
      .single()

    if (profileError || !adminProfile?.is_super_admin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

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
      allEnrollments,
    ] = await Promise.all([
      // Total users (exclude soft deleted)
      supabaseAdmin
        .from('users')
        .select('id', { count: 'exact', head: true })
        .neq('status', 'soft_deleted'),

      // Users who joined in the period
      readAll((from, to) =>
        supabaseAdmin
          .from('users')
          .select('created_at')
          .neq('status', 'soft_deleted')
          .gte('created_at', startDate.toISOString())
          .order('id')
          .range(from, to)
      ),

      // Enrollments made in the period
      readAll((from, to) =>
        supabaseAdmin
          .from('course_enrollments')
          .select('enrolled_at, completed_at')
          .gte('enrolled_at', startDate.toISOString())
          .order('id')
          .range(from, to)
      ),

      // Certificates issued in the period
      readAll((from, to) =>
        supabaseAdmin
          .from('certificates')
          .select('issued_at, grade_percentage')
          .gte('issued_at', startDate.toISOString())
          .order('id')
          .range(from, to)
      ),

      // Enrollments in the last 30 days, for the active user figures
      readAll((from, to) =>
        supabaseAdmin
          .from('course_enrollments')
          .select('user_id, enrolled_at')
          .gte('enrolled_at', thirtyDaysAgo.toISOString())
          .order('id')
          .range(from, to)
      ),

      // Lessons completed in the last 30 days, for the active user figures
      readAll((from, to) =>
        supabaseAdmin
          .from('user_progress')
          .select('user_id, completed_at')
          .gte('completed_at', thirtyDaysAgo.toISOString())
          .order('id')
          .range(from, to)
      ),

      // Enrollments per course (all time)
      readAll((from, to) =>
        supabaseAdmin
          .from('course_enrollments')
          .select(`
            course_id,
            courses!inner (
              title,
              thumbnail_url
            )
          `)
          .order('id')
          .range(from, to)
      ),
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

    // Courses by enrollments
    const courseCounts: Record<string, { count: number; title: string; thumbnail: string }> = {}
    allEnrollments.forEach((enrollment) => {
      const course = enrollment.courses
      const courseId = enrollment.course_id

      if (!courseCounts[courseId]) {
        courseCounts[courseId] = {
          count: 0,
          title: course?.title || 'Unknown Course',
          thumbnail: course?.thumbnail_url || '',
        }
      }
      courseCounts[courseId].count++
    })

    const popularCourses = Object.entries(courseCounts)
      .map(([id, data]) => ({
        id,
        title: data.title,
        thumbnail: data.thumbnail,
        enrollments: data.count,
      }))
      .sort((a, b) => b.enrollments - a.enrollments)
      .slice(0, 10)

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
      popularCourses,
      metrics: {
        // All time
        totalUsers,
        coursesWithEnrollments: Object.keys(courseCounts).length,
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