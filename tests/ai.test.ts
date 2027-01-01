import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * lib/ai is the only code that talks to an AI provider. These tests pin what
 * it sends, how it reads each provider's reply, when it falls back, and how
 * usage is metered and limited. No provider is contacted: `fetch` and the
 * database client are replaced.
 */

const db = vi.hoisted(() => ({
  inserts: [] as Array<Record<string, unknown>>,
  rows: [] as Array<Record<string, unknown>>,
  selectError: null as { message: string } | null,
  insertError: null as { message: string } | null,
  /** What the database answers to each function; one that is not here is not in the database. */
  functions: {} as Record<string, (args: Record<string, unknown>) => { data?: unknown; error?: { message: string } }>,
  called: [] as Array<[string, Record<string, unknown>]>,
  released: [] as unknown[],
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    rpc: async (name: string, args: Record<string, unknown>) => {
      db.called.push([name, args])
      const answer = db.functions[name]
      if (!answer) return { data: null, error: { code: 'PGRST202', message: 'no such function' } }
      return { data: null, error: null, ...answer(args) }
    },
    from: () => ({
      delete: () => ({
        eq: async (_: string, id: unknown) => {
          db.released.push(id)
          return { error: null }
        },
      }),
      insert: async (row: Record<string, unknown>) => {
        db.inserts.push(row)
        return { error: db.insertError }
      },
      select: () => ({
        eq: () => ({
          gte: () => ({
            limit: async () => ({ data: db.selectError ? null : db.rows, error: db.selectError }),
          }),
        }),
      }),
    }),
  },
}))

import {
  AIError,
  AI_MODELS,
  DAILY_TOKEN_BUDGET,
  MAX_REQUEST_CHARS,
  checkAIQuota,
  decideQuota,
  estimateCostUsd,
  generateText,
  normalizeDeepseekUsage,
  openChatStream,
  quotaMessage,
  withAIContext,
} from '@/lib/ai'
import { resetProviderState } from '@/lib/ai/providers'

interface RequestBody {
  model?: string
  thinking?: unknown
  systemInstruction?: unknown
  contents: Array<{ role: string }>
  generationConfig: { maxOutputTokens: number }
  [key: string]: unknown
}

interface Call {
  url: string
  headers: Record<string, string>
  body: RequestBody
}

/** Replace `fetch` with a queue of canned replies and record every call. */
function stubFetch(replies: Array<{ status?: number; json?: unknown; text?: string }>) {
  const calls: Call[] = []
  const queue = [...replies]
  vi.stubGlobal('fetch', async (url: string, init: { headers: Record<string, string>; body: string }) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    const reply = queue.shift()
    if (!reply) throw new Error('unexpected fetch call')
    const status = reply.status ?? 200
    const text = reply.text ?? JSON.stringify(reply.json ?? {})
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
      json: async () => JSON.parse(text),
    }
  })
  return calls
}

const deepseekReply = (content: string, usage = { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 40 }) => ({
  json: { choices: [{ message: { content } }], usage },
})

const geminiReply = (text: string) => ({
  json: {
    candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10 },
  },
})

