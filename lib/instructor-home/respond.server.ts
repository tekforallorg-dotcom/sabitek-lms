import { NextResponse } from 'next/server'
import { requireActiveUser } from '@/lib/api-auth'
import { HomeError, type Viewer } from './load.server'

/**
 * What every instructor route does around its one question: let in an active
 * account only, keep the answer out of every cache, and say plainly which kind
 * of "no" it was.
 */
export async function respond(
  request: Request,
  what: string,
  answer: (viewer: Viewer) => Promise<unknown>
): Promise<Response> {
  try {
    const auth = await requireActiveUser(request)
    if ('error' in auth) return auth.error
    return NextResponse.json(await answer(auth), { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    if (error instanceof HomeError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error(`${what} error:`, error)
    return NextResponse.json({ error: `Failed to load ${what}` }, { status: 500 })
  }
}
