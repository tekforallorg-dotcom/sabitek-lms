import { z } from 'zod'
import type { Change, Context } from '@/adaptive/contract/types'
import { allowedBlocks } from '@/adaptive/engine/compose'

/** The only changes there are. What is saved, sent by a browser or answered by an AI is read with this. */
export const changeSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('first'), block: z.string().max(40) }).strict(),
  z.object({ do: z.literal('show'), block: z.string().max(40) }).strict(),
  z.object({ do: z.literal('hide'), block: z.string().max(40) }).strict(),
  z.object({ do: z.literal('text'), to: z.enum(['normal', 'large']) }).strict(),
  z.object({ do: z.literal('less') }).strict(),
  z.object({ do: z.literal('reset') }).strict(),
])

/**
 * The one door an AI's answer comes through. It is read as data, held against
 * the list of changes and against the blocks THIS person may have, and anything
 * else is thrown away. What comes out can be saved and drawn without another
 * thought; what an AI can do at worst is put a page in an odd order.
 */
const answerSchema = z
  .object({
    changes: z.array(changeSchema).max(4),
    why: z.enum(['cannot', 'unclear']).optional(),
  })
  .strict()

export type Understood = { changes: Change[]; why?: 'cannot' | 'unclear' }

/** Null when it is not an answer at all (DeepSeek can send blank text): worth asking once more, never worth guessing. */
export function readAnswer(text: string): Understood | null {
  try {
    const parsed = answerSchema.safeParse(JSON.parse(text.trim()))
    if (!parsed.success) return null
    if (parsed.data.changes.length === 0) return { changes: [], why: parsed.data.why ?? 'unclear' }
    return { changes: parsed.data.changes }
  } catch {
    return null
  }
}

/**
 * For this person. Also on the way out of the cache: an answer is saved once for
 * everybody who says the same, and rights are not the same for everybody.
 *
 * "This first, then that" comes as people say it, the top one first. Each
 * "first" goes above the one before, so those are made in the opposite order.
 */
export function onlyTheirs(answer: Understood, context: Context): Understood {
  const theirs = new Set(allowedBlocks(context).filter((block) => block.zone !== 'lead').map((block) => block.id))
  const allowed = answer.changes.filter((change) => !('block' in change) || theirs.has(change.block))
  const firsts = allowed.filter((change) => change.do === 'first').reverse()
  const changes = allowed.map((change) => (change.do === 'first' ? firsts.shift()! : change))
  return changes.length > 0 ? { changes } : { changes: [], why: answer.why ?? 'cannot' }
}
