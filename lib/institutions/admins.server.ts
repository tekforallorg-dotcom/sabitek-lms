import { readAllIn } from '@/lib/read-all'
import { supabaseAdmin } from '@/lib/supabase-admin'

/**
 * Who can run each of these schools: an admin with an active place and an open
 * account. A school nobody can run is not in the answer. Throws when it cannot
 * be read.
 */
export async function adminsOf(institutionIds: string[]): Promise<Map<string, string[]>> {
  const places = await readAllIn(institutionIds, (batch) =>
    supabaseAdmin
      .from('institution_members')
      .select('id, institution_id, user_id, user:users!institution_members_user_id_fkey(status)')
      .in('institution_id', batch)
      .eq('role', 'institution_admin')
      .eq('status', 'active')
  )
  const admins = new Map<string, string[]>()
  for (const { institution_id, user_id, user } of places) {
    if (user?.status === 'active') admins.set(institution_id, [...(admins.get(institution_id) ?? []), user_id])
  }
  return admins
}

/** The names of the schools nobody could run any more if this person's account were closed. */
export async function schoolsThatNeed(userId: string): Promise<string[]> {
  const { data: places, error } = await supabaseAdmin
    .from('institution_members')
    .select('institution_id')
    .eq('user_id', userId)
    .eq('role', 'institution_admin')
    .eq('status', 'active')
  if (error) throw new Error(error.message)
  const admins = await adminsOf(places.map((place) => place.institution_id))
  const alone = [...admins].filter(([, ids]) => ids.every((id) => id === userId)).map(([school]) => school)
  if (alone.length === 0) return []

  const { data: schools, error: unnamed } = await supabaseAdmin.from('institutions').select('name').in('id', alone).order('name')
  if (unnamed) throw new Error(unnamed.message)
  return schools.map((school) => school.name)
}
