import { getAIContext } from './context'
import type { AIProvider, TokenUsage } from './models'
import {
  AIError,
  PROVIDER_CALLS,
  mostTokens,
  openDeepseekStream,
  type ChatMessage,
  type ProviderRequest,
} from './providers'
import { reserveAIUse, type AIReservation } from './quota'

/**
 * The app's single entry point to AI models.
 *
 *   generateText(...)   one answer, with retries, provider fall-back and
 *                       per-user usage metering
 *   openChatStream(...) a streamed chat (SabiBot)
 *   withAIContext(...)  say who a group of calls is for
 *   checkAIQuota(...)   per-user daily limits
 *
 * Every call sets aside what it may cost before it is made, and is settled
 * afterwards (./quota).
 *
 * Model ids live in ./models and nowhere else.
 */

export { withAIContext, getAIContext, type AIContext } from './context'
export { AI_MODELS, MODEL_PRICES, estimateCostUsd, type AIProvider, type TokenUsage } from './models'
export { AIError, normalizeDeepseekUsage, type ChatMessage } from './providers'
export {
  AIQuotaError,
  checkAIQuota,
  decideQuota,
  quotaMessage,
  recordAIUsage,
  reserveAIUse,
  DAILY_CALL_LIMITS,
  DAILY_TOKEN_BUDGET,
  type AIReservation,
  type QuotaDecision,
} from './quota'

/**
 * The longest request that is ever sent, in characters, everything counted.
 * The longest one the site makes itself is a quiz from 50,000 characters of
 * notes.
 */
export const MAX_REQUEST_CHARS = 80_000

/** Refuse a request that is too long before anything is set aside or sent. */
function checkLength(provider: AIProvider, request: ProviderRequest) {
  const chars = request.messages.reduce((sum, m) => sum + m.content.length, request.system?.length ?? 0)
  if (chars > MAX_REQUEST_CHARS) {
    throw new AIError(provider, 'rejected', 'That is too much text for the AI to read at once. Please shorten it.')
  }
}

/** Nothing was used: the provider said no, or was never reached. Without an answer it may have been. */
async function giveBackUnused(reservation: AIReservation, error: unknown) {
  if (error instanceof AIError && !error.billed && (error.status !== undefined || error.kind === 'not_configured' || error.neverSent)) {
    await reservation.release()
  }
}

export interface GenerateTextInput {
  /** Provider to try first. Defaults to DeepSeek. */
  provider?: AIProvider
  /** Providers to try, in order, if the first cannot answer. */
  fallback?: AIProvider[]
  system?: string
  /** A single user message. Use `messages` instead for a conversation. */
  prompt?: string
  messages?: ChatMessage[]
  /** Upper bound on the length of the answer. */
  maxTokens: number
  temperature?: number
  json?: boolean
  /** Tries per provider for temporary failures. Defaults to 2. */
  attempts?: number
  /** Treat an answer shorter than this as a failure and try again. */
  minLength?: number
  /**
   * Who and what this call is metered against. Defaults to the surrounding
   * `withAIContext`, so pipelines do not have to pass these down.
   */
  userId?: string | null
  feature?: string
  /** Their role, for the features whose daily limit depends on it. */
  role?: string | null
}

export interface GenerateTextResult {
  text: string
  provider: AIProvider
  model: string
  usage: TokenUsage
  /** Input + cached + output, for callers that keep a running total. */
  totalTokens: number
}

const RETRY_DELAY_MS = 1000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function generateText(input: GenerateTextInput): Promise<GenerateTextResult> {
  const context = getAIContext()
  const userId = input.userId !== undefined ? input.userId : context?.userId ?? null
  const feature = input.feature ?? context?.feature ?? 'unknown'

  const messages: ChatMessage[] = input.messages ?? [{ role: 'user', content: input.prompt ?? '' }]
  const request: ProviderRequest = {
    system: input.system,
    messages,
    maxTokens: input.maxTokens,
    temperature: input.temperature,
    json: input.json,
  }

  const providers = [input.provider ?? 'deepseek', ...(input.fallback ?? [])]
  const attempts = Math.max(1, input.attempts ?? 2)
  const minLength = Math.max(1, input.minLength ?? 1)
  let lastError: unknown = null
  checkLength(providers[0], request)

  for (const provider of providers) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      // Each try is paid for by itself, so each is set aside by itself.
      const reservation = await reserveAIUse({
        userId,
        feature,
        role: input.role,
        tokens: mostTokens(provider, request),
      })
      try {
        const result = await PROVIDER_CALLS[provider](request)

        // The provider was paid for this call whether or not the answer is
        // usable, so it is metered either way.
        await reservation.settle(result.model, result.usage)

        if (result.text.trim().length < minLength) {
          throw new AIError(provider, 'empty', `${provider} returned an empty or too short answer`)
        }

        return {
          ...result,
          totalTokens:
            result.usage.inputTokens + result.usage.cacheReadTokens + result.usage.outputTokens,
        }
      } catch (error) {
        lastError = error
        // A declined answer was still answered, and paid for.
        if (error instanceof AIError && error.billed) {
          await reservation.settle(error.billed.model, error.billed.usage)
        }
        await giveBackUnused(reservation, error)
        const retryable = error instanceof AIError ? error.retryable : true
        console.error(
          `[ai] ${feature}: ${provider} attempt ${attempt}/${attempts} failed:`,
          error instanceof Error ? error.message : error
        )
        if (!retryable) break
        if (attempt < attempts) await sleep(RETRY_DELAY_MS * attempt)
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('AI request failed')
}

/**
 * Open a streamed chat for SabiBot. The caller reads the event stream and
 * calls `settle` once the stream ends, however it ends (the token counts arrive
 * in the last event; null when it never came).
 */
export async function openChatStream(input: {
  userId: string | null
  feature: string
  role?: string | null
  system?: string
  messages: ChatMessage[]
  maxTokens: number
  temperature?: number
}): Promise<{ response: Response; settle: (usage: TokenUsage | null) => Promise<void> }> {
  checkLength('deepseek', input)
  const reservation = await reserveAIUse({ ...input, tokens: mostTokens('deepseek', input) })
  try {
    const { response, model } = await openDeepseekStream(input)
    return { response, settle: (usage) => reservation.settle(model, usage) }
  } catch (error) {
    await giveBackUnused(reservation, error)
    throw error
  }
}
