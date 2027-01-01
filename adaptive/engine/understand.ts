import type { Change, Context } from '@/adaptive/contract/types'
import type { Words } from '@/adaptive/packs/words'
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
  [/\b(start over|reset|as it was|put it back|default)\b/, { do: 'reset' }],
  [/\b(bigger|larger|large|big)\b.*\b(text|letters|words|writing|font)\b|\b(text|letters|writing|font)\b.*\b(bigger|larger|large)\b|\bcan'?t (see|read)\b/, { do: 'text', to: 'large' }],
  [/\b(smaller|normal)\b.*\b(text|letters|writing|font)\b/, { do: 'text', to: 'normal' }],
  [/\b(too much|less|simpler|simple|only what (needs|i need)|fewer things|keep it simple)\b/, { do: 'less' }],
]
const FIRST = /\b(first|top|before|up|most important)\b/
const HIDE = /\b(hide|remove|don'?t (show|need|want)|no more|take (away|off)|without|close)\b/
const SHOW = /\b(show|add|bring|see|want|need|put|give|open)\b/
/** Two wishes in one, or a condition: left to something cleverer. */
const INVOLVED = /\b(and|but|then|if|when|except|unless|instead|not)\b/

export function understand(text: string, context: Context, words: Words): Change[] | null {
  const wish = plainWish(text)
  if (!wish) return []
  if (INVOLVED.test(wish.replace(/don't (show|need|want)/g, ''))) return null

  const setting = SAYS.find(([pattern]) => pattern.test(wish))
  const blocks = allowedBlocks(context).filter((block) => block.zone !== 'lead')
  const named = blocks
    .map((block) => {
      const own = ['learners', 'cohorts', 'programs'].filter((name) => block.says.toLowerCase().includes(`{${name}}`) || block.says.toLowerCase().includes(`{${name.slice(0, -1)}}`))
      const names = [...block.called, ...(block.id === 'my_cohorts' || block.id === 'programme_dates' ? own.map((name) => words[name as keyof Words]) : [])]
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
