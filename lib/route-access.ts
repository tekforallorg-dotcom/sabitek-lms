/**
 * Server-side access rules for the role-restricted page areas.
 *
 * Middleware calls this before a page under /admin, /instructor or
 * /institution is served, so someone without the role is redirected by the
 * server instead of being sent the page and bounced by a client component.
 * The client guards (components/admin/AdminGuard, components/auth/RouteGuard)
 * stay in place for in-app navigation; the rules here mirror theirs.
 *
 * `decideAreaAccess` is a pure function so the rules can be unit tested.
 */

import { mostResponsible, STAFF_HOME, staffMayOpen, type StaffRole } from '@/lib/permissions'

export type ProtectedArea = 'admin' | 'instructor' | 'institution'

/**
 * THE rule for who is a platform admin. The home route, the server's page
 * rules and the browser's guards all ask here: when one of them had a stricter
 * rule than the others, a suspended admin was sent to and fro without end.
 */
export function isPlatformAdmin(
  account: { is_super_admin?: boolean | null; status?: string | null } | null | undefined
): boolean {
  return account?.is_super_admin === true && account.status === 'active'
}

/** What we need to know about a user to decide. */
export interface AreaFacts {
  isSuperAdmin: boolean
  /** users.role: 'learner' | 'instructor' | 'admin' */
  role: string | null
  /** Roles of the user's ACTIVE institution memberships. */
  membershipRoles: string[]
  /** The account was suspended, deactivated or deleted: the same rule as lib/account-gate.ts. Says nothing about where they belong. */
  closed?: boolean
}

function isUnder(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(prefix + '/')
}

/** Which restricted area a path belongs to, if any. */
export function getProtectedArea(pathname: string): ProtectedArea | null {
  if (isUnder(pathname, '/admin')) return 'admin'
  if (isUnder(pathname, '/instructor')) return 'instructor'
  if (isUnder(pathname, '/institution')) return 'institution'
  return null
}

/**
 * May a signed-in user with these facts open this path?
 *
 * - admin:       platform super admins only.
 * - instructor:  users whose role is instructor, anyone holding an active
 *                institution membership as an instructor, and super admins.
 * - institution: what their role at the school is for, page by page (see
 *                lib/permissions.ts), and super admins. /institution/apply is open to every signed-in
 *                user, because it is how you become an institution.
 */
export function decideAreaAccess(area: ProtectedArea, pathname: string, facts: AreaFacts): boolean {
  if (facts.isSuperAdmin) return true

  switch (area) {
    case 'admin':
      return false
    case 'instructor':
      return facts.role === 'instructor' || facts.membershipRoles.includes('instructor')
    case 'institution':
      if (pathname === '/institution/apply') return true
      return staffMayOpen(mainRole(facts), pathname)
  }
}

const mainRole = (facts: AreaFacts) => mostResponsible(facts.membershipRoles.map((role) => ({ role })))?.role

/** Where somebody's own work starts. Anybody turned away from a page is sent here too. */
export function homeOf(facts: AreaFacts): string {
  if (facts.isSuperAdmin) return '/admin'
  const atSchool = STAFF_HOME[mainRole(facts) as StaffRole]
  if (atSchool) return atSchool
  return facts.role === 'instructor' ? '/instructor' : '/dashboard'
}

/**
 * If the facts could not be loaded (database hiccup), should the request be
 * let through? Admin fails closed. The other two fail open to the page, where
 * the client guard and the API routes' own checks still apply, so a transient
 * error does not lock instructors and institutions out of their workspace.
 */
export function allowWhenFactsUnavailable(area: ProtectedArea): boolean {
  return area !== 'admin'
}
