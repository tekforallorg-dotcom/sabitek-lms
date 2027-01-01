import { supabaseAdmin } from '@/lib/supabase-admin'
import type { TokenUsage } from './models'

/**
 * Per-user AI metering and daily limits.
 *
 * Every model call writes one row to `ai_usage` (who, which feature, which
 * model, how many tokens). Limits are read back from the same table, so there
 * is one source of truth and nothing to keep in step.
 *
 * Before a call is made, the most it can use is set aside (`reserveAIUse`), and
 * afterwards replaced by what it did use (`settle`), so calls made at the same
 * moment cannot pass the limit together. When the limit cannot be checked, no
 * call is made.
 *
 * Two limits apply to each user, per UTC day:
 *   1. a call limit on each free feature, and
 *   2. a token budget across everything, as a ceiling on what one account
 *      can cost in a day whatever it is doing.
 */

/** Calls per user per day. Features not listed have no call limit. */
export const DAILY_CALL_LIMITS: Record<string, { learner: number; instructor: number }> = {
  sabibot: { learner: 30, instructor: 100 },
  // Runs once after each SabiBot message, so it follows SabiBot's ceiling.
  sabibot_insights: { learner: 100, instructor: 100 },
  lesson_qa: { learner: 40, instructor: 40 },
  // Summaries are cached per lesson; this only counts fresh generations.
  lesson_summary: { learner: 20, instructor: 60 },
  // A wish about a page that neither the rules nor a saved answer understood.
  page_wish: { learner: 10, instructor: 20 },
}

/** Tokens (input + output) per user per day, across every feature. */
export const DAILY_TOKEN_BUDGET = 1_000_000

export interface UsageToday {
  tokens: number
  callsByFeature: Record<string, number>
}

export type QuotaDecision =
  | { ok: true; used: number; limit: number | null }
  | { ok: false; reason: 'feature_limit' | 'daily_budget'; used: number; limit: number }
  /** It could not be checked, or what is under way may use up the rest: try again. */
  | { ok: false; reason: 'try_again'; used: number; limit: null }

const TRY_AGAIN: QuotaDecision = { ok: false, reason: 'try_again', used: 0, limit: null }

function callLimit(feature: string, role?: string | null): number | null {
  const limits = DAILY_CALL_LIMITS[feature]
  if (!limits) return null
  return role === 'instructor' ? limits.instructor : limits.learner
}

/** The decision itself, separate from the database read so it can be tested. */
export function decideQuota(usage: UsageToday, feature: string, role?: string | null): QuotaDecision {
  if (usage.tokens >= DAILY_TOKEN_BUDGET) {
    return { ok: false, reason: 'daily_budget', used: usage.tokens, limit: DAILY_TOKEN_BUDGET }
  }

  const used = usage.callsByFeature[feature] ?? 0
  const limit = callLimit(feature, role)
  if (limit !== null && used >= limit) return { ok: false, reason: 'feature_limit', used, limit }
  return { ok: true, used, limit }
}

function startOfUtcDay(): string {
  const dayStart = new Date()
  dayStart.setUTCHours(0, 0, 0, 0)
  return dayStart.toISOString()
}

export async function getUsageToday(userId: string): Promise<UsageToday | null> {
  const { data, error } = await supabaseAdmin
    .from('ai_usage')
    .select('feature, input_tokens, cache_read_tokens, output_tokens')
    .eq('user_id', userId)
    .gte('created_at', startOfUtcDay())
    .limit(5000)

  if (error || !data) {
    console.error('[ai] Could not read usage for quota check:', error?.message)
    return null
  }

  const usage: UsageToday = { tokens: 0, callsByFeature: {} }
  for (const row of data) {
    usage.tokens += row.input_tokens + row.cache_read_tokens + row.output_tokens
    usage.callsByFeature[row.feature] = (usage.callsByFeature[row.feature] ?? 0) + 1
  }
  return usage
}

/**
 * Has this user anything left for this feature today? A first look, before other
 * work is done or money is taken: the call itself sets aside what it needs.
 */
export async function checkAIQuota(
  userId: string,
  feature: string,
  role?: string | null
): Promise<QuotaDecision> {
  const usage = await getUsageToday(userId)
  if (!usage) return TRY_AGAIN
  return decideQuota(usage, feature, role)
}

