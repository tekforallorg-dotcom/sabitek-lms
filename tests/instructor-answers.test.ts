import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_CLOSED, ALREADY_ANSWERED } from '@/lib/api-refusals'
import { homeStore, sendAnswer, SETTLED_AFTER } from '@/lib/instructor-home/client'

const browser = vi.hoisted(() => ({ signedIn: 'mariam' }))
vi.mock('@/lib/supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: browser.signedIn }, access_token: 'made-up' } } }) } },
}))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: null }), watchPerson: vi.fn() }))

/** The dashboard's figures after an answer, whatever word of it comes back. */
describe('what the dashboard says after an answer', () => {
  const course = { id: 'c1', title: 'Basic science', slug: 'basic-science', status: 'published', createdAt: null, school: false, cover: null, lessons: 1, learners: 1 }
  let waiting = 3
  let word: () => Promise<Response>
  /** Whether the figures can be read, and how often they were asked for. */
  let online = true
  let reads = 0
  const settle = (ms = 5) => vi.advanceTimersByTimeAsync(ms)
  const become = (person: string) => {
    browser.signedIn = person
    homeStore.start(person)
  }
  /** The page is loaded again: what was in memory is gone, and the browser's storage is not. */
  const loadAgain = async () => {
    homeStore.start(null)
    become('mariam')
    homeStore.reload('register')
    await settle()
  }
  const lost = async () => Promise.reject(new TypeError('no connection'))
  const unsure = () => homeStore.getSnapshot().unsure
  const says = () => [homeStore.getSnapshot().questions, homeStore.getSnapshot().selected?.questions]

  beforeEach(async () => {
    vi.useFakeTimers()
    const stored = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
        removeItem: (key: string) => stored.delete(key),
      },
    })
    waiting = 3
    online = true
    vi.stubGlobal('fetch', async (path: string) => {
      if (path.includes('answer-question')) return word()
      reads++
      if (!online) return lost()
      const selected = { course, words: { one: 'learner', many: 'learners' }, lessons: [], learners: [], questions: waiting }
      return Response.json({ courses: [course], questions: waiting, setup: [], ...(path.includes('/home') && { selected }) })
    })
    become('mariam')
    homeStore.reload('register')
    await settle()
    expect(says()).toEqual([3, 3])
    reads = 0
  })
  afterEach(() => {
    homeStore.start(null)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each([
    ['is saved', async () => Response.json({ answeredAt: null }), 'sent'],
    // As reproduced in review: saved, and the connection drops before the browser hears.
    ['is saved and word of it is lost', lost, 'failed'],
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
    expect(unsure()).toBe(kind === 'failed')
    await settle(SETTLED_AFTER)
    expect([says(), unsure()]).toEqual([[2, 2], false])
  })

  // As reproduced in review: the connection drops, the figures are read, and only then is the answer saved.
  it('is not called certain while the answer can still be saved', async () => {
    word = lost
    await sendAnswer('q1', 'c1', 'Yes')
    await settle()
    expect([says(), unsure()]).toEqual([[3, 3], true])
    waiting = 2
    // "Try again" gives the latest there is, and still no promise.
    homeStore.reload('register')
    await settle()
    expect([says(), unsure()]).toEqual([[2, 2], true])
    waiting = 1
    await settle(SETTLED_AFTER)
    expect([says(), unsure()]).toEqual([[1, 1], false])
  })

  // As reproduced in review: the page is loaded again before the answer is saved.
  it.each([
    ['after the connection dropped', lost],
    ['while the answer is on its way', () => new Promise<Response>(() => {})],
  ])('is not called certain when the page is loaded again %s', async (_, reply) => {
    word = reply
    void sendAnswer('q1', 'c1', 'Yes')
    await settle()
    await loadAgain()
    expect([says(), unsure()]).toEqual([[3, 3], true])
    waiting = 2
    await settle(SETTLED_AFTER)
    expect([says(), unsure()]).toEqual([[2, 2], false])
    await loadAgain()
    expect([says(), unsure()]).toEqual([[2, 2], false])
  })

  it('is nobody else’s doubt on a shared computer', async () => {
    word = lost
    await sendAnswer('q1', 'c1', 'Yes')
    become('bola')
    expect(unsure()).toBe(false)
  })

  it('stays uncertain until the figures have been read again', async () => {
    word = lost
    await sendAnswer('q1', 'c1', 'Yes')
    online = false
    await settle(SETTLED_AFTER * 2)
    expect(homeStore.getSnapshot()).toMatchObject({ unsure: true, status: 'failed', questions: 3 })
    online = true
    waiting = 2
    homeStore.reload('register')
    await settle()
    expect(homeStore.getSnapshot()).toMatchObject({ unsure: false, status: 'ready', questions: 2 })
  })

  it('is certain at once when the same answer gets through, unless another is in doubt', async () => {
    word = lost
    await sendAnswer('q1', 'c1', 'Yes')
    await sendAnswer('q2', 'c1', 'No')
    word = async () => {
      waiting--
      return Response.json({ answeredAt: null })
    }
    await sendAnswer('q1', 'c1', 'Yes')
    await settle()
    expect([says(), unsure()]).toEqual([[2, 2], true])
    await sendAnswer('q2', 'c1', 'No')
    await settle()
    expect([says(), unsure()]).toEqual([[1, 1], false])
    reads = 0
    await settle(SETTLED_AFTER * 2)
    expect(reads).toBe(0)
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

  it('is left alone for the next person', async () => {
    word = lost
    await sendAnswer('q2', 'c1', 'No')
    await settle()
    reads = 0
    word = async () => {
      become('bola')
      return Response.json({ answeredAt: null })
    }
    await sendAnswer('q1', 'c1', 'Yes')
    await settle(SETTLED_AFTER * 2)
    expect(homeStore.getSnapshot()).toMatchObject({ person: 'bola', selected: null, courses: null, status: 'loading', unsure: false })
    expect(reads).toBe(0)
  })

  it('is gone after a refusal, and not asked for', async () => {
    word = async () => Response.json({ code: ACCOUNT_CLOSED }, { status: 403 })
    expect((await sendAnswer('q1', 'c1', 'Yes')).kind).toBe('refused')
    await settle(SETTLED_AFTER * 2)
    expect(homeStore.getSnapshot()).toMatchObject({ selected: null, courses: null, questions: null, status: 'denied' })
    expect(reads).toBe(0)
  })
})
