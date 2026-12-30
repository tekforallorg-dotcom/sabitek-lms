import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_CLOSED, ALREADY_ANSWERED } from '@/lib/api-refusals'
import { homeStore, sendAnswer } from '@/lib/instructor-home/client'

vi.mock('@/lib/supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'mariam' }, access_token: 'made-up' } } }) } },
}))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: null }), watchPerson: vi.fn() }))

/** The dashboard's figures after an answer, whatever word of it comes back. */
describe('what the dashboard says after an answer', () => {
  const course = { id: 'c1', title: 'Basic science', slug: 'basic-science', status: 'published', createdAt: null, school: false, cover: null, lessons: 1, learners: 1 }
  let waiting = 3
  let word: () => Promise<Response>
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
  const says = () => [homeStore.getSnapshot().questions, homeStore.getSnapshot().selected?.questions]

  beforeEach(async () => {
    waiting = 3
    vi.stubGlobal('fetch', async (path: string) => {
      if (path.includes('answer-question')) return word()
      const selected = { course, words: { one: 'learner', many: 'learners' }, lessons: [], learners: [], questions: waiting }
      return Response.json({ courses: [course], questions: waiting, setup: [], ...(path.includes('/home') && { selected }) })
    })
    homeStore.start('mariam')
    homeStore.reload('register')
    await settle()
    expect(says()).toEqual([3, 3])
  })
  afterEach(() => {
    homeStore.start(null)
    vi.unstubAllGlobals()
  })

  it.each([
    ['is saved', async () => Response.json({ answeredAt: null }), 'sent'],
    // As reproduced in review: saved, and the connection drops before the browser hears.
    ['is saved and word of it is lost', async () => Promise.reject(new TypeError('no connection')), 'failed'],
    ['is saved and the server stumbles after it', async () => Response.json({}, { status: 500 }), 'failed'],
    ['comes second', async () => Response.json({ code: ALREADY_ANSWERED, answer: 'Theirs' }, { status: 409 }), 'too-late'],
  ] as const)('is right when it %s', async (_, reply, kind) => {
    word = async () => {
      waiting = 2
      return reply()
    }
    expect((await sendAnswer('q1', 'c1', 'Yes')).kind).toBe(kind)
    await settle()
    expect(says()).toEqual([2, 2])
  })

  it('is asked for once, not lowered by guess, when it had the answer already', async () => {
    word = async () => {
      waiting = 2
      homeStore.reload('register')
      await settle()
      expect(says()).toEqual([2, 2])
      return Response.json({ answeredAt: null })
    }
    await sendAnswer('q1', 'c1', 'Yes')
    await settle()
    expect(says()).toEqual([2, 2])
  })

  it('is left alone for the next person, and gone after a refusal', async () => {
    word = async () => {
      homeStore.start('bola')
      return Response.json({ answeredAt: null })
    }
    await sendAnswer('q1', 'c1', 'Yes')
    await settle()
    expect(homeStore.getSnapshot()).toMatchObject({ person: 'bola', selected: null, courses: null })
    homeStore.start('mariam')
    word = async () => Response.json({ code: ACCOUNT_CLOSED }, { status: 403 })
    expect((await sendAnswer('q1', 'c1', 'Yes')).kind).toBe('refused')
    await settle()
    expect(homeStore.getSnapshot()).toMatchObject({ selected: null, status: 'denied' })
  })
})
