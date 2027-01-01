/**
 * The browser's request helper. What it does when the session cannot be read
 * decides whether a page takes a signed-in person for signed out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({
  answer: { data: { session: null as { access_token: string } | null }, error: null as Error | null },
}))

vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => auth.answer } } }))

import { authFetch } from '@/lib/auth-fetch'

const sent: Array<{ url: string; authorization: string | null }> = []

beforeEach(() => {
  sent.length = 0
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    sent.push({ url, authorization: new Headers(init.headers).get('Authorization') })
    return new Response('{}', { status: 200 })
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('authFetch', () => {
  it('sends the signed-in person\'s token', async () => {
    auth.answer = { data: { session: { access_token: 'the-token' } }, error: null }
    await authFetch('/api/thing')
    expect(sent).toEqual([{ url: '/api/thing', authorization: 'Bearer the-token' }])
  })

  it('sends the request without a token when nobody is signed in (the route then answers 401)', async () => {
    auth.answer = { data: { session: null }, error: null }
    await authFetch('/api/thing')
    expect(sent).toEqual([{ url: '/api/thing', authorization: null }])
  })

  it('sends nothing when the session could not be read: a failed token renewal is not "signed out"', async () => {
    // What the sign-in library answers when renewing the token failed for a moment.
    auth.answer = { data: { session: null }, error: new Error('AuthRetryableFetchError: 503') }
    await expect(authFetch('/api/cohorts/c/class-list')).rejects.toThrow('503')
    // No request went out, so no 401 came back, so the page does not drop the person's unsaved slips.
    expect(sent).toEqual([])
  })
})
