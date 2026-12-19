import { supabaseAdmin } from '@/lib/supabase-admin'
import { createCallerResolver, userIdFromAuthResult } from '@/lib/request-identity'

/**
 * One resolver per server instance. It asks the sign-in service about a session
 * token the first time it sees it and remembers the answer until the token
 * expires, so the limiter costs one extra call per person per hour, not one per
 * request.
 */
export const callers = createCallerResolver({
  async verifyToken(token) {
    const { data, error } = await supabaseAdmin.auth.getUser(token)
    return userIdFromAuthResult(data?.user, error)
  },
})
