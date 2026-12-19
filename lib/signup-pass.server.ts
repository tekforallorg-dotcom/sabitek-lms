import { randomUUID } from 'node:crypto'
import { supabaseAdmin } from '@/lib/supabase-admin'

export type SignupPassPurpose = 'class_account' | 'institution_application'

/**
 * Let the sign-up gate through for ONE account the server is about to create.
 *
 * The gate (`enforce_signup_gate` in the database) refuses new accounts unless
 * public sign-up is on or the person holds an invite. It cannot see that the
 * server is the one asking: the sign-in service adds the account's row first
 * and only writes the server's app metadata afterwards. So the server writes a
 * pass just before it asks for the account, and the gate uses the pass up.
 *
 * A pass names the address AND the id the account will have. This function
 * chooses that id (or takes the one given, when the caller has its own reason
 * for the id) and returns it; pass it to `auth.admin.createUser` as `id`.
 * Nobody signing up in the ordinary way can choose their account's id, so
 * nobody else can use the pass, even for the same address in the same moment.
 * It lasts two minutes and works once.
 *
 * Returns null when the pass could not be written; do not go on to create the
 * account then.
 */
export async function issueSignupPass(email: string, purpose: SignupPassPurpose, forUserId?: string): Promise<string | null> {
  const userId = forUserId ?? randomUUID()
  // A caller that brings its own id may have left a pass for it behind (an earlier try at another address).
  if (forUserId) await supabaseAdmin.from('signup_passes').delete().eq('user_id', forUserId)
  // One row per pass. Two requests for the same address each hold their own, so neither undoes the other's.
  const { error } = await supabaseAdmin.from('signup_passes').insert({
    email: email.trim().toLowerCase(),
    user_id: userId,
    purpose,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 2 * 60_000).toISOString(),
  })
  if (error) {
    console.error('Sign-up pass could not be written:', error.message)
    return null
  }
  return userId
}

/** Take back a pass that was not used (the account could not be created). Unused passes also run out by themselves. */
export async function withdrawSignupPass(email: string, userId: string): Promise<void> {
  await supabaseAdmin.from('signup_passes').delete().eq('user_id', userId).eq('email', email.trim().toLowerCase())
}
