import { supabase } from '@/lib/supabase'

/**
 * Asking our server for a page's data, with three possible outcomes:
 *
 *   ok         here it is
 *   not-found  our server looked, and says there is no such thing
 *   failed     no usable answer: the connection dropped or stalled, the server
 *              stumbled, or something in between (a school's web filter, a
 *              sign-in page of the WiFi) answered instead
 *
 * Only "not-found" may be told to somebody as "not found", "no courses" or "not
 * in a school". For "failed" a page shows components/ui/ConnectionProblem.
 */
export type Answer<T> = { kind: 'ok'; data: T } | { kind: 'not-found' } | { kind: 'failed'; status: number | null }

/** The parts of a fetch Response this needs. */
type Reply = Pick<Response, 'ok' | 'status' | 'json'>

/** A request that has stalled is a lost one. Nobody waits longer than this without a word. */
export const GIVE_UP_AFTER = 30_000

/** The same limit for anything else a page waits for: a session, a read by the browser. Throws when it runs out. */
export async function inTime<T>(work: PromiseLike<T>): Promise<T> {
  let wait: ReturnType<typeof setTimeout> | undefined
  const tooLong = new Promise<never>((_, reject) => {
    wait = setTimeout(() => reject(new Error('No answer in time')), GIVE_UP_AFTER)
  })
  try {
    return await Promise.race([work, tooLong])
  } finally {
    clearTimeout(wait)
  }
}

export async function answerOf<T>(send: (signal: AbortSignal) => Promise<Reply | null>): Promise<Answer<T>> {
  const limit = new AbortController()
  let wait: ReturnType<typeof setTimeout> | undefined
  const tooLong = new Promise<Answer<T>>((resolve) => {
    wait = setTimeout(() => {
      limit.abort()
      resolve({ kind: 'failed', status: null })
    }, GIVE_UP_AFTER)
  })
  const read = async (): Promise<Answer<T>> => {
    let status: number | null = null
    try {
      const res = await send(limit.signal)
      if (!res) return { kind: 'failed', status }
      status = res.status
      const body = await res.json()
      if (res.ok && body) return { kind: 'ok', data: body.data ?? body }
      // Our own "no" says so in words. Anybody else's 404 is not an answer.
      if (status === 404 && typeof body?.error === 'string') return { kind: 'not-found' }
    } catch {
      // No connection, or an answer that is not ours.
    }
    return { kind: 'failed', status }
  }
  const answer = await Promise.race([read(), tooLong])
  clearTimeout(wait)
  return answer
}

/**
 * GET one of our API routes as the person who is signed in. `signIn`:
 *
 *   needed  without a session nothing is sent. Somebody whose session could not
 *           be renewed on a bad connection must not be answered as a stranger.
 *   if-any  strangers may ask as well
 *   no      the same answer for everybody
 *
 * `as`: the person the page is about. When somebody else has signed in since, in
 * another tab, nothing is sent: their answer does not belong on this page.
 */
export function askServer<T>(path: string, signIn: 'needed' | 'if-any' | 'no' = 'needed', as?: string): Promise<Answer<T>> {
  return answerOf<T>(async (signal) => {
    const headers: Record<string, string> = {}
    if (signIn !== 'no') {
      const { data, error } = await supabase.auth.getSession()
      if (error || (!data.session && signIn === 'needed')) return null
      if (as && data.session && data.session.user.id !== as) return null
      if (data.session) headers.Authorization = `Bearer ${data.session.access_token}`
    }
    return fetch(path, { headers, signal })
  })
}
