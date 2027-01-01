import { supabaseAdmin } from '@/lib/supabase-admin'
import { isPlatformAdmin } from '@/lib/route-access'
import { staffMay, type StaffAction, type StaffRole } from '@/lib/permissions'

/**
 * Who somebody is, for API routes. A lookup that fails throws: "could not
 * check" is a 500, never a yes, and never a no that looks like a decision.
 * (A closed account does not get this far: see lib/account-gate.server.ts.)
 */
export async function isActivePlatformAdmin(userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('users')
    .select('is_super_admin, status')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return isPlatformAdmin(data)
}

/** What this person does at this school; null when they are not on its team. */
export async function staffRoleAt(userId: string, institutionId: string): Promise<StaffRole | null> {
  const { data, error } = await supabaseAdmin
    .from('institution_members')
    .select('role')
    .eq('institution_id', institutionId)
    .eq('user_id', userId)
    .eq('status', 'active')
    .maybeSingle()
  if (error) throw new Error(error.message)
  return (data?.role as StaffRole | undefined) ?? null
}

export async function mayAtSchool(userId: string, institutionId: string, action: StaffAction): Promise<boolean> {
  return staffMay(await staffRoleAt(userId, institutionId), action)
}

/** The classes this facilitator was put on. */
export async function classesOfFacilitator(userId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin.from('cohort_facilitators').select('cohort_id').eq('user_id', userId)
  if (error) throw new Error(error.message)
  return (data ?? []).map((row) => row.cohort_id)
}

/** With this role at the school, may they do this in this class? A facilitator works in the classes they were put on. */
export async function roleMayInCohort(
  userId: string,
  cohortId: string,
  role: string | null | undefined,
  action: StaffAction
): Promise<boolean> {
  if (!staffMay(role, action)) return false
  return role !== 'facilitator' || (await classesOfFacilitator(userId)).includes(cohortId)
}

export async function mayInCohort(userId: string, cohortId: string, action: StaffAction): Promise<boolean> {
  const school = await schoolOfCohort(cohortId)
  return school !== null && roleMayInCohort(userId, cohortId, await staffRoleAt(userId, school), action)
}

/** The school a cohort belongs to; null when there is no such cohort. */
export async function schoolOfCohort(cohortId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('cohorts')
    .select('programs!inner(institution_id)')
    .eq('id', cohortId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data?.programs.institution_id ?? null
}

/** Approved, and not suspended since. Anybody can apply for a school, and is its admin while it waits. */
export async function isSchoolOpen(institutionId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.from('institutions').select('status').eq('id', institutionId).maybeSingle()
  if (error) throw new Error(error.message)
  return data?.status === 'approved'
}
