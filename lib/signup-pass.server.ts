import { supabaseAdmin } from '@/lib/supabase-admin'

export type SignupPassPurpose = 'class_account' | 'team_invite' | 'institution_application'

/**
 * Let the sign-up gate through for ONE account the server is about to create.
 *
 * The gate (`enforce_signup_gate` in the database) refuses new accounts unless
 * public sign-up is on or the person holds an invite. It cannot see that the
 * server is the one asking: the sign-in service adds the account's row first
 * and only writes the server's app metadata afterwards. So the server writes a
 * pass for the exact address just before it asks for the account, and the gate
 * uses the pass up. A pass lasts two minutes and works once.
 *
 * Call this immediately before `supabaseAdmin.auth.admin.createUser`, with the
 * same address. Returns false when the pass could not be written; do not go on
 * to create the account then.
 */
export async function issueSignupPass(email: string, purpose: SignupPassPurpose): Promise<boolean> {
  const address = email.trim().toLowerCase()
  const { error } = await supabaseAdmin.from('signup_passes').upsert(
    {
      email: address,
      purpose,
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 2 * 60_000).toISOString(),
    },
    { onConflict: 'email' }
  )
  if (error) {
    console.error('Sign-up pass could not be written:', error.message)
    return false
  }
  return true
}

/** Take back a pass that was not used (the account could not be created). Unused passes also run out by themselves. */
export async function withdrawSignupPass(email: string): Promise<void> {
  await supabaseAdmin.from('signup_passes').delete().eq('email', email.trim().toLowerCase())
}
