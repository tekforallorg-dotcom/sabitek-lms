import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { Context } from '@/adaptive/contract/types'
import { allowedBlocks } from '@/adaptive/engine/compose'
import { namesOf } from '@/adaptive/engine/understand'
import { say, wordsOf } from '@/adaptive/packs/words'

/** The instruction files, in the order they are sent: see instructions/README.md for why that order. */
const PARTS = ['10-who-you-are', '20-what-you-may-do', '30-how-to-answer', '40-examples'] as const

let fixed: string | null = null
const fixedPart = () =>
  (fixed ??= PARTS.map((part) => readFileSync(join(process.cwd(), 'adaptive/ai/instructions', `${part}.md`), 'utf8').replace(/\r\n/g, '\n').trim()).join('\n\n'))

/** The neutral words: the list is then the same for every organisation, and so is the beginning of the request. */
const NEUTRAL = wordsOf('other')

/** What DeepSeek is told. `system` is the same for everybody with this role on this screen. */
export function instructionsFor(context: Pick<Context, 'screen' | 'role'>): string {
  const blocks = allowedBlocks({ ...context, organisation: 'training_center', stage: 'regular', device: 'computer', slow: false })
    .filter((block) => block.zone !== 'lead')
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((block) => `${block.id}: ${say(block.says, NEUTRAL)} (${[...new Set([...block.called, ...namesOf(block.id)])].join(', ')})`)
  return `${fixedPart()}\n\nThe blocks of this page:\n${blocks.join('\n')}`
}

/** Changes with the instructions and the catalogue: an answer saved under another version is not used. */
export const versionOf = (instructions: string): string => createHash('sha256').update(instructions).digest('hex').slice(0, 12)
