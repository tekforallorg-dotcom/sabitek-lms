/**
 * A request from a page on a slow or broken line. It gives up after a while
 * instead of hanging, and "nothing came back" is an answer (status 0), not an
 * exception. So is a reply that is not ours: a school's own sign-in page for
 * its Wi-Fi answers every address with a page of HTML.
 */
export interface Reply {
  status: number
  body: any
}

/** How long a page waits before it says so. Everything counts, renewing the sign-in too. */
export const WAIT_MS = 30_000

/**
 * Work with an end to it. When the time is up this throws, and the signal stops
 * whatever part of the work listens to it.
 */
export async function inTime<T>(work: (signal: AbortSignal) => Promise<T>, ms = WAIT_MS): Promise<T> {
  const stop = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const tooLong = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('No answer in time'))
      stop.abort()
    }, ms)
  })
  try {
    return await Promise.race([work(stop.signal), tooLong])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `token` is asked for inside the time limit: a session that has run out is
 * renewed first, over the same line. Nobody signed in is a 401.
 */
export async function askServer(
  url: string,
  init: RequestInit = {},
  token?: () => Promise<string | null>
): Promise<Reply> {
  try {
    return await inTime(async (signal) => {
      const headers = new Headers(init.headers)
      if (token) {
        const mine = await token()
        if (!mine) return { status: 401, body: {} }
        headers.set('Authorization', `Bearer ${mine}`)
      }
      const response = await fetch(url, { ...init, headers, signal })
      const body = await response.json().catch(() => null)
      return body === null && response.ok ? { status: 0, body: null } : { status: response.status, body: body ?? {} }
    })
  } catch {
    return { status: 0, body: null }
  }
}

/** Nothing is wrong with what was asked for: the same request can work in a moment. */
export function worthTryingAgain({ status }: Reply): boolean {
  return status === 0 || status === 429 || status >= 500
}

/** What to do about it, in words for pupils. */
export function whatToDo({ status, body }: Reply): string {
  if (status !== 429) return 'Check your internet connection, then press Try again.'
  const seconds = Number(body?.retryAfter)
  return `Sabitek is busy right now. Wait ${seconds > 1 ? `${seconds} seconds` : 'a moment'}, then press Try again.`
}
