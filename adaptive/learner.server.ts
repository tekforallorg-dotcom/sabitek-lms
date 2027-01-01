import { wordsOf, type Words } from '@/adaptive/packs/words'
import { newLearnerHomeFor } from '@/adaptive/switch.server'
import { allInside, allOf } from '@/lib/read-all'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { InstitutionVerticalType } from '@/lib/vertical-packs'

/** A course of a programme, by position. */
export interface ProgramCourseRow {
  course_id: string
  position: number | null
  is_required: boolean | null
  unlock_rules: unknown
}

/** A learner's place in a cohort, with the programme, its courses, and the organisation it belongs to. */
export interface Place {
  cohortId: string
  cohort: string
  status: 'active' | 'completed'
  /** Of the cohort itself: not begun, running, or over. */
  cohortStatus: string | null
  since: string | null
  /** Recorded as finished: it stays so, whatever is added to the programme. */
  finished: boolean
  sponsored: boolean
  program: { id: string; name: string; courses: ProgramCourseRow[] }
  school: { id: string; name: string; type: string; status: string; terminology_pack: unknown } | null
}
/** Learning there now: the place and the cohort both. */
export const isRunning = ({ status, cohortStatus }: Place) => status === 'active' && cohortStatus === 'active'

/** Where somebody learns: read once, before anything about them. */
export interface Places {
  places: Place[]
  /** The cohort they asked to join and were not let into yet. */
  asked: string | null
}
/** Who a learner is here. The caller knows from their account and their teams that this is one (homeOf). */
export interface Learner extends Places {
  userId: string
  createdAt: string | null
  role: string | null
}

const PLACE = `status, joined_at, created_at, completed_at, sponsorship, cohorts!inner(id, name, status,
  programs!inner(id, name, program_courses(course_id, position, is_required, unlock_rules), all_courses:program_courses(count),
    institution:institutions(id, name, type, status, terminology_pack)))` as const

export async function readPlaces(userId: string): Promise<Places> {
  const rows = allOf(
    await supabaseAdmin.from('cohort_members').select(PLACE, { count: 'exact' }).eq('user_id', userId).in('status', ['active', 'completed', 'pending_approval'])
  )
  const newestFirst = rows.sort((a, b) => String(b.joined_at ?? b.created_at ?? '').localeCompare(String(a.joined_at ?? a.created_at ?? '')))
  const weight = ({ status, cohortStatus }: Place) => (status === 'active' ? 0 : 2) + (cohortStatus === 'active' ? 0 : 1)
  return {
    asked: newestFirst.find((row) => row.status === 'pending_approval')?.cohorts.name ?? null,
    places: newestFirst
      .filter((row) => row.status !== 'pending_approval')
      .map(({ status, joined_at, completed_at, sponsorship, cohorts }) => ({
        cohortId: cohorts.id,
        cohort: cohorts.name,
        status: status as Place['status'],
        cohortStatus: cohorts.status,
        since: joined_at,
        finished: status === 'completed' || !!completed_at,
        sponsored: sponsorship === 'institution_sponsored',
        program: {
          id: cohorts.programs.id,
          name: cohorts.programs.name,
          courses: [...allInside(cohorts.programs.program_courses, cohorts.programs.all_courses)].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)),
        },
        school: cohorts.programs.institution,
      }))
      // Where they are learning now comes first: it gives the page its words.
      .sort((a, b) => weight(a) - weight(b)),
  }
}

export interface LearnerSetting {
  school: Place['school']
  type: InstitutionVerticalType
  words: Words
}

/** Where they learn, for the page and for its menu alike. null: their page is the old one. */
export async function newPageOf({ places }: Places): Promise<LearnerSetting | null> {
  const school = places[0]?.school ?? null
  if ((school && school.status !== 'approved') || !(await newLearnerHomeFor(school?.id ?? null))) return null
  const type = (school?.type ?? 'other') as InstitutionVerticalType
  return { school, type, words: wordsOf(type, (school?.terminology_pack ?? null) as Record<string, string> | null) }
}