beforeEach(() => {
  db.inserts.length = 0
  db.rows = []
  db.selectError = null
  db.insertError = null
  db.functions.reserve_ai_use = () => ({ data: { ok: true, id: 'r', used: 0 } })
  db.functions.settle_ai_use = (a) => {
    db.inserts.push({ user_id: a.p_user_id, feature: a.p_feature, model: a.p_model, input_tokens: a.p_input, cache_read_tokens: a.p_cached, output_tokens: a.p_output })
    return {}
  }
  db.called.length = db.released.length = 0
  resetProviderState()
  vi.stubEnv('DEEPSEEK_API_KEY', 'test-deepseek')
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini')
  vi.stubEnv('ANTHROPIC_API_KEY', '')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('generateText on DeepSeek', () => {
  it('sends the current model with thinking off and the system prompt first', async () => {
    const calls = stubFetch([deepseekReply('hello')])

    const result = await generateText({ system: 'be brief', prompt: 'hi', maxTokens: 50, temperature: 0.3 })

    expect(result.text).toBe('hello')
    expect(result.provider).toBe('deepseek')
    expect(result.model).toBe(AI_MODELS.deepseek)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.deepseek.com/v1/chat/completions')
    expect(calls[0].headers.Authorization).toBe('Bearer test-deepseek')
    expect(calls[0].body).toMatchObject({
      model: AI_MODELS.deepseek,
      max_tokens: 50,
      temperature: 0.3,
      thinking: { type: 'disabled' },
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'hi' },
      ],
    })
  })

  it('falls back to the previous model name when the current one is rejected, and remembers', async () => {
    const calls = stubFetch([
      { status: 400, text: '{"error":{"message":"Model Not Exist"}}' },
      deepseekReply('from legacy'),
      deepseekReply('again'),
    ])

    const first = await generateText({ prompt: 'hi', maxTokens: 50 })
    expect(first.text).toBe('from legacy')
    expect(first.model).toBe(AI_MODELS.deepseekLegacy)
    expect(calls[1].body.model).toBe(AI_MODELS.deepseekLegacy)
    expect(calls[1].body.thinking).toBeUndefined()

    await generateText({ prompt: 'hi again', maxTokens: 50 })
    expect(calls).toHaveLength(3)
    expect(calls[2].body.model).toBe(AI_MODELS.deepseekLegacy)
  })

  it('does not retry a request the provider rejected outright', async () => {
    const calls = stubFetch([{ status: 401, text: 'bad key' }])

    await expect(generateText({ prompt: 'hi', maxTokens: 50, attempts: 3 })).rejects.toMatchObject({
      name: 'AIError',
      kind: 'rejected',
      status: 401,
    })
    expect(calls).toHaveLength(1)
  })

  it('treats an answer shorter than minLength as a failure', async () => {
    stubFetch([deepseekReply('ok')])

    await expect(
      generateText({ prompt: 'hi', maxTokens: 50, minLength: 50, attempts: 1 })
    ).rejects.toMatchObject({ kind: 'empty' })
    // The provider still charged for the call, so it is still metered.
    expect(db.inserts).toHaveLength(1)
  })

  it('reports a missing key without calling the provider', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', '')
    const calls = stubFetch([])

    await expect(generateText({ prompt: 'hi', maxTokens: 50 })).rejects.toMatchObject({ kind: 'not_configured' })
    expect(calls).toHaveLength(0)
  })
})

describe('provider fall-back', () => {
  it('moves to the next provider when the first is unavailable', async () => {
    const calls = stubFetch([{ status: 503, text: 'overloaded' }, deepseekReply('rescued')])

    const result = await generateText({
      provider: 'gemini',
      fallback: ['deepseek'],
      prompt: 'hi',
      maxTokens: 50,
      attempts: 1,
    })

    expect(result.provider).toBe('deepseek')
    expect(result.text).toBe('rescued')
    expect(calls[0].url).toContain('generativelanguage.googleapis.com')
    expect(calls[1].url).toContain('api.deepseek.com')
  })

  it('writes the cover letter on DeepSeek when Claude has no key', async () => {
    const calls = stubFetch([deepseekReply('Dear hiring manager')])

    const result = await generateText({
      provider: 'claude',
      fallback: ['deepseek'],
      prompt: 'write the opening',
      maxTokens: 300,
    })

    expect(result.provider).toBe('deepseek')
    expect(calls).toHaveLength(1)
  })
})

