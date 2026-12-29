import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { supabase } from '@/lib/supabase'
import { growthPercent } from '@/lib/admin/figures'
import { readCount } from '@/lib/read-all'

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
    })

    return NextResponse.json({
      totalUsers: total(totalUsers, newUsers),
      publishedCourses: { value: publishedCourses, total: totalCourses },
      totalEnrollments: total(totalEnrollments, newEnrollments),
      totalCertificates: total(totalCertificates, newCertificates),
    })

  } catch (error) {
    console.error('Stats API error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}