import { createHash } from 'node:crypto'
import type { Change, Context } from '@/adaptive/contract/types'
import type { Words } from '@/adaptive/packs/words'
import { plainWish, understand } from '@/adaptive/engine/understand'
import { onlyTheirs, readAnswer, type Understood } from './gate'

/**
 * From a sentence to changes, by the cheapest way that works:
 *
 *   1. rules       free, at once. The usual wishes.
 *   2. the shelf   free. Somebody has said it before, in any organisation: a
 *                  wish has no name in it, so its answer is anybody's.
 *   3. DeepSeek    at most three hundredths of a cent. The answer goes on the shelf.
 *   4. a list      free. When the AI is off, out of allowance or unsure, the
 *                  person picks the block from a list. Nothing waits for an AI.
 *
 * What it needs from outside is handed in, so the order is tested without any of it.
 */
export interface Helpers {
  shelf: { get(key: string): Promise<Understood | null>; put(key: string, answer: Understood): Promise<void> }
  /** null: switched off. Then nothing anybody typed leaves the site or is kept. Else one request, metered and limited by lib/ai. Throws when it may not or cannot. */
  ask: ((instructions: string, wish: string) => Promise<string>) | null
  instructions: string
  version: string
}

export interface Heard extends Understood {
  by: 'rules' | 'shelf' | 'ai' | 'nobody'
}

/** Something that looks like a person's details has no business on a shared shelf or in a request. */
const PERSONAL = /@|\d{5,}|https?:|www\./i

export async function hear(text: string, context: Context, words: Words, helpers: Helpers): Promise<Heard> {
  const known = understand(text, context, words)
  if (known) return known.length > 0 ? { changes: known, by: 'rules' } : { changes: [], why: 'unclear', by: 'rules' }
  if (PERSONAL.test(text)) return { changes: [], why: 'cannot', by: 'nobody' }

  if (!helpers.ask) return { changes: [], why: 'unclear', by: 'nobody' }
  const wish = plainWish(text)
  // Hashed: the shelf is shared, and nobody should be able to read there what people typed.
  const key = createHash('sha256').update(`${helpers.version}:${context.screen}:${context.role}:${wish}`).digest('hex')
  const saved = await helpers.shelf.get(key).catch(() => null)
  if (saved) return { ...onlyTheirs(saved, context), by: 'shelf' }

  try {
    const answer = readAnswer(await helpers.ask(helpers.instructions, wish)) ?? readAnswer(await helpers.ask(helpers.instructions, wish))
    if (!answer) return { changes: [], why: 'unclear', by: 'nobody' }
    await helpers.shelf.put(key, answer).catch(() => undefined)
    return { ...onlyTheirs(answer, context), by: 'ai' }
  } catch {
    return { changes: [], why: 'unclear', by: 'nobody' }
  }
}

/** What was done, in words, for the line with "Undo" beside it. Made here: an AI's own words are never shown. */
export function told(changes: Change[], titles: (id: string) => string): string {
  const firsts = changes.flatMap((change) => (change.do === 'first' ? [`“${titles(change.block)}”`] : [])).reverse()
  if (firsts.length > 1) return [`${firsts.join(', then ')} are first now.`, told(changes.filter((change) => change.do !== 'first'), titles)].filter(Boolean).join(' ')
  return changes
    .map((change) => {
      switch (change.do) {
        case 'first': return `“${titles(change.block)}” is first now.`
        case 'show': return `“${titles(change.block)}” is on your page.`
        case 'hide': return `“${titles(change.block)}” is hidden.`
        case 'text': return change.to === 'large' ? 'The text is bigger.' : 'The text is back to normal.'
        case 'less': return 'Only the most important things are shown.'
        case 'reset': return 'Your page is as it was at the start.'
      }
    })
    .join(' ')
}
