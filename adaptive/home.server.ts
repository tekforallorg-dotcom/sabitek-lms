import { factsOf, type Facts } from '@/adaptive/blocks/facts.server'
import { load as classAccess } from '@/adaptive/blocks/class_access/data.server'
import { load as myCohorts } from '@/adaptive/blocks/my_cohorts/data.server'
import { load as nextStep } from '@/adaptive/blocks/next_step/data.server'
import { load as programmeDates } from '@/adaptive/blocks/programme_dates/data.server'
import { load as results } from '@/adaptive/blocks/results/data.server'
import { load as team } from '@/adaptive/blocks/team/data.server'
import { load as waitingRequests } from '@/adaptive/blocks/waiting_requests/data.server'
import type { Context, Role } from '@/adaptive/contract/types'
import { allowedBlocks, compose } from '@/adaptive/engine/compose'
import type { Figures, HomeBlock, HomeFigures, NewHome } from '@/adaptive/home'
import { say, wordsOf, type Words } from '@/adaptive/packs/words'
import { choices, type Page } from '@/adaptive/store.server'
import { newHomeFor, READY } from '@/adaptive/switch.server'
import { mostResponsible } from '@/lib/permissions'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { InstitutionVerticalType } from '@/lib/vertical-packs'

const LOADERS: { [Block in HomeBlock]: (facts: Facts) => Promise<HomeFigures[Block]> } = {
  next_step: nextStep,
  my_cohorts: myCohorts,
  waiting_requests: waitingRequests,
  programme_dates: programmeDates,
  team,
  results,
  class_access: classAccess,
}

const WEEK = 7 * 86_400_000
const MANY_COHORTS = 8

export interface Visit {
  userId: string
  role: Role
  since: string
  organisation: { id: string; name: string; type: InstitutionVerticalType }
  words: Words
}

/** Who this is and where, from the database and nothing else. null: their page is the old one. */
export async function visitOf(userId: string): Promise<Visit | null> {
  const { data, error } = await supabaseAdmin
    .from('institution_members')
    .select('role, created_at, institution:institutions(id, name, type, status, terminology_pack)')
    .eq('user_id', userId)
    .eq('status', 'active')
    .order('created_at', { ascending: true })
  if (error) throw new Error(error.message)
  const place = mostResponsible(data)
  const school = place?.institution
  if (!place || !school || school.status !== 'approved' || !READY.includes(place.role) || !(await newHomeFor(school.id))) return null
  return {
    userId,
    role: place.role as Role,
    since: place.created_at,
    organisation: { id: school.id, name: school.name, type: school.type as InstitutionVerticalType },
    words: wordsOf(school.type as InstitutionVerticalType, school.terminology_pack as Record<string, string> | null),
  }
}

export interface Device {
  device: Context['device']
  slow: boolean
}

export async function contextOf(visit: Visit, { device, slow }: Device, facts: Facts): Promise<Context> {
  const all = await facts.summary().catch(() => null)
  const cohorts = all?.cohorts ?? []
  // Boxes that all say "nothing yet" only hide the one thing there is to do.
  const stage = all?.programmes.length === 0 ? 'empty' : facts.now - Date.parse(visit.since) < WEEK ? 'first_week' : cohorts.length > MANY_COHORTS ? 'busy' : 'regular'
  return { screen: 'home', role: visit.role, organisation: visit.organisation.type, stage, device, slow }
}

export const pageOf = ({ userId, role, organisation }: Visit): Page => ({ userId, institutionId: organisation.id, screen: 'home', role })
export const viewerOf = ({ userId, role, organisation }: Visit) => ({ userId, role, institutionId: organisation.id })

export async function homeOf(visit: Visit, device: Device, facts = factsOf(viewerOf(visit))): Promise<NewHome> {
  const { organisation, role, words } = visit
  const [context, chosen] = await Promise.all([contextOf(visit, device, facts), choices(pageOf(visit))])
  const plan = compose(context, chosen.organisation, chosen.person)
  const figures = Object.fromEntries(
    await Promise.all(
      plan.blocks.map(async ({ id }) => {
        try {
          return [id, await LOADERS[id as HomeBlock](facts)]
        } catch (error) {
          console.error(`[adaptive] ${id} could not be read:`, error)
          return [id, null]
        }
      })
    )
  ) as Figures
  return {
    look: 'new',
    organisation: { id: organisation.id, name: organisation.name },
    role,
    words,
    plan,
    figures,
    choices: allowedBlocks(context)
      .filter((block) => block.zone !== 'lead')
      .map((block) => ({
        id: block.id as HomeBlock,
        title: say(block.title, words),
        says: say(block.says, words),
        shown: plan.blocks.some(({ id }) => id === block.id),
      })),
    changed: (chosen.person?.changes.length ?? 0) > 0,
  }
}
