import { expect, it } from 'vitest'
import { runEvals } from '@/adaptive/ai/evals/run'

/** Asks the real DeepSeek, so only when told to: ADAPTIVE_EVALS=1 and a key. */
const key = process.env.DEEPSEEK_API_KEY
it.skipIf(!process.env.ADAPTIVE_EVALS || !key)('DeepSeek follows the instructions', { timeout: 180_000 }, async () => {
  const { lines, right, of, cost } = await runEvals(key!)
  console.log(`${lines.join('\n')}\n\n${right} of ${of} right, $${cost.toFixed(5)} in all`)
  expect(right).toBeGreaterThanOrEqual(of - 1)
})
