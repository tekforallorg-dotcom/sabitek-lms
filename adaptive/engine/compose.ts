import { blockCalled, blocksFor } from '@/adaptive/blocks/catalogue'
import type { BlockManifest, Change, Context, PlacedBlock, Plan, Preference } from '@/adaptive/contract/types'
import { STARTS } from '@/adaptive/packs/layouts'
import { staffMay } from '@/lib/permissions'

/**
 * From who somebody is, where, and what they chose, to the page. Pure and quick:
 * the same answer for the same question, no database and no AI. This runs for
 * every page; an AI is asked only to understand a sentence, never to draw.
 *
 * The layers, each over the one before:
 *   1. the role's blocks, in the catalogue's order
 *   2. what an organisation of this type opens on
 *   3. what the organisation set for its people
 *   4. what the person chose
 *   5. the limits below, which nobody can go past
 */

/** How much is on a page. Fewer things at first, and on a phone. */
const MOST: Record<Context['stage'], number> = { empty: 1, first_week: 3, regular: 4, busy: 6 }
const MOST_ON_A_PHONE = 5
/** With everything somebody added. Past this the one they asked for longest ago makes room. */
const MOST_EVER = { phone: 6, computer: 8 }
const MOST_CHANGES = 40

const may = (block: BlockManifest, { role, nothing }: Context): boolean =>
  !nothing?.includes(block.id) && block.roles.includes(role) && (!block.needs || role === 'platform_admin' || staffMay(role, block.needs))

/** The blocks this person could have here: what the AI is told of, and what "add" offers. */
export const allowedBlocks = (context: Context): BlockManifest[] =>
  blocksFor(context.screen, context.role).filter((block) => may(block, context))

const toFront = (ids: string[], first: readonly string[]) => [...first.filter((id) => ids.includes(id)), ...ids.filter((id) => !first.includes(id))]

export function compose(context: Context, organisation: Preference | null = null, person: Preference | null = null): Plan {
  const allowed = allowedBlocks(context)
  const isLead = (id: string) => blockCalled(id)?.zone === 'lead'
  const starts = STARTS[context.organisation]?.[context.screen]?.[context.role] ?? []

  let order = toFront(allowed.map((block) => block.id), starts)
  let text: Plan['text'] = 'normal'
  const usual = context.device === 'phone' ? Math.min(MOST[context.stage], MOST_ON_A_PHONE) : MOST[context.stage]
  let most = usual
  const hidden = new Set<string>()
  const wanted = new Set<string>()

  for (const change of [...(organisation?.changes ?? []), ...(person?.changes ?? [])].slice(-MOST_CHANGES)) {
    if (change.do === 'reset') {
      order = toFront(allowed.map((block) => block.id), starts)
      text = 'normal'
      most = usual
      hidden.clear()
      wanted.clear()
    } else if (change.do === 'text') text = change.to
    else if (change.do === 'less') {
      // Said after adding things, it means those as well. What is added after it is still added.
      most = Math.min(usual, 3)
      wanted.clear()
    }
    // Not theirs, or gone from the catalogue since it was saved: as if it had not been said.
    else if (!order.includes(change.block) || isLead(change.block)) continue
    else if (change.do === 'hide') {
      hidden.add(change.block)
      wanted.delete(change.block)
    } else {
      hidden.delete(change.block)
      wanted.delete(change.block)
      wanted.add(change.block)
      if (change.do === 'first') order = toFront(order, [change.block])
    }
  }

  const lead = order.filter(isLead).slice(0, 1)
  const rest = order.filter((id) => !isLead(id) && !hidden.has(id))
  // What was asked for is never what falls off the end.
  const room = Math.min(Math.max(most - lead.length, wanted.size), MOST_EVER[context.device] - lead.length)
  const kept = new Set([...[...wanted].reverse(), ...rest.filter((id) => !wanted.has(id))].slice(0, room))
  const page = rest.filter((id) => kept.has(id))
  // On a slow line pictures come last, unless they were asked for. The order changes, never what is there.
  const late = (id: string) => context.slow && !!blockCalled(id)!.heavy && !wanted.has(id)

  return { v: 1, screen: context.screen, blocks: arrange([...lead, ...page.filter((id) => !late(id)), ...page.filter(late)], context), text }
}

/** Sizes, so that no half stands alone: two halves make a row, a lone one fills it. */
function arrange(ids: string[], { device }: Context): PlacedBlock[] {
  const placed: PlacedBlock[] = ids.map((id) => ({ id, size: device === 'phone' ? 'full' : blockCalled(id)!.sizes[0] }))
  for (let i = 0; i < placed.length; i++) {
    if (placed[i].size !== 'half') continue
    if (placed[i + 1]?.size === 'half') i++
    else placed[i] = { ...placed[i], size: 'full' }
  }
  return placed
}

/** Adds a change to what somebody chose, without keeping what it makes pointless. */
export function remember(preference: Preference | null, changes: Change[]): Preference {
  let kept = preference?.changes ?? []
  for (const change of changes) {
    if (change.do === 'reset') kept = []
    else {
      kept = kept.filter((old) =>
        'block' in change ? !('block' in old && old.block === change.block) : old.do !== change.do
      )
      kept = [...kept, change]
    }
  }
  return { v: 1, changes: kept.slice(-MOST_CHANGES) }
}
