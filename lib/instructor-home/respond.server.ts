import { NextResponse } from 'next/server'
import { HomeError } from './load.server'

/**
 * How every instructor route answers, once `requireActiveUser` has let the
 * caller in: kept out of every cache, and plain about which kind of "no" it was.
 */
export async function respond(what: string, answer: () => Promise<unknown>): Promise<Response> {
  try {
    return NextResponse.json(await answer(), { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    if (error instanceof HomeError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error(`${what} error:`, error)
    return NextResponse.json({ error: `Failed to load ${what}` }, { status: 500 })
  }
}
