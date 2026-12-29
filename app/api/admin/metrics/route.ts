import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin, supabaseAdminUntyped } from '@/lib/supabase-admin'
import { estimateCostUsd } from '@/lib/ai'
import { readAll, readCount } from '@/lib/read-all'

/** Platform cockpit numbers for super admins, incl. estimated AI spend. */
export async function GET(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization') || ''
    const token = authHeader.replace(/^Bearer\s+/i, '')
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { data: userData } = await supabaseAdmin.auth.getUser(token)
    if (!userData?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { data: me } = await supabaseAdmin
      .from('users')
      .select('is_super_admin')
      .eq('id', userData.user.id)
      .single()
    if (!me?.is_super_admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const monthStart = new Date()
    monthStart.setDate(1)
    monthStart.setHours(0, 0, 0, 0)

    // A count that fails fails the request, so it is never shown as 0.
    const count = async (table: string, filter?: (q: any) => any): Promise<number> => {
      // Table name is chosen at runtime, so this one query is untyped.
      let q = supabaseAdminUntyped.from(table).select('id', { count: 'exact', head: true })
      if (filter) q = filter(q)
      return readCount(await q)
    }

    const [users, learners, instructors, institutions, courses, enrollments, certificates, cohorts, aiRows] =
      await Promise.all([
        count('users', (q) => q.neq('status', 'soft_deleted')),
        count('users', (q) => q.neq('status', 'soft_deleted').eq('role', 'learner')),
        count('users', (q) => q.neq('status', 'soft_deleted').eq('role', 'instructor')),
        count('institutions', (q) => q.eq('status', 'approved')),
        count('courses', (q) => q.eq('status', 'published')),
        count('course_enrollments'),
        count('certificates'),
        count('cohorts'),
        readAll((from, to) =>
          supabaseAdmin
            .from('ai_usage')
            .select('model, input_tokens, cache_read_tokens, output_tokens')
            .gte('created_at', monthStart.toISOString())
            .order('id')
            .range(from, to)
        ),
      ])

    let aiRequests = 0
    let aiCostUsd = 0
    const byModel: Record<string, { requests: number; cost: number }> = {}
    for (const r of aiRows) {
      aiRequests++
      const cost = estimateCostUsd(r.model, {
        inputTokens: r.input_tokens || 0,
        cacheReadTokens: r.cache_read_tokens || 0,
        outputTokens: r.output_tokens || 0,
      })
      aiCostUsd += cost
      const m = byModel[r.model] || { requests: 0, cost: 0 }
      m.requests++
      m.cost += cost
      byModel[r.model] = m
    }

    return NextResponse.json({
      totals: {
        users,
        learners,
        instructors,
        institutions,
        published_courses: courses,
        enrollments,
        certificates,
        cohorts,
      },
      ai_this_month: {
        requests: aiRequests,
        est_cost_usd: Math.round(aiCostUsd * 100) / 100,
        by_model: Object.fromEntries(
          Object.entries(byModel).map(([k, v]) => [k, { requests: v.requests, est_cost_usd: Math.round(v.cost * 100) / 100 }])
        ),
      },
    })
  } catch (error) {
    console.error('admin metrics error:', error)
    return NextResponse.json({ error: 'Failed to load metrics' }, { status: 500 })
  }
}
