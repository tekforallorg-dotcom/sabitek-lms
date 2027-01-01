import { wordsOf, type Words } from '@/adaptive/packs/words'
import { newLearnerHomeFor } from '@/adaptive/switch.server'
import { must } from '@/lib/access/course-open.server'
import { homeOf, isPlatformAdmin } from '@/lib/route-access'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { InstitutionVerticalType } from '@/lib/vertical-packs'

/** A learner's place in a cohort, with the programme and the organisation it belongs to. */
export interface Place {
  cohort: string
  status: 'active' | 'completed'
  /** Of the cohort itself. */
  cohortStatus: string | null
  since: string | null
  program: { id: string; name: string }
  school: { id: string; name: string; type: string; status: string; terminology_pack: unknown } | null
}

/** Who a learner is here: read once, before anything about them. */
export interface Learner {
  userId: string
  createdAt: string | null
  role: string | null
  places: Place[]
  /** The cohort they asked to join and were not let into yet. */
  asked: string | null
}

const PLACE = 'status, joined_at, created_at, cohorts!inner(name, status, programs!inner(id, name, institution:institutions(id, name, type, status, terminology_pack)))'

/**
 * Null: this is not a learner. The caller has seen that they have no place on
 * a team; the rest of the rule is the one that sends people home (homeOf).
 */
export async function readLearner(userId: string): Promise<Learner | null> {
  const [account, rows] = await Promise.all([
    supabaseAdmin.from('users').select('role, is_super_admin, status, created_at').eq('id', userId).maybeSingle().then(must),
    supabaseAdmin.from('cohort_members').select(PLACE).eq('user_id', userId).in('status', ['active', 'completed', 'pending_approval']).then(must),
  ])
  if (homeOf({ isSuperAdmin: isPlatformAdmin(account), role: account?.role ?? null, membershipRoles: [] }) !== '/dashboard') return null
  const newestFirst = (rows ?? []).sort((a, b) => String(b.joined_at ?? b.created_at ?? '').localeCompare(String(a.joined_at ?? a.created_at ?? '')))
  const weight = ({ status, cohortStatus }: Place) => (status === 'active' ? 0 : 2) + (cohortStatus === 'active' ? 0 : 1)
  return {
    userId,
    createdAt: account?.created_at ?? null,
    role: account?.role ?? null,
    asked: newestFirst.find((row) => row.status === 'pending_approval')?.cohorts.name ?? null,
    places: newestFirst
      .filter((row) => row.status !== 'pending_approval')
      .map(({ status, joined_at, cohorts }) => ({
        cohort: cohorts.name,
        status: status as Place['status'],
        cohortStatus: cohorts.status,
        since: joined_at,
        program: { id: cohorts.programs.id, name: cohorts.programs.name },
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
export async function newPageOf({ places }: Learner): Promise<LearnerSetting | null> {
  const school = places[0]?.school ?? null
  if ((school && school.status !== 'approved') || !(await newLearnerHomeFor(school?.id ?? null))) return null
  const type = (school?.type ?? 'other') as InstitutionVerticalType
  return { school, type, words: wordsOf(type, (school?.terminology_pack ?? null) as Record<string, string> | null) }
}
