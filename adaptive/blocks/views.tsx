import type { ComponentType } from 'react'
import type { Answer } from '@/lib/ask-server'
import type { HomeBlock, HomeFigures } from '@/adaptive/home'
import type { Words } from '@/adaptive/packs/words'
import ClassAccess from './class_access/view'
import LatestReply from './latest_reply/view'
import MyCohorts from './my_cohorts/view'
import MyCourses from './my_courses/view'
import NewestCertificate from './newest_certificate/view'
import NextStep from './next_step/view'
import ProgrammeDates from './programme_dates/view'
import Results from './results/view'
import Team from './team/view'
import ThisWeek from './this_week/view'
import WaitingRequests from './waiting_requests/view'

/** What a block may ask of the page it is on. Each goes out as the person the page is about, or not at all. */
export interface PageTools {
  get<T>(path: string): Promise<Answer<T>>
  /** `refusal`: our own words for a no. */
  post<T>(path: string, body: object): Promise<Answer<T> & { refusal: string | null }>
  /** Every figure again, from the server. False: no answer, and what is on the page stays. */
  reload(): Promise<boolean>
}

/** What a block is given: its figures, its heading and the organisation's words. Never who is looking. */
export interface Given<Block extends HomeBlock> {
  figures: HomeFigures[Block]
  title: string
  words: Words
  page: PageTools
}
export type View<Block extends HomeBlock> = (props: Given<Block>) => React.ReactElement | null

export const VIEWS = {
  next_step: NextStep,
  my_cohorts: MyCohorts,
  waiting_requests: WaitingRequests,
  programme_dates: ProgrammeDates,
  team: Team,
  results: Results,
  class_access: ClassAccess,
  my_courses: MyCourses,
  this_week: ThisWeek,
  newest_certificate: NewestCertificate,
  latest_reply: LatestReply,
} satisfies { [Block in HomeBlock]: View<Block> }

/** By name: which figures belong to which view is settled above. */
export const viewOf = (block: HomeBlock) => VIEWS[block] as ComponentType<Omit<Given<HomeBlock>, 'figures'> & { figures: unknown }>
