import { load as classAccess } from '@/adaptive/blocks/class_access/data.server'
import { factsOf, type Viewer } from '@/adaptive/blocks/facts.server'
import { load as latestReply } from '@/adaptive/blocks/latest_reply/data.server'
import { learnerFactsOf } from '@/adaptive/blocks/learner-facts.server'
import { load as myCohorts } from '@/adaptive/blocks/my_cohorts/data.server'
import { load as myCourses } from '@/adaptive/blocks/my_courses/data.server'
import { load as newestCertificate } from '@/adaptive/blocks/newest_certificate/data.server'
import { load as nextStep } from '@/adaptive/blocks/next_step/data.server'
import { load as learnerNextStep } from '@/adaptive/blocks/next_step/learner.server'
import { load as programmeDates } from '@/adaptive/blocks/programme_dates/data.server'
import { load as results } from '@/adaptive/blocks/results/data.server'
import { load as team } from '@/adaptive/blocks/team/data.server'
import { load as thisWeek } from '@/adaptive/blocks/this_week/data.server'
import { load as waitingRequests } from '@/adaptive/blocks/waiting_requests/data.server'
import type { Context, Preference } from '@/adaptive/contract/types'
import type { HomeBlock, HomeFigures } from '@/adaptive/home'
import type { Learner } from '@/adaptive/learner.server'

/** The figures of one page, read for one person: what the page depends on, and what is in each block. */
export interface Reading {
  /** The stage they are at, and the blocks with nothing in them. */
  situation(): Promise<Pick<Context, 'stage' | 'nothing'>>
  /** What a block gives up its place for, unless this person asked for it. */
  aside?(chosen: Preference | null): Promise<string[]>
  blocks: { [Block in HomeBlock]?: () => Promise<HomeFigures[Block]> }
}

const WEEK = 7 * 86_400_000
const MANY_COHORTS = 8

/** `since`: when they came on the team. */
export function organisationReading(viewer: Viewer, since: string): Reading {
  const facts = factsOf(viewer)
  return {
    async situation() {
      const all = await facts.summary().catch(() => null)
      const cohorts = all?.cohorts ?? []
      // Boxes that all say "nothing yet" only hide the one thing there is to do.
      if (all?.programmes.length === 0) return { stage: 'empty' }
      return { stage: facts.now - Date.parse(since) < WEEK ? 'first_week' : cohorts.length > MANY_COHORTS ? 'busy' : 'regular' }
    },
    blocks: {
      next_step: () => nextStep(facts),
      my_cohorts: () => myCohorts(facts),
      waiting_requests: () => waitingRequests(facts),
      programme_dates: () => programmeDates(facts),
      team: () => team(facts),
      results: () => results(facts),
      class_access: () => classAccess(facts),
    },
  }
}

export function learnerReading(learner: Learner): Reading {
  const facts = learnerFactsOf(learner)
  /** Could not be read is not "nothing": the block stays, and says so. */
  const empty = async (block: HomeBlock, isEmpty: () => Promise<boolean>) => ((await isEmpty().catch(() => false)) ? [block] : [])
  return {
    async situation() {
      const [none, certificate] = await Promise.all([
        Promise.all([
          empty('my_courses', async () => (await facts.courses()).length === 0),
          empty('this_week', async () => (await facts.week()) === null),
          empty('newest_certificate', async () => (await facts.certificate()) === null),
          empty('latest_reply', async () => (await facts.reply()) === null),
        ]),
        facts.certificate().catch(() => null),
      ])
      const began = Date.parse(learner.places.map(({ since }) => since ?? '').sort()[0] || learner.createdAt || '')
      return { stage: !certificate && facts.now - began < WEEK ? 'first_week' : 'regular', nothing: none.flat() }
    },
    async aside(chosen) {
      const asked = chosen?.changes.some((change) => 'block' in change && change.block === 'this_week' && change.do !== 'hide')
      // An answer that could not be read takes the same place: what is there has to be seen to be missing.
      return !asked && (await facts.reply().then((reply) => reply !== null, () => true)) ? ['this_week'] : []
    },
    blocks: {
      next_step: () => learnerNextStep(facts, learner),
      my_courses: () => myCourses(facts),
      this_week: () => thisWeek(facts),
      newest_certificate: () => newestCertificate(facts),
      latest_reply: () => latestReply(facts),
    },
  }
}
