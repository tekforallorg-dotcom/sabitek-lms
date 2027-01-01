import type { ComponentType } from 'react'
import type { HomeBlock, HomeFigures } from '@/adaptive/home'
import type { Words } from '@/adaptive/packs/words'
import ClassAccess from './class_access/view'
import MyCohorts from './my_cohorts/view'
import NextStep from './next_step/view'
import ProgrammeDates from './programme_dates/view'
import Results from './results/view'
import Team from './team/view'
import WaitingRequests from './waiting_requests/view'

/** What a block is given: its figures, its heading and the organisation's words. Never who is looking. */
export type View<Block extends HomeBlock> = (props: { figures: HomeFigures[Block]; title: string; words: Words }) => React.ReactElement

export const VIEWS = {
  next_step: NextStep,
  my_cohorts: MyCohorts,
  waiting_requests: WaitingRequests,
  programme_dates: ProgrammeDates,
  team: Team,
  results: Results,
  class_access: ClassAccess,
} satisfies { [Block in HomeBlock]: View<Block> }

/** By name: which figures belong to which view is settled above. */
export const viewOf = (block: HomeBlock) => VIEWS[block] as ComponentType<{ figures: unknown; title: string; words: Words }>
