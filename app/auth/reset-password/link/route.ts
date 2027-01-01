import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createServerClient } from '@supabase/ssr'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { fromPasswordEmail } from '@/lib/recovery-session'
import { browserMark, dropReset, keepReset, linkMark, openReset, sealedReset } from '@/lib/recovery-cookie'

/**
 * Choosing a new password after opening the email. Whose account it is comes
 * from the link, never from who is signed in on this computer, and the proof is
 * always something this server got from the sign-in service itself. A session
 * handed in by a browser proves nothing.
 *
 * Not under /api: those are limited by internet address, which a whole school
 * shares, and nothing here can be guessed.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

type Why = 'expired' | 'other_browser' | 'busy'

const refuse = (why: Why) => NextResponse.json({ error: why }, { status: why === 'busy' ? 503 : 400 })
/** Nothing here any more: the cookies go as well. */
const over = () => {
  const response = refuse('expired')
  dropReset(response)
  return response
}

/** No answer, or too many at once: nothing is known about the link. */
const passing = (error: { status?: number } | null) => !!error && (!error.status || error.status >= 500 || error.status === 429)

/** Who a session belongs to. Asked every time: one that was used has ended. */
async function ownerOf(token: string): Promise<{ id: string; email: string } | 'expired' | 'busy'> {
  const { data, error } = await supabaseAdmin.auth.getUser(token)
  if (passing(error)) return 'busy'
  if (error || !data.user?.email) return 'expired'
  return { id: data.user.id, email: data.user.email }
}

async function tokenFor(request: NextRequest, link: { code: string } | { tokenHash: string }): Promise<{ token: string } | Why> {
  if ('tokenHash' in link) {
    // Refused by the sign-in service unless it is a password link. verifyOtp()
    // signs in the client it is called on, so that client is thrown away.
    const client = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
    const { data, error } = await client.auth.verifyOtp({ token_hash: link.tokenHash, type: 'recovery' })
    if (passing(error)) return 'busy'
    return data.session ? { token: data.session.access_token } : 'expired'
  }
  // The other half of the code was left in this browser's cookies when the
  // email was asked for. Only that is handed over, not whoever is signed in
  // here, and nothing is written back: the session stays on the server.
  const halves = request.cookies.getAll().filter(({ name }) => name.includes('-code-verifier'))
  const client = createServerClient(url, anonKey, { cookies: { getAll: () => halves, setAll: () => {} } })
  const { data, error } = await client.auth.exchangeCodeForSession(link.code)
  if (error?.name === 'AuthPKCECodeVerifierMissingError') return 'other_browser'
  if (passing(error)) return 'busy'
  return data.session && fromPasswordEmail(data.session.access_token) ? { token: data.session.access_token } : 'expired'
}

/** The page is loaded again half-way. */
export async function GET(request: NextRequest) {
  const reset = openReset(request)
  if (!reset) return over()
  const owner = await ownerOf(reset.token)
  if (owner === 'expired') return over()
  return owner === 'busy' ? refuse(owner) : NextResponse.json({ email: owner.email, id: reset.id })
}

/**
 * The link was opened. It works once, so the same link sent again (the page was
 * loaded again before it heard back) is answered from what it gave the first
 * time. A link that fails leaves a reset in another tab as it was.
 */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { code?: unknown; tokenHash?: unknown } | null
  const link =
    typeof body?.tokenHash === 'string' && body.tokenHash
      ? { tokenHash: body.tokenHash }
      : typeof body?.code === 'string' && body.code
        ? { code: body.code }
        : null
  if (!link) return refuse('expired')

  // Without it the reset could not be ended by signing out. The link is not spent.
  const mark = browserMark(request)
  if (!mark) return refuse('busy')

  const which = linkMark(Object.values(link)[0])
  const before = openReset(request)
  const got = before?.link === which ? before : await tokenFor(request, link)
  if (typeof got === 'string') return refuse(got)
  const owner = await ownerOf(got.token)
  if (typeof owner === 'string') {
    if (owner === 'expired' || got === before) return refuse(owner)
    // The link is spent and only its owner's name is missing: keep what it gave.
    const response = refuse('busy')
    keepReset(response, { id: crypto.randomUUID(), token: got.token, mark, link: which })
    return response
  }
  if (got === before) return NextResponse.json({ email: owner.email, id: before.id })

  const id = crypto.randomUUID()
  const response = NextResponse.json({ email: owner.email, id })
  keepReset(response, { id, token: got.token, mark, link: which })
  return response
}

/** The new password. It ends every session the account has, this link included. */
export async function PUT(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { password?: unknown; id?: unknown } | null
  const reset = openReset(request)
  if (!reset) return over()
  // Another link was opened since. That reset is not this form's to use, or to end.
  if (body?.id !== reset.id) return NextResponse.json({ error: 'other_link' }, { status: 409 })
  const owner = await ownerOf(reset.token)
  if (owner === 'expired') return over()
  if (owner === 'busy') return refuse(owner)

  const password = body.password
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
  dropReset(response)
  return response
}

/** Not their account, they changed their mind, or they signed out. */
export async function DELETE(request: NextRequest) {
  const reset = sealedReset(request)
  if (reset) await supabaseAdmin.auth.admin.signOut(reset.token, 'local').catch(() => undefined)
  const response = new NextResponse(null, { status: 204 })
  dropReset(response)
  return response
}
