import type { InstitutionVerticalType } from '@/lib/vertical-packs'
import type { Role, Screen } from '@/adaptive/contract/types'

/**
 * What an organisation of a type opens on, where it differs from the order in
 * the catalogue. Only differences are written: most need none.
 */
type Starts = Partial<Record<Screen, Partial<Record<Role, readonly string[]>>>>

export const STARTS: Partial<Record<InstitutionVerticalType, Starts>> = {
  // Shared computers and children without an email: getting them in is each day's first work.
  school: {
    home: { institution_admin: ['my_cohorts', 'class_access'], program_manager: ['my_cohorts', 'class_access'], facilitator: ['todays_lesson', 'class_access'] },
  },
  // A funder asks who was reached and who finished; the dates come after.
  ngo: {
    home: { institution_admin: ['results', 'my_cohorts'], program_manager: ['results', 'my_cohorts'] },
    report: { institution_admin: ['completion'], program_manager: ['completion'], viewer: ['completion'] },
  },
  // Compliance: is everybody through by the date.
  government: {
    home: { program_manager: ['programme_dates', 'my_cohorts'] },
    report: { viewer: ['completion', 'four_weeks'] },
  },
  company: { home: { program_manager: ['programme_dates', 'my_cohorts'] } },
}
