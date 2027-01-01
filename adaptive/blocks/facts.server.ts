import type { Role } from '@/adaptive/contract/types'
import { initials } from '@/lib/instructor-home/plain'
import { staffMay, type StaffAction } from '@/lib/permissions'
import { supabaseAdmin } from '@/lib/supabase-admin'

const WEEK = 7 * 86_400_000
const FACES = 6

/** Who is asking, from the database. No figure is read without one. */
export interface Viewer {
  userId: string
  role: Role
  institutionId: string
}

export interface CohortFacts {
  id: string
  name: string
  program: string
  start: string | null
  /** Somebody looks after it from day to day. */
  led: boolean
  /** Learners with a place. */
  places: number
  /** Of them, those who finished a lesson of this programme in the last seven days. */
  learned: number
  /** Of them, those who sign in with a name the organisation made. */
  logins: number
  waiting: number
  waiting_since: string | null
}
export interface ProgrammeFacts {
  id: string
  name: string
  status: string
  start: string | null
  end: string | null
  has_courses: boolean
  has_cohort: boolean
}
export interface Summary {
  programmes: ProgrammeFacts[]
  cohorts: CohortFacts[]
  learners: number
  learned: number
}

/**
 * What the blocks of an organisation's page are made from: counted in the
 * database, read once at most, and only when a block needs it. The right to each
 * is asked here, where it is read, and not only where the page is put together:
 * a block listed for the wrong role gets nothing. A facilitator gets the cohorts
 * they run and no others.
 */
export function factsOf(viewer: Viewer, now = Date.now()) {
  const { institutionId, userId, role } = viewer
  const may = (action: StaffAction) => staffMay(role, action)
  const must = (action: StaffAction) => {
    if (!may(action)) throw new Error(`${role} may not ${action}`)
  }
  const once = <T>(read: () => Promise<T>) => {
    let asked: Promise<T> | undefined
    return () => (asked ??= read())
  }

  const summary = once(async (): Promise<Summary> => {
    must('runCohorts')
    const { data, error } = await supabaseAdmin.rpc('organisation_home', {
      p_institution: institutionId,
      p_since: new Date(now - WEEK).toISOString(),
      ...(role === 'facilitator' ? { p_facilitator: userId } : {}),
    })
    if (error) throw new Error(error.message)
    return data as unknown as Summary
  })

  /** Of the people waiting longest. Only the letters leave the server; without them the page is as useful. */
  const waitingInitials = async (cohort: string): Promise<string[]> => {
    if (!(await summary()).cohorts.some(({ id }) => id === cohort)) throw new Error('not their cohort')
    const first = await supabaseAdmin
      .from('cohort_members')
      .select('user_id')
      .eq('cohort_id', cohort)
      .eq('status', 'pending_approval')
      .order('applied_at', { ascending: true })
      .limit(FACES)
    if (!first.data?.length) return []
    const { data } = await supabaseAdmin.from('users').select('id, full_name').in('id', first.data.map(({ user_id }) => user_id))
    return (data ?? []).map(({ full_name }) => initials(full_name ?? '')).filter(Boolean)
  }

  const team = async () => {
    must('manageTeam')
    const [people, invites] = await Promise.all([
      supabaseAdmin
        .from('institution_members')
        .select('role, user:users!user_id(full_name)', { count: 'exact' })
        .eq('institution_id', institutionId)
        .eq('status', 'active')
        .order('created_at', { ascending: true })
        .limit(5),
      supabaseAdmin
        .from('institution_invites')
        .select('id', { count: 'exact', head: true })
        .eq('institution_id', institutionId)
        .eq('status', 'ACTIVE')
        .or(`expires_at.is.null,expires_at.gt.${new Date(now).toISOString()}`),
    ])
    if (people.error || invites.error) throw new Error((people.error ?? invites.error)!.message)
    return {
      people: people.data.map((one) => ({ role: one.role as string, name: (one.user as { full_name: string | null } | null)?.full_name ?? '' })),
      total: people.count ?? people.data.length,
      invited: invites.count ?? 0,
    }
  }
  return { now, may, must, summary, waitingInitials, team }
}
export type Facts = ReturnType<typeof factsOf>

/** Nigerian days: a cohort starts in the morning there, not at midnight in London. */
export const today = (now: number) => new Date(now + 3_600_000).toISOString().slice(0, 10)
