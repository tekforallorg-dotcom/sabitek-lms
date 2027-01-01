'use client'
import type { Change, Preference } from '@/adaptive/contract/types'
import { slowLine } from '@/adaptive/slow-line'
import { answerOf, askServer, type Answer } from '@/lib/ask-server'
import { supabase } from '@/lib/supabase'

export type Ask = { changes: Change[] } | { wish: string } | { undo: Preference | null }

/** The home page as it is asked for from here: what it is put together for, besides who is asking. */
export const here = (): string => `/api/home?device=${window.innerWidth < 768 ? 'phone' : 'computer'}${slowLine() ? '&slow=1' : ''}`

/** Both as this person, or not at all: somebody else may have signed in since, in another tab. */
export const getAs = <T>(userId: string, path: string) => askServer<T>(path, 'needed', userId)

export async function postAs<T>(userId: string, path: string, body: object): Promise<Answer<T> & { refusal: string | null }> {
  let refusal: string | null = null
  const answer = await answerOf<T>(async (signal) => {
    const { data, error } = await supabase.auth.getSession()
    if (error || !data.session || data.session.user.id !== userId) return null
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
      body: JSON.stringify(body),
      signal,
    })
    if (res.status === 409) refusal = (await res.clone().json().catch(() => null))?.error ?? null
    return res
  })
  return { ...answer, refusal }
}
