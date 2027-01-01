import type { Change, Context } from '@/adaptive/contract/types'
import type { Words } from '@/adaptive/packs/words'
import { anybodysWords } from '@/adaptive/packs/word-sets'
import { allowedBlocks } from '@/adaptive/engine/compose'

/**
 * What somebody typed, understood without an AI. Free, instant, and right for
 * the things people say most. Null when it is not sure: only then is the saved
 * answer of somebody who said the same looked up, and only then an AI asked.
 */
export const LONGEST_WISH = 160

/** One way of writing a wish: what the cache is keyed by, and all an AI ever sees of it. */
export function plainWish(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LONGEST_WISH)
}

const SAYS: [RegExp, Change][] = [
  [/\b(start (over|again|afresh)|reset|(as|how|the way) it was|put it back|default|original|undo (everything|all)|back to normal)\b/, { do: 'reset' }],
  [/\b(bigger|larger|large|big)\b.*\b(text|letters|words|writing|font)\b|\b(text|letters|writing|font)\b.*\b(bigger|larger|large)\b|\bcan(no|')?t (see|read)\b|\b(too small|hard to (see|read)|my eyes|zoom in)\b/, { do: 'text', to: 'large' }],
  [/\b(smaller|normal)\b.*\b(text|letters|writing|font)\b/, { do: 'text', to: 'normal' }],
  [/\b(too (much|many|busy|full|crowded)|less|simpler|simple|simplify|cluttered|declutter|clean (up|it)|tidy|only what (needs|i need|matters)|just the (basics|important)|fewer (things)?)\b/, { do: 'less' }],
]
const FIRST = /\b(first|top|before|up|above|most important|(start|begin|open|lead) with|at the (start|beginning|front))\b/
const HIDE = /\b(hide|remove|don'?t (show|need|want|use|like)|no more|take (away|off|out)|without|close|get rid of|drop|delete|comot|never (use|look at))\b/
const SHOW = /\b(show|add|bring|see|want|need|put|give|open|include|display|where (is|are)|let me|check)\b/
/** Two wishes in one, or a condition: left to something cleverer. */
const INVOLVED = /\b(and|but|then|if|when|except|unless|instead|not)\b/

/** The blocks that are about one thing go by every name for it, this organisation's own first. */
export const namesOf = (block: string, words?: Words): string[] =>
  block === 'my_cohorts' ? [...(words ? [words.cohorts, words.cohort] : []), ...anybodysWords('cohort')]
  : block === 'programme_dates' ? [...(words ? [words.programs, words.program] : []), ...anybodysWords('program')]
  : []

export function understand(text: string, context: Context, words: Words): Change[] | null {
  const wish = plainWish(text)
  if (!wish) return []
  if (INVOLVED.test(wish.replace(/don't (show|need|want|use|like)/g, ''))) return null

  const setting = SAYS.find(([pattern]) => pattern.test(wish))
  const blocks = allowedBlocks(context).filter((block) => block.zone !== 'lead')
  const taken = new Set(blocks.flatMap((block) => block.called))
  const named = blocks
    .map((block) => {
      const names = [...block.called, ...namesOf(block.id, words).filter((name) => !taken.has(name))]
      return { id: block.id, length: Math.max(0, ...names.filter((name) => new RegExp(`\\b${name.replace(/'/g, "'?")}\\b`).test(wish)).map((name) => name.length)) }
    })
    .filter((block) => block.length > 0)
    .sort((a, b) => b.length - a.length)

  if (setting) return named.length === 0 ? [setting[1]] : null
  // Two blocks fit equally well: asking is better than guessing.
  if (named.length === 0 || (named[1] && named[1].length === named[0].length)) return null
  const block = named[0].id
  if (HIDE.test(wish)) return [{ do: 'hide', block }]
  if (FIRST.test(wish)) return [{ do: 'first', block }]
  return SHOW.test(wish) ? [{ do: 'show', block }] : null
}
