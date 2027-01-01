import type { ClassAccess } from '@/adaptive/blocks/class_access/data.server'
import type { NextStep } from '@/adaptive/blocks/next_step/data.server'
import type { MyCohorts } from '@/adaptive/blocks/my_cohorts/data.server'
import type { ProgrammeRow } from '@/adaptive/blocks/programme_dates/data.server'
import type { Results } from '@/adaptive/blocks/results/data.server'
import type { Team } from '@/adaptive/blocks/team/data.server'
import type { WaitingRow } from '@/adaptive/blocks/waiting_requests/data.server'
import type { Plan, Preference, Role } from '@/adaptive/contract/types'
import type { Words } from '@/adaptive/packs/words'

/** The figures of each block of the organisation's home. Types only: none of the loaders reach a browser. */
export interface HomeFigures {
  next_step: NextStep
  my_cohorts: MyCohorts
  waiting_requests: WaitingRow[]
  programme_dates: { rows: ProgrammeRow[]; more: number }
  team: Team
  results: Results
  class_access: ClassAccess
}
export type HomeBlock = keyof HomeFigures

/** null: it could not be read. The rest of the page stands. */
export type Figures = { [Block in HomeBlock]?: HomeFigures[Block] | null }

export interface NewHome {
  look: 'new'
  organisation: { id: string; name: string }
  role: Role
  words: Words
  plan: Plan
  figures: Figures
  /** Everything that could be on this page, for "Change this page". */
  choices: { id: HomeBlock; title: string; says: string; shown: boolean }[]
  /** Is anything about this page their own? */
  changed: boolean
}
/** `old`: this person's page is the one from before. */
export type Home = { look: 'old' } | NewHome

/** What a change answers: the page as it is now, what was done, and what to send back to undo it. */
export type Changed =
  | { understood: true; told: string; before: Preference | null; home: NewHome }
  | { understood: false; why: 'cannot' | 'unclear' }
