import type { StaffAction, StaffRole } from '@/lib/permissions'
import type { InstitutionVerticalType } from '@/lib/vertical-packs'

/**
 * The words the whole adaptive system is written in. Nothing here knows about
 * React, the database or an AI: every other folder depends on this one, and
 * this one on none of them.
 */

/** The screens that are composed. Everything else (a lesson, a quiz, a form) is fixed, always. */
export type Screen = 'home' | 'report'

/** What somebody is here, one at a time: a person with two roles switches. */
export type Role = 'learner' | StaffRole | 'platform_admin'

/** Nothing there to show yet, their first days, everyday use, or a person with a lot to look after. */
export type Stage = 'empty' | 'first_week' | 'regular' | 'busy'

/** Where a block may stand. The order of the zones on the page never changes. */
export type Zone = 'lead' | 'main' | 'side'
export type Size = 'full' | 'half'

/**
 * Everything a layout may depend on. No name, no address, no id of a person:
 * what is not in here cannot reach a layout, a cache or an AI.
 */
export interface Context {
  screen: Screen
  role: Role
  organisation: InstitutionVerticalType
  stage: Stage
  /** Phones get one column and fewer blocks. */
  device: 'phone' | 'computer'
  /** A slow line: pictures come last. */
  slow: boolean
  /** Blocks with nothing in them for this person now, by what the server read: not placed, and not offered. */
  nothing?: readonly string[]
}

/**
 * What a block is, apart from how it looks and where its figures come from.
 * This is the only thing the rules, the AI and the tests ever see of it.
 */
export interface BlockManifest {
  /** Never reused and never renamed: saved layouts hold it. */
  id: string
  /** Its heading, and its name in "Change this page". Takes the organisation's words, as `says` does. */
  title: string
  /** What it answers, in one sentence. Shown to the person and to the AI. `{learners}` and the like become the organisation's own words. */
  says: string
  screen: Screen
  zone: Zone
  sizes: readonly [Size, ...Size[]]
  roles: readonly Role[]
  /** The right it needs (lib/permissions.ts). Its data loader asks again. */
  needs?: StaffAction
  /** Lower comes first when nothing else decides. */
  order: number
  /** What people call it, besides `says`. Lower case; the organisation's words are added by themselves. */
  called: readonly string[]
  /** It fetches pictures or many rows: last to appear on a slow line. */
  heavy?: boolean
}

export interface PlacedBlock {
  id: string
  size: Size
}

/** A page, as saved, cached and drawn. Ids and two settings: there is nothing in it to attack. */
export interface Plan {
  v: 1
  screen: Screen
  blocks: PlacedBlock[]
  text: 'normal' | 'large'
}

/**
 * One wish, understood. A person or the AI can only ever say these things.
 * Small on purpose: the answer to "show my cohorts first" is one line.
 */
export type Change =
  | { do: 'first' | 'show' | 'hide'; block: string }
  | { do: 'text'; to: 'normal' | 'large' }
  | { do: 'less' }
  | { do: 'reset' }

/** What somebody chose for one screen. Changes and not a finished page, so a better default still reaches them. */
export interface Preference {
  v: 1
  changes: Change[]
}
