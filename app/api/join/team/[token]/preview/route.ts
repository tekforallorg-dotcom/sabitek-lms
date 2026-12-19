import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { recordWrongGuess, tooManyWrongGuesses } from '@/lib/request-identity'


const ROLE_LABELS: Record<string, string> = {
  institution_admin: 'Institution Admin',
  program_manager: 'Program Manager',
  facilitator: 'Facilitator',
  instructor: 'Instructor',
  viewer: 'Viewer',
}

/** Public preview of a team invite: who is inviting, for what role. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params
  if (!token || token.length > 100) {
    return NextResponse.json({ error: 'invalid' }, { status: 400 })
  }

  // Looking up invites that do not exist is counted per address. A real invite
  // can be opened as often as needed.
  if (tooManyWrongGuesses('invite', request.headers)) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  const { data: invite, error } = await supabaseAdmin
    .from('institution_invites')
    .select('id, email, role, status, expires_at, max_uses, use_count, institution:institutions(name, slug, status)')
    .eq('token', token)
    .maybeSingle()

  if (!invite) {
    if (!error) recordWrongGuess('invite', request.headers)
    return NextResponse.json({ error: 'invalid' }, { status: 404 })
  }

  if (invite.status !== 'ACTIVE') {
    return NextResponse.json({ error: invite.status.toLowerCase() }, { status: 410 })
  }
  if (invite.expires_at && new Date(invite.expires_at) < new Date()) {
    return NextResponse.json({ error: 'expired' }, { status: 410 })
  }
  if (invite.max_uses !== null && invite.use_count >= invite.max_uses) {
    return NextResponse.json({ error: 'exhausted' }, { status: 410 })
  }

  const institution = Array.isArray(invite.institution) ? invite.institution[0] : invite.institution
  // Same rule as accepting: invites of an institution that is not approved are closed.
  if (institution?.status !== 'approved') {
    return NextResponse.json({ error: 'invalid' }, { status: 404 })
  }

  return NextResponse.json({
    data: {
      institution_name: institution?.name || 'Institution',
      role: invite.role,
      role_label: ROLE_LABELS[invite.role] || invite.role,
      email: invite.email || null,
    },
  })
}
