import type { Context, Role } from '@/adaptive/contract/types'
import { allowedBlocks, compose } from '@/adaptive/engine/compose'
import type { Figures, HomeBlock, NewHome } from '@/adaptive/home'
import { newPageOf, readPlaces } from '@/adaptive/learner.server'
import { say, wordsOf, type Words } from '@/adaptive/packs/words'
import { learnerReading, organisationReading, type Reading } from '@/adaptive/reading.server'
import { choices, type Page } from '@/adaptive/store.server'
import { newHomeFor, READY, someLearnersHaveIt } from '@/adaptive/switch.server'
import type { ActiveUser } from '@/lib/api-auth'
import { mostResponsible } from '@/lib/permissions'
import { allOf } from '@/lib/read-all'
import { homeOf as routeOf } from '@/lib/route-access'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { InstitutionVerticalType } from '@/lib/vertical-packs'

export interface Visit {
  userId: string
  role: Role
  /** null: somebody who learns on their own. */
  organisation: { id: string; name: string; type: InstitutionVerticalType } | null
  words: Words
}
/** Who is asking, and the figures read for them. Both are made here, together, from the database and nothing else. */
export interface Asked {
  visit: Visit
  reading: Reading
}

/** null: their page is the old one. */
export async function askedBy({ userId, role, createdAt, isSuperAdmin }: ActiveUser): Promise<Asked | null> {
  // Asked together: most people are learners. Of no matter, failure and all, for somebody on a team.
  const reading = someLearnersHaveIt().then((some) => (some && routeOf({ isSuperAdmin, role, membershipRoles: [] }) === '/dashboard' ? readPlaces(userId) : null))
  reading.catch(() => {})
  const staff = await supabaseAdmin
    .from('institution_members')
    .select('role, created_at, institution:institutions(id, name, type, status, terminology_pack)', { count: 'exact' })
    .eq('user_id', userId)
    .eq('status', 'active')
    .order('created_at', { ascending: true })
    .then(allOf)
  const place = mostResponsible(staff)
  if (!place) {
    const where = await reading
    const setting = where && (await newPageOf(where))
    if (!setting) return null
    const { school, type, words } = setting
    return {
      visit: { userId, role: 'learner', organisation: school && { id: school.id, name: school.name, type }, words },
      reading: learnerReading({ ...where, userId, role, createdAt }),
    }
  }

  const school = place.institution
  if (!school || school.status !== 'approved' || !READY.includes(place.role) || !(await newHomeFor(school.id))) return null
  const visit = {
    userId,
    role: place.role as Role,
    organisation: { id: school.id, name: school.name, type: school.type as InstitutionVerticalType },
    words: wordsOf(school.type as InstitutionVerticalType, school.terminology_pack as Record<string, string> | null),
  }
  return { visit, reading: organisationReading({ userId, role: visit.role, institutionId: school.id }, place.created_at) }
}

export interface Device {
  device: Context['device']
  slow: boolean
}

export async function contextOf({ visit, reading }: Asked, { device, slow }: Device): Promise<Context> {
  return { screen: 'home', role: visit.role, organisation: visit.organisation?.type ?? 'other', device, slow, ...(await reading.situation()) }
}

export const pageOf = ({ userId, role, organisation }: Visit): Page => ({ userId, institutionId: organisation?.id ?? null, screen: 'home', role })

export async function homeOf(asked: Asked, device: Device): Promise<NewHome> {
  const { visit, reading } = asked
  const [context, chosen] = await Promise.all([contextOf(asked, device), choices(pageOf(visit))])
  const aside = (await reading.aside?.(chosen.person)) ?? []
  const plan = compose({ ...context, nothing: [...(context.nothing ?? []), ...aside] }, chosen.organisation, chosen.person)
  const figures = Object.fromEntries(
    await Promise.all(
      plan.blocks.map(async ({ id }) => {
        try {
          return [id, await reading.blocks[id as HomeBlock]!()]
        } catch (error) {
          console.error(`[adaptive] ${id} could not be read:`, error)
          return [id, null]
        }
      })
    )
  ) as Figures
  return {
    look: 'new',
    organisation: visit.organisation && { id: visit.organisation.id, name: visit.organisation.name },
    role: visit.role,
    words: visit.words,
    plan,
    figures,
    choices: allowedBlocks(context)
      .filter((block) => block.zone !== 'lead')
      .map((block) => ({
        id: block.id as HomeBlock,
        title: say(block.title, visit.words),
        says: say(block.says, visit.words),
        shown: plan.blocks.some(({ id }) => id === block.id),
      })),
    changed: (chosen.person?.changes.length ?? 0) > 0,
  }
}
