import { isMissingFunction } from '@/lib/missing-function'
import { supabaseAdmin } from '@/lib/supabase-admin'

/** The database gives the same ones when work is saved: 20270105_faster_and_setup.sql. */
export const XP_VALUES = {
  lesson_complete: 20,
  quiz_pass: 30,
  quiz_perfect: 20, // bonus on top of quiz_pass
} as const

/**
 * Only until 20270105_faster_and_setup.sql has been run; from then on the
 * database gives the points as work is saved.
 *
 * Derive XP events from REAL platform rows (completions and passed
 * attempts) and upsert them idempotently, stamping each event with the
 * source row's own timestamp so weekly windows stay truthful even on
 * backfill. Best-effort: failures never block the caller.
 */
async function syncXpForUser(userId: string): Promise<void> {
  try {
    const [progressRes, attemptsRes] = await Promise.all([
      supabaseAdmin
        .from('user_progress')
        .select('lesson_id, completed_at')
        .eq('user_id', userId)
        .not('completed_at', 'is', null),
      supabaseAdmin
        .from('quiz_attempts')
        .select('lesson_id, score_percentage, created_at')
        .eq('user_id', userId)
        .eq('passed', true)
        .not('lesson_id', 'is', null),
    ])

    const events: Array<{ user_id: string; source: string; points: number; ref_id: string; created_at: string }> = []

    for (const p of progressRes.data || []) {
      events.push({
        user_id: userId,
        source: 'lesson_complete',
        points: XP_VALUES.lesson_complete,
        ref_id: p.lesson_id,
        created_at: p.completed_at ?? new Date().toISOString(),
      })
    }

    // One pass + one perfect max per lesson (dedupe retakes by lesson)
    const seenPass = new Set<string>()
    const seenPerfect = new Set<string>()
    for (const a of attemptsRes.data || []) {
      const at = a.created_at || new Date().toISOString()
      if (!seenPass.has(a.lesson_id)) {
        seenPass.add(a.lesson_id)
        events.push({
          user_id: userId,
          source: 'quiz_pass',
          points: XP_VALUES.quiz_pass,
          ref_id: a.lesson_id,
          created_at: at,
        })
      }
      if (a.score_percentage === 100 && !seenPerfect.has(a.lesson_id)) {
        seenPerfect.add(a.lesson_id)
        events.push({
          user_id: userId,
          source: 'quiz_perfect',
          points: XP_VALUES.quiz_perfect,
          ref_id: a.lesson_id,
          created_at: at,
        })
      }
    }

    if (events.length > 0) {
      const { error } = await supabaseAdmin
        .from('xp_events')
        .upsert(events, { onConflict: 'user_id,source,ref_id', ignoreDuplicates: true })
      if (error) console.log('xp sync skipped:', error.message)
    }
  } catch (e) {
    console.log('xp sync failed (non-blocking)')
  }
}

/**
 * Points earned since a moment, by person: for these people, or everybody.
 * Whoever earned none is not in it. Null when they could not be read.
 */
export async function pointsSince(
  since: Date,
  userIds: string[] | null,
  viewerId: string
): Promise<Map<string, number> | null> {
  const { data, error } = await supabaseAdmin.rpc('points_since', {
    p_since: since.toISOString(),
    ...(userIds ? { p_user_ids: userIds } : {}),
  })
  if (!error) return new Map(Object.entries((data ?? {}) as Record<string, number>))
  if (!isMissingFunction(error)) {
    console.error('points could not be read:', error.message)
    return null
  }

  await syncXpForUser(viewerId)
  let query = supabaseAdmin.from('xp_events').select('user_id, points').gte('created_at', since.toISOString())
  if (userIds) query = query.in('user_id', userIds)
  const { data: events, error: readError } = await query
  if (readError) return null
  const totals = new Map<string, number>()
  for (const e of events || []) totals.set(e.user_id, (totals.get(e.user_id) || 0) + e.points)
  return totals
}

/** Monday 00:00 of the current week (local server time). */
export function weekStart(): Date {
  const now = new Date()
  const day = now.getDay() // 0 Sun .. 6 Sat
  const diff = day === 0 ? 6 : day - 1
  const monday = new Date(now)
  monday.setDate(now.getDate() - diff)
  monday.setHours(0, 0, 0, 0)
  return monday
}