export function quotaMessage(decision: QuotaDecision): string {
  if (decision.ok) return ''
  if (decision.reason === 'try_again') return 'The AI is not available just now. Please try again in a minute.'
  return decision.reason === 'feature_limit'
    ? `You have reached today's limit of ${decision.limit} for this feature. It resets at midnight UTC.`
    : "You have reached today's AI usage limit. It resets at midnight UTC."
}

/** A call that was not made because of the limits. `message` is for the person who asked. */
export class AIQuotaError extends Error {
  constructor(public readonly decision: QuotaDecision) {
    super(quotaMessage(decision))
    this.name = 'AIQuotaError'
  }

  get status(): number {
    return this.decision.ok || this.decision.reason === 'try_again' ? 503 : 429
  }
}

export interface AIReservation {
  /**
   * The call was answered, and paid for: record what it used. When that is not
   * known (the answer broke off, or came without its figures), what was set
   * aside is charged.
   */
  settle(model: string, usage: TokenUsage | null): Promise<void>
  /** The call was refused before anything was used: give back what was set aside. */
  release(): Promise<void>
}

/**
 * Set aside the most one call can use, or throw `AIQuotaError`. Settle or
 * release what comes back. When neither happens (the server stopped, or the
 * provider never answered) it is charged in full after ten minutes.
 */
export async function reserveAIUse(entry: {
  userId: string | null
  feature: string
  role?: string | null
  tokens: number
}): Promise<AIReservation> {
  const { userId, feature, role } = entry
  const charged = (usage: TokenUsage | null): TokenUsage =>
    usage && usage.inputTokens + usage.cacheReadTokens + usage.outputTokens > 0
      ? usage
      : { inputTokens: entry.tokens, cacheReadTokens: 0, outputTokens: 0 }
  // Work the site does for itself is nobody's allowance.
  if (!userId) {
    return { settle: (model, usage) => recordAIUsage({ userId, feature, model, usage: charged(usage) }), release: async () => {} }
  }

  const { data, error } = await supabaseAdmin.rpc('reserve_ai_use', {
    p_user_id: userId,
    p_feature: feature,
    p_tokens: entry.tokens,
    p_call_limit: callLimit(feature, role),
    p_token_budget: DAILY_TOKEN_BUDGET,
  })

  const answer = data as { ok: boolean; id?: string; reason?: string; used: number } | null
  if (error || !answer) {
    console.error('[ai] Could not check the limit:', error?.message)
    throw new AIQuotaError(TRY_AGAIN)
  }
  if (!answer.ok || !answer.id) {
    const { reason, used } = answer
    if (reason === 'daily_budget') throw new AIQuotaError({ ok: false, reason, used, limit: DAILY_TOKEN_BUDGET })
    if (reason === 'feature_limit') throw new AIQuotaError({ ok: false, reason, used, limit: callLimit(feature, role) ?? 0 })
    throw new AIQuotaError(TRY_AGAIN)
  }

  const id = answer.id
  return {
    async settle(model, used) {
      const usage = charged(used)
      // Safe to send twice: it is counted once.
      for (let attempt = 1; attempt <= 2; attempt++) {
        const { error: failed } = await supabaseAdmin.rpc('settle_ai_use', {
          p_id: id,
          p_user_id: userId,
          p_feature: feature,
          p_model: model,
          p_input: usage.inputTokens,
          p_cached: usage.cacheReadTokens,
          p_output: usage.outputTokens,
        })
        if (!failed) return
        console.error('[ai] Could not record usage:', failed.message)
      }
    },
    async release() {
      const { error: failed } = await supabaseAdmin.from('ai_reservations').delete().eq('id', id)
      if (failed) console.error('[ai] Could not give back what was set aside:', failed.message)
    },
  }
}

/**
 * Record one model call. Never throws: failing to meter must not fail the
 * feature. Awaited by callers so the row is written before a serverless
 * function is frozen.
 */
export async function recordAIUsage(entry: {
  userId: string | null
  feature: string
  model: string
  usage: TokenUsage
}): Promise<void> {
  try {
    const { error } = await supabaseAdmin.from('ai_usage').insert({
      user_id: entry.userId,
      feature: entry.feature,
      model: entry.model,
      input_tokens: entry.usage.inputTokens,
      cache_read_tokens: entry.usage.cacheReadTokens,
      output_tokens: entry.usage.outputTokens,
    })
    if (error) console.error('[ai] Could not record usage:', error.message)
  } catch (error) {
    console.error('[ai] Could not record usage:', error)
  }
}
