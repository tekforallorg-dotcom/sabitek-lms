import { NextRequest, NextResponse } from 'next/server'
import { requireActiveUser } from '@/lib/api-auth'
import { LONGEST_MESSAGE } from '@/lib/instructor-home/announce'
import { announce, dayOfMessage, reachOf } from '@/lib/instructor-home/announce.server'
import { respond } from '@/lib/instructor-home/respond.server'

// Sending stops in good time before this, and says how many are left: see announce.server.ts.
export const maxDuration = 60

/**
 * An instructor's message to everybody on one of their own courses, by email
 * (reply-to the instructor) and as a notice in Sabitek. An active account only,
 * and the course's own instructor only.
 *
 * GET  ?courseId=                       how many it would reach
 * POST { courseId, message, day? }      sends it. The same message on the same
 *                                       day goes to nobody twice.
 */
export async function GET(request: NextRequest) {
  const auth = await requireActiveUser(request)
  if ('error' in auth) return auth.error
  return respond('the recipients', () => reachOf(auth, request.nextUrl.searchParams.get('courseId') ?? ''))
}

export async function POST(request: NextRequest) {
  const auth = await requireActiveUser(request)
  if ('error' in auth) return auth.error

  const body = (await request.json().catch(() => null)) as { courseId?: unknown; message?: unknown; day?: unknown } | null
  const message = typeof body?.message === 'string' ? body.message.trim() : ''
  if (typeof body?.courseId !== 'string' || !message) {
    return NextResponse.json({ error: 'courseId and message are required' }, { status: 400 })
  }
  if (message.length > LONGEST_MESSAGE) {
    return NextResponse.json({ error: `Keep messages under ${LONGEST_MESSAGE} characters` }, { status: 400 })
  }
  const courseId = body.courseId
  return respond('the message', async () => announce(auth, { courseId, message, day: dayOfMessage(body.day) }))
}
