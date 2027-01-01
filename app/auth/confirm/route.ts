import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!

/** Opened from an email: a new account to confirm, or a password to choose. */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const token_hash = searchParams.get('token_hash')
  const type = searchParams.get('type')
  const to = (path: string) => NextResponse.redirect(new URL(path, request.url))

  // A password link is not used up here: the reset page sends it on, and can do
  // so again if it is loaded again before it has heard back. It also says what
  // to do about one that does not work. (And a mail program that opens every
  // link to check it uses nothing up.)
  if (type === 'recovery') {
    return to(`/auth/reset-password?${token_hash ? `token_hash=${encodeURIComponent(token_hash)}` : 'error=link'}`)
  }

  const failed = (message: string) => to(`/auth/login?message=${message}`)
  if (!token_hash || type !== 'signup') return failed('invalid-link')

  // verifyOtp() attaches the person's session to the client it is called on,
  // so it is never the shared one (see lib/supabase-admin.ts).
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  })

  try {
    const { data, error } = await supabaseAdmin.auth.verifyOtp({ token_hash, type })

    if (error) {
      console.error('[CONFIRM] Link refused:', error.code ?? error.status)
      return failed('invalid-or-expired-link')
    }
    if (!data.session || !data.user) return failed('verification-failed')

    // The browser's own Supabase client picks the session up from the fragment.
    const redirectUrl = new URL('/auth/confirmed', request.url)
    redirectUrl.hash = `access_token=${data.session.access_token}&refresh_token=${data.session.refresh_token}&expires_in=${data.session.expires_in}&token_type=bearer&type=${type}`
    return NextResponse.redirect(redirectUrl)
  } catch {
    console.error('[CONFIRM] Link could not be checked')
    return failed('verification-error')
  }
}
