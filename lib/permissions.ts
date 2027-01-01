/**
 * What each school role is for, in one place. The server, the page guards and
 * the menus all ask here, so nobody is shown a button the server refuses, or
 * let into a page that is not part of their work.
 *
 *   institution_admin  runs the school: its people, settings and everything below
 *   program_manager    programmes, cohorts, learners and reports
 *   facilitator        the day-to-day of the cohorts they were put on: their learners, and approving them
 *   instructor         their own courses, in the instructor's area; nothing here
 *   viewer             totals in the reports; no learner by name
 */
export const STAFF_ROLES = ['institution_admin', 'program_manager', 'facilitator', 'instructor', 'viewer'] as const
export type StaffRole = (typeof STAFF_ROLES)[number]

const ROLE_NAMES: Record<StaffRole, string> = {
  institution_admin: 'Admin',
  program_manager: 'Programme manager',
  facilitator: 'Facilitator',
  instructor: 'Instructor',
  viewer: 'Viewer',
}
export const roleName = (role: string): string => ROLE_NAMES[role as StaffRole] ?? role.replace(/_/g, ' ')

const ADMIN = ['institution_admin'] as const
const MANAGERS = ['institution_admin', 'program_manager'] as const
const RUNNERS = ['institution_admin', 'program_manager', 'facilitator'] as const

const WHO_MAY = {
  /** The school's dashboard, with its figures and team list. */
  seeDashboard: MANAGERS,
  /** Invite staff, change what they do, take them off the team. */
  manageTeam: ADMIN,
  editSchool: ADMIN,
  seePrograms: RUNNERS,
  /** Create and change programmes, and choose their courses. */
  managePrograms: MANAGERS,
  deletePrograms: ADMIN,
  /** Create, change and close cohorts, and make their join links. */
  manageCohorts: MANAGERS,
  /** See who is in a cohort by name; add, approve, remind and remove them. */
  runCohorts: RUNNERS,
  /** Make sign-in names for a class of pupils with no email address. */
  makeClassLogins: MANAGERS,
  /** See the class list, and give a pupil a new password. */
  resetClassLogins: RUNNERS,
  seeCourseLibrary: MANAGERS,
  seeReports: [...MANAGERS, 'viewer'],
} as const satisfies Record<string, readonly StaffRole[]>

export type StaffAction = keyof typeof WHO_MAY

export function staffMay(role: string | null | undefined, action: StaffAction): boolean {
  return (WHO_MAY[action] as readonly string[]).includes(role ?? '')
}

/** With a place at more than one school, the pages are about the one where they carry the most; of two alike, the one they joined first. Given oldest first. */
export function mostResponsible<T extends { role: string }>(places: T[]): T | null {
  const rank = ({ role }: T) => ['institution_admin', 'program_manager', 'facilitator', 'instructor', 'viewer'].indexOf(role)
  return [...places].sort((a, b) => rank(a) - rank(b))[0] ?? null
}

/** Where each role's work starts, and where they are sent from a page that is not theirs. */
export const STAFF_HOME: Record<StaffRole, string> = {
  institution_admin: '/institution/dashboard',
  program_manager: '/institution/dashboard',
  facilitator: '/institution/cohorts',
  instructor: '/instructor',
  viewer: '/institution/reports',
}

/** The school's pages, most particular first, and what somebody must be able to do to open each. */
const PAGES: [RegExp, StaffAction][] = [
  [/^\/institution\/settings(\/|$)/, 'editSchool'],
  [/^\/institution\/programs\/create(\/|$)/, 'managePrograms'],
  [/^\/institution\/programs(\/|$)/, 'seePrograms'],
  [/^\/institution\/cohorts\/create(\/|$)/, 'manageCohorts'],
  [/^\/institution\/cohorts\/[^/]+\/edit(\/|$)/, 'manageCohorts'],
  [/^\/institution\/cohorts(\/|$)/, 'runCohorts'],
  [/^\/institution\/courses(\/|$)/, 'seeCourseLibrary'],
  [/^\/institution\/reports(\/|$)/, 'seeReports'],
]

/** A page not listed is for those who may see the dashboard. */
export function staffMayOpen(role: string | null | undefined, pathname: string): boolean {
  const needs = PAGES.find(([page]) => page.test(pathname))?.[1] ?? 'seeDashboard'
  return staffMay(role, needs)
}
