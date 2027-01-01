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

export async function askServer(url: string, init: RequestInit = {}, giveUpAfterMs = 30_000): Promise<Reply> {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), giveUpAfterMs)
  try {
    const response = await fetch(url, { ...init, signal: stop.signal })
    const body = await response.json().catch(() => null)
    return body === null && response.ok ? { status: 0, body: null } : { status: response.status, body: body ?? {} }
  } catch {
    return { status: 0, body: null }
  } finally {
    clearTimeout(timer)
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
