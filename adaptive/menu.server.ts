import { MENUS, type MenuItem } from '@/adaptive/packs/menus'
import { say, wordsOf } from '@/adaptive/packs/words'
import { newHomeFor, READY } from '@/adaptive/switch.server'
import type { InstitutionVerticalType } from '@/lib/vertical-packs'

/** Somebody's menu in their organisation's words. null: the usual one. */
export async function menuFor(
  role: string,
  school: { id: string; type: string; status: string; terminology_pack: unknown }
): Promise<MenuItem[] | null> {
  if (!READY.includes(role) || school.status !== 'approved' || !(await newHomeFor(school.id))) return null
  const words = wordsOf(school.type as InstitutionVerticalType, school.terminology_pack as Record<string, string> | null)
  return MENUS[role as keyof typeof MENUS].map(({ label, href }) => ({ label: say(label, words), href }))
}
