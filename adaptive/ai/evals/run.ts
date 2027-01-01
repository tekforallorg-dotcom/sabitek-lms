/**
 * Does DeepSeek still follow the instructions? Real requests: thirty-two of them,
 * about a third of a cent. Needs DEEPSEEK_API_KEY. Run it after a change to the
 * instructions, the catalogue or the model.
 *
 *   ADAPTIVE_EVALS=1 npx vitest run tests/adaptive-evals.test.ts
 */
import { readFileSync } from 'node:fs'
import { onlyTheirs, readAnswer } from '@/adaptive/ai/gate'
import { compose } from '@/adaptive/engine/compose'
import { instructionsFor } from '@/adaptive/ai/prompt.server'
import type { Change, Context, Role, Screen } from '@/adaptive/contract/types'
import { AI_MODELS, estimateCostUsd } from '@/lib/ai/models'

interface Wish {
  role: Role
  screen: Screen
  wish: string
  want: unknown
}

/** Right is the page they end up with: hiding one thing and keeping the rest can be said in more than one way. */
const samePage = (context: Context, got: Change[], want: Change[]): boolean => {
  const page = (changes: Change[]) => JSON.stringify(compose(context, null, { v: 1, changes }))
  return got.length > 0 && page(got) === page(want)
}

export async function runEvals(key: string, rounds = 2) {
  const wishes = JSON.parse(readFileSync('adaptive/ai/evals/wishes.json', 'utf8')) as Wish[]
  const lines: string[] = []
  let right = 0
  let cost = 0
  for (let round = 1; round <= rounds; round++) {
    for (const { role, screen, wish, want } of wishes) {
      const began = Date.now()
      const res = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: AI_MODELS.deepseek,
          max_tokens: 160,
          temperature: 0,
          response_format: { type: 'json_object' },
          thinking: { type: 'disabled' },
          messages: [
            { role: 'system', content: instructionsFor({ screen, role }) },
            { role: 'user', content: `wish: ${wish}` },
          ],
        }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(body).slice(0, 200)}`)
      const raw: string = body.choices[0].message.content
      const context: Context = { screen, role, organisation: 'training_center', stage: 'regular', device: 'computer', slow: false }
      const answer = readAnswer(raw)
      const got = answer && onlyTheirs(answer, context)
      const ok = typeof want === 'string' ? got?.changes.length === 0 : !!got && samePage(context, got.changes, want as Change[])
      const used = body.usage
      cost += estimateCostUsd(AI_MODELS.deepseek, {
        inputTokens: used.prompt_cache_miss_tokens,
        cacheReadTokens: used.prompt_cache_hit_tokens,
        outputTokens: used.completion_tokens,
      })
      if (ok) right++
      lines.push(
        `${ok ? 'ok   ' : 'WRONG'} ${Date.now() - began}ms, ${used.prompt_cache_hit_tokens} cached + ${used.prompt_cache_miss_tokens} new, ${used.completion_tokens} out  "${wish}"${ok ? '' : `\n      ${raw}`}`
      )
    }
    if (round < rounds) await new Promise((resolve) => setTimeout(resolve, 8000))
  }
  return { lines, right, of: wishes.length * rounds, cost }
}