describe('generateText on Gemini', () => {
  it('keeps the key out of the URL and reads text and usage', async () => {
    const calls = stubFetch([geminiReply('quiz json')])

    const result = await generateText({
      provider: 'gemini',
      system: 'you write quizzes',
      messages: [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'reply' },
        { role: 'user', content: 'second' },
      ],
      maxTokens: 800,
    })

    expect(result.text).toBe('quiz json')
    expect(result.usage).toEqual({ inputTokens: 50, cacheReadTokens: 0, outputTokens: 10 })
    expect(calls[0].url).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${AI_MODELS.gemini}:generateContent`
    )
    expect(calls[0].url).not.toContain('test-gemini')
    expect(calls[0].headers['x-goog-api-key']).toBe('test-gemini')
    expect(calls[0].body.systemInstruction).toEqual({ parts: [{ text: 'you write quizzes' }] })
    expect(calls[0].body.contents.map((c: { role: string }) => c.role)).toEqual(['user', 'model', 'user'])
    expect(calls[0].body.generationConfig.maxOutputTokens).toBe(800)
  })

  it('reports a safety block as blocked and does not retry it', async () => {
    const calls = stubFetch([{ json: { promptFeedback: { blockReason: 'SAFETY' } } }])

    const error = await generateText({ provider: 'gemini', prompt: 'x', maxTokens: 50, attempts: 3 }).catch((e) => e)

    expect(error).toBeInstanceOf(AIError)
    expect(error.kind).toBe('blocked')
    expect(calls).toHaveLength(1)
  })

  it('still meters a call that was answered with a safety block', async () => {
    stubFetch([
      {
        json: {
          candidates: [{ finishReason: 'SAFETY' }],
          usageMetadata: { promptTokenCount: 70, candidatesTokenCount: 5 },
        },
      },
    ])

    await generateText({
      provider: 'gemini',
      prompt: 'x',
      maxTokens: 50,
      userId: 'user-1',
      feature: 'sabiquiz',
    }).catch(() => null)

    expect(db.inserts).toEqual([
      {
        user_id: 'user-1',
        feature: 'sabiquiz',
        model: AI_MODELS.gemini,
        input_tokens: 70,
        cache_read_tokens: 0,
        output_tokens: 5,
      },
    ])
  })
})

describe('usage metering', () => {
  it('records each call against the user and feature it was made for', async () => {
    stubFetch([deepseekReply('a')])

    await generateText({ prompt: 'hi', maxTokens: 50, userId: 'user-1', feature: 'lesson_qa' })

    expect(db.inserts).toEqual([
      {
        user_id: 'user-1',
        feature: 'lesson_qa',
        model: AI_MODELS.deepseek,
        input_tokens: 60,
        cache_read_tokens: 40,
        output_tokens: 20,
      },
    ])
  })

  it('takes the user and feature from the surrounding context', async () => {
    stubFetch([deepseekReply('a'), deepseekReply('b')])

    await withAIContext({ userId: 'user-2', feature: 'cv_build' }, async () => {
      await generateText({ prompt: 'one', maxTokens: 50 })
      await generateText({ prompt: 'two', maxTokens: 50 })
    })

    expect(db.inserts.map((r) => [r.user_id, r.feature])).toEqual([
      ['user-2', 'cv_build'],
      ['user-2', 'cv_build'],
    ])
  })

  it('still answers when the usage row cannot be written', async () => {
    db.insertError = { message: 'table missing' }
    stubFetch([deepseekReply('still here')])

    const result = await generateText({ prompt: 'hi', maxTokens: 50 })
    expect(result.text).toBe('still here')
  })

  it('splits cached tokens out of the DeepSeek prompt total', () => {
    expect(normalizeDeepseekUsage({ prompt_tokens: 100, completion_tokens: 7, prompt_cache_hit_tokens: 30 })).toEqual({
      inputTokens: 70,
      cacheReadTokens: 30,
      outputTokens: 7,
    })
    expect(normalizeDeepseekUsage(null)).toEqual({ inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 })
  })

  it('estimates cost from the price table', () => {
    const cost = estimateCostUsd('claude-haiku-5-5', {
      inputTokens: 1_000_000,
      cacheReadTokens: 0,
      outputTokens: 1_000_000,
    })
    expect(cost).toBeCloseTo(0.6)
  })
})

describe('daily limits', () => {
  it('allows a call under the limit', () => {
    expect(decideQuota({ tokens: 1000, callsByFeature: { sabibot: 29 } }, 'sabibot', 'learner')).toEqual({
      ok: true,
      used: 29,
      limit: 30,
    })
  })

  it('stops a learner at the feature limit but not an instructor', () => {
    const usage = { tokens: 1000, callsByFeature: { sabibot: 30 } }

    const learner = decideQuota(usage, 'sabibot', 'learner')
    expect(learner).toEqual({ ok: false, reason: 'feature_limit', used: 30, limit: 30 })
    expect(quotaMessage(learner)).toContain('30')

    expect(decideQuota(usage, 'sabibot', 'instructor').ok).toBe(true)
  })

  it('stops everything once the daily token budget is spent', () => {
    const decision = decideQuota({ tokens: DAILY_TOKEN_BUDGET, callsByFeature: {} }, 'cv_build')
    expect(decision).toMatchObject({ ok: false, reason: 'daily_budget' })
  })

  it('puts no call limit on paid operations, only the token budget', () => {
    expect(decideQuota({ tokens: 5000, callsByFeature: { cv_build: 500 } }, 'cv_build')).toEqual({
      ok: true,
      used: 500,
      limit: null,
    })
  })

  it("adds up today's rows from the usage table", async () => {
    db.rows = Array.from({ length: 40 }, () => ({
      feature: 'lesson_qa',
      input_tokens: 10,
      cache_read_tokens: 0,
      output_tokens: 5,
    }))

    expect(await checkAIQuota('user-1', 'lesson_qa')).toEqual({
      ok: false,
      reason: 'feature_limit',
      used: 40,
      limit: 40,
    })
  })

  it('says try again, and asks nobody, when the limit cannot be checked', async () => {
    db.selectError = { message: 'timeout' }
    const decision = await checkAIQuota('user-1', 'sabibot')
    expect(decision).toMatchObject({ ok: false, reason: 'try_again' })
    expect(quotaMessage(decision)).toContain('try again')

    const calls = stubFetch([deepseekReply('no')])
    delete db.functions.reserve_ai_use
    await expect(generateText({ prompt: 'hi', maxTokens: 50, userId: 'user-1' })).rejects.toMatchObject({
      name: 'AIQuotaError',
      status: 503,
    })
    // Not there, or not answering: either way nothing is asked.
    expect(db.called.map(([name]) => name)).toEqual(['reserve_ai_use'])
    db.functions.reserve_ai_use = () => ({ error: { message: 'timeout' } })
    await expect(generateText({ prompt: 'hi', maxTokens: 50, userId: 'user-1' })).rejects.toMatchObject({ status: 503 })
    expect(calls).toHaveLength(0)
  })
})

describe('what a call may use is set aside first', () => {
  const ask = (more: object = {}) =>
    generateText({ prompt: 'hi', maxTokens: 50, userId: 'user-1', feature: 'lesson_summary', attempts: 2, ...more })
  const named = (name: string) => db.called.filter(([called]) => called === name).map(([, args]) => args)
  let next = 0
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 })
    next = 0
    db.functions.reserve_ai_use = () => ({ data: { ok: true, id: `r${++next}`, used: 0 } })
    db.functions.settle_ai_use = () => ({})
  })
  afterEach(() => vi.useRealTimers())

  it('with the limit for their role, and settled with what it used', async () => {
    stubFetch([deepseekReply('hello')])
    await ask({ role: 'instructor' })
    expect(named('reserve_ai_use')).toEqual([
      { p_user_id: 'user-1', p_feature: 'lesson_summary', p_tokens: 552, p_call_limit: 60, p_token_budget: DAILY_TOKEN_BUDGET },
    ])
    expect(named('settle_ai_use')).toEqual([
      { p_id: 'r1', p_user_id: 'user-1', p_feature: 'lesson_summary', p_model: AI_MODELS.deepseek, p_input: 60, p_cached: 40, p_output: 20 },
    ])
    expect(db.inserts).toEqual([])
  })

  it.each([
    ['an answer without its figures', { json: { choices: [{ message: { content: 'hello' } }] } }],
    ['an answer that broke off', { text: '' }],
  ])('%s is charged what was set aside, never nothing', async (_, reply) => {
    stubFetch([reply])
    await ask({ attempts: 1 }).catch(() => null)
    expect(named('settle_ai_use')[0]).toMatchObject({ p_input: 552, p_cached: 0, p_output: 0 })
  })

  it('a text in any language is set aside in full: a letter can be three bytes', async () => {
    stubFetch([deepseekReply('hello')])
    await ask({ prompt: 'ọọọ' })
    expect(named('reserve_ai_use')[0].p_tokens).toBe(9 + 50 + 500)
  })

  it('a second try is set aside by itself, and a refused one is given back', async () => {
    stubFetch([{ status: 503, text: 'overloaded' }, deepseekReply('rescued')])
    await ask()
    expect(db.released).toEqual(['r1'])
    expect(named('settle_ai_use').map((a) => a.p_id)).toEqual(['r2'])
  })

  it('one that could not be connected at all is given back', async () => {
    vi.stubGlobal('fetch', async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) })
    })
    await expect(ask({ attempts: 1 })).rejects.toMatchObject({ kind: 'unavailable' })
    expect(db.released).toEqual(['r1'])
  })

  it('one that got no answer may have been used: it is left to run out, and be charged', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('socket hang up')
    })
    await expect(ask({ attempts: 1 })).rejects.toMatchObject({ kind: 'unavailable' })
    expect(db.released).toEqual([])
    expect(named('settle_ai_use')).toEqual([])
  })

  it.each([
    ['feature_limit', 429, '20'],
    ['daily_budget', 429, 'limit'],
    ['busy', 503, 'try again'],
  ])('refused by %s: nobody is asked, no other provider either', async (reason, status, words) => {
    db.functions.reserve_ai_use = () => ({ data: { ok: false, reason, used: 20 } })
    const calls = stubFetch([deepseekReply('no')])
    const error = await ask({ fallback: ['gemini'] }).catch((e) => e)
    expect(error).toMatchObject({ name: 'AIQuotaError', status })
    expect(error.message).toContain(words)
    expect(calls).toHaveLength(0)
  })

  it('recording what was used is tried twice', async () => {
    let failed = false
    db.functions.settle_ai_use = () => (failed ? {} : ((failed = true), { error: { message: 'timeout' } }))
    stubFetch([deepseekReply('hello')])
    expect((await ask()).text).toBe('hello')
    expect(named('settle_ai_use')).toHaveLength(2)
  })

  it('too long a request is refused before anything is set aside', async () => {
    const calls = stubFetch([deepseekReply('no')])
    const long = 'x'.repeat(MAX_REQUEST_CHARS)
    await expect(ask({ system: 'y', prompt: long })).rejects.toMatchObject({ kind: 'rejected' })
    await expect(
      openChatStream({ userId: 'user-1', feature: 'sabibot', system: 'y', messages: [{ role: 'user', content: long }], maxTokens: 1 })
    ).rejects.toMatchObject({ kind: 'rejected' })
    expect(db.called).toEqual([])
    expect(calls).toHaveLength(0)
  })

  it('a chat is settled when its answer has ended', async () => {
    stubFetch([{ text: 'data: [DONE]\n\n' }])
    const chat = await openChatStream({ userId: 'user-1', feature: 'sabibot', role: 'learner', messages: [{ role: 'user', content: 'hi' }], maxTokens: 700 })
    expect(named('reserve_ai_use')[0]).toMatchObject({ p_call_limit: 30, p_tokens: 1202 })
    expect(named('settle_ai_use')).toEqual([])
    await chat.settle({ inputTokens: 5, cacheReadTokens: 0, outputTokens: 2 })
    expect(named('settle_ai_use')[0]).toMatchObject({ p_id: 'r1', p_model: AI_MODELS.deepseek, p_input: 5, p_output: 2 })
    // One that broke off before it said what it used.
    await chat.settle(null)
    expect(named('settle_ai_use')[1]).toMatchObject({ p_input: 1202 })
  })
})

describe('openChatStream', () => {
  it('asks for a stream with usage in the final event', async () => {
    const calls = stubFetch([{ text: 'data: [DONE]\n\n' }])

    await openChatStream({
      userId: null,
      feature: 'sabibot',
      system: 'you are SabiBot',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 700,
    })

    expect(calls[0].body).toMatchObject({
      model: AI_MODELS.deepseek,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 700,
    })
  })
})
