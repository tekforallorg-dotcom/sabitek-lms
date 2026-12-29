import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { requireSuperAdmin } from '@/lib/api-auth'
import { growthPercent } from '@/lib/admin/figures'
import { readCount } from '@/lib/read-all'

export async function GET(request: NextRequest) {
  try {
    const auth = await requireSuperAdmin(request)
    if ('error' in auth) return auth.error

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()

    // Each total, and how much of it was added in the last 30 days
    const [
      totalUsers,
      newUsers,
      totalCourses,
      publishedCourses,
      totalEnrollments,
      newEnrollments,
      totalCertificates,
      newCertificates,
    ] = (
      await Promise.all([
        // Users (exclude soft deleted)
        supabaseAdmin
          .from('users')
          .select('id', { count: 'exact', head: true })
          .neq('status', 'soft_deleted'),
        supabaseAdmin
          .from('users')
          .select('id', { count: 'exact', head: true })
          .neq('status', 'soft_deleted')
          .gte('created_at', thirtyDaysAgo),

        // Courses
        supabaseAdmin
          .from('courses')
          .select('id', { count: 'exact', head: true }),
        supabaseAdmin
          .from('courses')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'published'),

        // Enrollments
        supabaseAdmin
          .from('course_enrollments')
          .select('id', { count: 'exact', head: true }),
        supabaseAdmin
          .from('course_enrollments')
          .select('id', { count: 'exact', head: true })
          .gte('enrolled_at', thirtyDaysAgo),

        // Certificates
        supabaseAdmin
          .from('certificates')
          .select('id', { count: 'exact', head: true }),
        supabaseAdmin
          .from('certificates')
          .select('id', { count: 'exact', head: true })
          .gte('issued_at', thirtyDaysAgo),
      ])
    ).map(readCount)

    const total = (value: number, added: number) => ({
      value,
      added,
      change: growthPercent(value, added),
      trend: added > 0 ? 'up' : undefined,
    })

    return NextResponse.json({
      totalUsers: total(totalUsers, newUsers),
      publishedCourses: { value: publishedCourses, total: totalCourses },
      totalEnrollments: total(totalEnrollments, newEnrollments),
      totalCertificates: total(totalCertificates, newCertificates),

      // Read by the dashboard as it was before this release: one left open
      // across the deploy asks here on Refresh and breaks without them. Remove
      // in the next release. `mau` came from a column nothing writes.
      mau: { value: null },
      activeCourses: { value: publishedCourses, total: totalCourses },
    })

  } catch (error) {
    console.error('Stats API error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}