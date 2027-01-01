import { z } from 'zod'
import { changeSchema, readAnswer } from '@/adaptive/ai/gate'
import type { Helpers } from '@/adaptive/ai/ladder'
import { remember } from '@/adaptive/engine/compose'
import type { Change, Preference, Role, Screen } from '@/adaptive/contract/types'
import { supabaseAdmin } from '@/lib/supabase-admin'

/**
 * What was chosen, kept. The caller has made sure of who is asking and of their
 * role; nothing here takes either from a browser. A page never waits for this or
 * fails on it: when it cannot be read, the page is its default.
 */
export const preferenceSchema = z.object({ v: z.literal(1), changes: z.array(changeSchema).max(40) })

const read = (row: { preference: unknown } | null): Preference | null => {
  const parsed = preferenceSchema.safeParse(row?.preference)
  return parsed.success ? parsed.data : null
}

const quietly = async (ask: PromiseLike<{ data: any; error: unknown }>): Promise<Preference | null> => {
  try {
    const { data, error } = await ask
    if (error) console.error('[adaptive] could not read a choice:', error)
    return error ? null : read(data)
  } catch (error) {
    console.error('[adaptive] could not read a choice:', error)
    return null
  }
}

/** Whose choice, and for which page of theirs: one person can have the same role in two organisations. */
export interface Page {
  userId: string
  /** null: somebody who learns on their own. */
  institutionId: string | null
  screen: Screen
  role: Role
}

const own = ({ userId, institutionId, screen, role }: Page) => {
  const mine = supabaseAdmin.from('adaptive_preferences').select('preference').eq('user_id', userId).eq('screen', screen).eq('role', role)
  return (institutionId ? mine.eq('institution_id', institutionId) : mine.is('institution_id', null)).maybeSingle()
}

export async function choices(page: Page) {
  const { institutionId, screen, role } = page
  const [person, organisation] = await Promise.all([
    quietly(own(page)),
    institutionId
      ? quietly(supabaseAdmin.from('adaptive_defaults').select('preference').eq('institution_id', institutionId).eq('screen', screen).eq('role', role).maybeSingle())
      : null,
  ])
  return { person, organisation }
}

/** Saves, and gives back what was there before: that is all "Undo" needs. */
export async function choose(page: Page, changes: Change[]): Promise<{ now: Preference; before: Preference | null }> {
  const { data, error } = await own(page)
  // Not read is not the same as nothing there: writing now would wipe what they chose.
  if (error) throw error
  const before = read(data)
  const now = remember(before, changes)
  await put(page, now)
  return { now, before }
}

export async function put({ userId, institutionId, screen, role }: Page, preference: Preference): Promise<void> {
  const { error } = await supabaseAdmin
    .from('adaptive_preferences')
    .upsert(
      { user_id: userId, institution_id: institutionId, screen, role, preference: preferenceSchema.parse(preference), updated_at: new Date().toISOString() },
      { onConflict: 'user_id,institution_id,screen,role' }
    )
  if (error) throw error
}

export const shelf: Helpers['shelf'] = {
  async get(key) {
    const { data, error } = await supabaseAdmin.from('adaptive_answers').select('answer').eq('key', key).maybeSingle()
    return error || !data ? null : readAnswer(JSON.stringify(data.answer))
  },
  async put(key, answer) {
    await supabaseAdmin.from('adaptive_answers').upsert({ key, answer }, { onConflict: 'key' })
  },
}
