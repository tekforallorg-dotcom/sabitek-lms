/** How a cohort's member list is asked for, by the page and by the members file. No database access. */

import { placeFigures } from '@/lib/cohorts/places'

/** Members on one page of the list. */
export const MEMBERS_PER_PAGE = 50

/** Over the whole cohort, whatever is searched for or filtered. */
export interface MemberCounts {
  all: number
  active: number
  invited: number
  pending_approval: number
  /** Null when who has finished could not be read. */
  completed: number | null
  removed: number
  withdrawn: number
}

export interface MemberListAnswer<Member> {
  members: Member[]
  /** `total` is everyone who matches the search and the status, on every page. */
  pagination: { page: number; limit: number; total: number; total_pages: number }
  counts: MemberCounts
}

/**
 * How many members each status filter finds. Completed is finished learners as
 * the reports count them, so one who is still active is in both.
 */
export function memberCounts(members: { status: string; finished: boolean | null }[]): MemberCounts {
  const having = (status: string) => members.filter((m) => m.status === status).length
  return {
    all: members.length,
    active: having('active'),
    invited: having('invited'),
    pending_approval: having('pending_approval'),
    completed: placeFigures(members).completed,
    removed: having('removed'),
    withdrawn: having('withdrawn'),
  }
}

/** "Showing 51 to 100 of 132". */
export function showingRange({ page, limit, total }: { page: number; limit: number; total: number }): string {
  return `Showing ${(page - 1) * limit + 1} to ${Math.min(page * limit, total)} of ${total}`
}

export function memberListPath(
  cohortId: string,
  ask: { page: number; limit: number; status: string; search: string }
): string {
  const params = new URLSearchParams({ page: String(ask.page), limit: String(ask.limit) })
  if (ask.status !== 'all') params.set('status', ask.status)
  if (ask.search) params.set('search', ask.search)
  return `/api/cohorts/${cohortId}/members?${params}`
}
