import { createClient } from '@supabase/supabase-js'
import { VERIFY_GIVE_UP_MS, createCallerResolver, userIdFromAuthResult } from '@/lib/request-identity'

/**
 * The limiter's own client for asking the sign-in service about a session
 * token. Every request it makes is cancelled after VERIFY_GIVE_UP_MS, so a
 * sign-in service that has stopped answering cannot pile up open requests
 * behind the limiter. It is used for `auth.getUser(token)` and nothing else.
 */
const checker = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  global: {
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(VERIFY_GIVE_UP_MS) }),
  },
})

/**
 * One resolver per server instance. It asks the sign-in service about a session
 * token the first time it sees it and remembers the answer until the token
 * expires, so the limiter costs one extra call per person per hour, not one per
 * request.
 */
export const callers = createCallerResolver({
  async verifyToken(token) {
    const { data, error } = await checker.auth.getUser(token)
    return userIdFromAuthResult(data?.user, error)
  },
})
