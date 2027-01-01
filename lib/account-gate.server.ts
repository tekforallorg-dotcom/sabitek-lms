import { supabaseAdmin } from '@/lib/supabase-admin'
import { createAccountGate } from '@/lib/account-gate'

/** One per server instance. */
export const isAccountClosed = createAccountGate(async (userId) => {
  const { data, error } = await supabaseAdmin
    .from('users')
    .select('status')
    .eq('id', userId)
    .abortSignal(AbortSignal.timeout(3000))
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data?.status ?? null
})
