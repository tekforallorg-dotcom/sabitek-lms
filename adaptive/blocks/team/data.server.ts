import type { Facts } from '@/adaptive/blocks/facts.server'
import { supabaseAdmin } from '@/lib/supabase-admin'

export interface Team {
  people: { name: string; role: string }[]
  more: number
  /** Asked, and not accepted yet. */
  invited: number
}

/** Admins only: the catalogue says so, and the loader is not reached otherwise. */
export async function load({ institutionId, now }: Facts): Promise<Team> {
  const [team, invites] = await Promise.all([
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
  if (team.error || invites.error) throw new Error((team.error ?? invites.error)!.message)
  const people = team.data.map(({ role, user }) => ({ role: role as string, name: (user as { full_name: string | null } | null)?.full_name ?? '' }))
  return { people, more: Math.max(0, (team.count ?? people.length) - people.length), invited: invites.count ?? 0 }
}
