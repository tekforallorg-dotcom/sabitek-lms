import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { openedFromEmail } from '@/lib/recovery-session'
import { RECOVERY_COOKIE, dropRecovery, keepRecovery } from '@/lib/recovery-cookie'

/**
 * Choosing a new password after opening the email. Whose account it is comes
 * from the link, never from who is signed in on this computer.
 *
 * Not under /api: those are limited by internet address, which a whole school
 * shares, and nothing here can be guessed.
 */

type Why = 'expired' | 'other_browser' | 'busy'

const refuse = (why: Why) => {
  const response = NextResponse.json({ error: why }, { status: why === 'busy' ? 503 : 400 })
  // A passing fault leaves the link as good as it was.
  if (why !== 'busy') dropRecovery(response)
  return response
}

/** Who a link belongs to, or why it cannot be used. Asked every time: a used one has ended. */
async function ownerOf(token: string | undefined): Promise<{ id: string; email: string } | Why> {
  if (!token) return 'expired'
  const { data, error } = await supabaseAdmin.auth.getUser(token)
  if (error && (!error.status || error.status >= 500 || error.status === 429)) return 'busy'
  if (error || !data.user?.email || !openedFromEmail(token)) return 'expired'
  return { id: data.user.id, email: data.user.email }
}

/** The page is loaded again half-way. */
export async function GET(request: NextRequest) {
  const owner = await ownerOf(request.cookies.get(RECOVERY_COOKIE)?.value)
  return typeof owner === 'string' ? refuse(owner) : NextResponse.json({ email: owner.email })
}

/** The link was opened: with a code to exchange, or with the session itself. */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { code?: unknown; accessToken?: unknown } | null
  let token = typeof body?.accessToken === 'string' ? body.accessToken : undefined

  if (typeof body?.code === 'string') {
    // The other half of the code was left in this browser's cookies when the
    // email was asked for. Only that is handed over, not whoever is signed in
    // here, and nothing is written back: the session stays on the server.
    const halves = request.cookies.getAll().filter(({ name }) => name.includes('-code-verifier'))
    const client = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      cookies: { getAll: () => halves, setAll: () => {} },
    })
    const { data, error } = await client.auth.exchangeCodeForSession(body.code)
    if (error?.name === 'AuthPKCECodeVerifierMissingError') return refuse('other_browser')
    if (error && (!error.status || error.status >= 500 || error.status === 429)) return refuse('busy')
    token = data.session?.access_token
  }

  const owner = await ownerOf(token)
  if (typeof owner === 'string') return refuse(owner)
  const response = NextResponse.json({ email: owner.email })
  keepRecovery(response, token!)
  return response
}

/** The new password. It ends every session the account has, this link included. */
export async function PUT(request: NextRequest) {
  const owner = await ownerOf(request.cookies.get(RECOVERY_COOKIE)?.value)
  if (typeof owner === 'string') return refuse(owner)

  const body = (await request.json().catch(() => null)) as { password?: unknown } | null
  const password = body?.password
  if (typeof password !== 'string' || password.length < 6) {
    return NextResponse.json({ error: 'weak' }, { status: 422 })
  }

  const { error } = await supabaseAdmin.auth.admin.updateUserById(owner.id, { password })
  if (error) {
    if (error.code === 'weak_password') return NextResponse.json({ error: 'weak' }, { status: 422 })
    console.error('Password not changed:', error.code ?? error.status)
    return refuse('busy')
  }
  const response = NextResponse.json({ ok: true })
  dropRecovery(response)
  return response
}

/** Not their account, or they changed their mind. */
export async function DELETE() {
  const response = new NextResponse(null, { status: 204 })
  dropRecovery(response)
  return response
}
