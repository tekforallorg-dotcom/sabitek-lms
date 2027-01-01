import type { Role } from '@/adaptive/contract/types'

/**
 * The menu of each role. Fixed: it is not a block, it is never reordered by use,
 * and nothing a person or an AI says can change it. People find things again
 * because they are where they were. At most five; the words are the
 * organisation's own.
 */
export interface MenuItem {
  label: string
  href: string
}

export const MENUS: Record<Role, readonly MenuItem[]> = {
  learner: [
    { label: 'Home', href: '/dashboard' },
    { label: 'Courses', href: '/courses' },
    { label: 'Certificates', href: '/certificates' },
    { label: 'Join a {cohort}', href: '/cohorts/join' },
  ],
  instructor: [
    { label: 'Home', href: '/instructor' },
    { label: 'Questions', href: '/instructor/questions' },
  ],
  institution_admin: [
    { label: 'Home', href: '/institution/dashboard' },
    { label: '{Cohorts}', href: '/institution/cohorts' },
    { label: '{Programs}', href: '/institution/programs' },
    { label: 'Course library', href: '/institution/courses' },
    { label: 'Reports', href: '/institution/reports' },
  ],
  program_manager: [
    { label: 'Home', href: '/institution/dashboard' },
    { label: '{Cohorts}', href: '/institution/cohorts' },
    { label: '{Programs}', href: '/institution/programs' },
    { label: 'Course library', href: '/institution/courses' },
    { label: 'Reports', href: '/institution/reports' },
  ],
  facilitator: [
    { label: '{Cohorts}', href: '/institution/cohorts' },
    { label: '{Programs}', href: '/institution/programs' },
  ],
  viewer: [{ label: 'Reports', href: '/institution/reports' }],
  platform_admin: [
    { label: 'Home', href: '/admin' },
    { label: 'Organisations', href: '/admin/institutions' },
    { label: 'Users', href: '/admin/users' },
    { label: 'Courses', href: '/admin/courses' },
    { label: 'Analytics', href: '/admin/analytics' },
  ],
}
