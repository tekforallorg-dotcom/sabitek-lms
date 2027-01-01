import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_CLOSED, ALREADY_ANSWERED } from '@/lib/api-refusals'
import { FRESH_FOR, GIVE_UP_AFTER, homeStore, keepFresh, RECENT, sendAnswer, SETTLED_AFTER } from '@/lib/instructor-home/client'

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
  let stall: 'nothing' | 'start' | 'body' | 'answer' = 'nothing'
  let noCourse = false
  let reads = 0
  const settle = (ms = 5) => vi.advanceTimersByTimeAsync(ms)
  const become = (person: string) => {
    browser.signedIn = person
    homeStore.start(person)
  }
  const lost = async () => Promise.reject(new TypeError('no connection'))
  /** As the browser does it: nothing comes, until the request is given up. */
  const stalled = (signal: AbortSignal) =>
    new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  const unsure = () => homeStore.getSnapshot().unsure
  const says = () => [homeStore.getSnapshot().questions, homeStore.getSnapshot().selected?.questions]

  beforeEach(async () => {
    vi.useFakeTimers()
    waiting = 3
    online = true
    stall = 'nothing'
    noCourse = false
    vi.stubGlobal('fetch', async (path: string, { signal }: { signal: AbortSignal }) => {
      if (path.includes('answer-question')) return stall === 'answer' ? stalled(signal) : word()
      reads++
      if (!online) return lost()
      if (stall === 'start') return stalled(signal)
      if (stall === 'body') return { ok: true, json: () => stalled(signal) }
      if (noCourse) return Response.json({ courses: [], questions: 0, setup: [], ...(path.includes('/home') && { selected: null }) })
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

  /** A page with the figures on it. */
  const openPage = () => {
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    const close = keepFresh(homeStore.refresh, page as unknown as Document)
    const turn = (visibilityState: string) => {
      page.visibilityState = visibilityState
      page.dispatchEvent(new Event('visibilitychange'))
    }
    return { close, turn }
  }

  // As reproduced in review: the page is loaded again before the answer is
  // saved, or it was sent from another tab. Nothing here knows of it.
  it('asks for nothing when somebody comes back soon after the last answer', async () => {
    const { close, turn } = openPage()
    const leaveFor = async (ms: number) => {
      turn('hidden')
      await settle(ms)
      turn('visible')
      await settle()
    }
    await leaveFor(RECENT / 2)
    expect(reads).toBe(0)
    await leaveFor(RECENT)
    expect(reads).toBe(1)
    // That answer is the one to go by now; one that did not come is not.
    await leaveFor(RECENT / 2)
    expect(reads).toBe(1)
    online = false
    await leaveFor(RECENT)
    online = true
    await leaveFor(1)
    expect(reads).toBe(3)
    close()
  })

  it('puts itself right in five minutes, whatever changed the figures', async () => {
    const { close, turn } = openPage()
    waiting = 2
    await settle(FRESH_FOR)
    expect(homeStore.getSnapshot().questions).toBe(2)
    turn('hidden')
    reads = 0
    waiting = 1
    await settle(FRESH_FOR * 5)
    expect(reads).toBe(0)
    turn('visible')
    await settle()
    expect(homeStore.getSnapshot().questions).toBe(1)
    close()
    reads = 0
    turn('visible')
    await settle(FRESH_FOR * 5)
    expect(reads).toBe(0)
  })

  it('keeps what it has, and says nothing, when it cannot be read again', async () => {
    const { close } = openPage()
    online = false
    await settle(FRESH_FOR)
    expect(reads).toBe(1)
    expect(homeStore.getSnapshot()).toMatchObject({ status: 'ready', listStatus: 'ready', questions: 3 })
    online = true
    waiting = 2
    await settle(FRESH_FOR)
    expect(homeStore.getSnapshot().questions).toBe(2)
    // Also after a read somebody did ask for has failed.
    online = false
    homeStore.reload('list')
    await settle()
    expect(homeStore.getSnapshot().listStatus).toBe('failed')
    online = true
    waiting = 1
    await settle(FRESH_FOR)
    expect(homeStore.getSnapshot()).toMatchObject({ listStatus: 'ready', questions: 1 })
    close()
  })

  it.each(['start', 'body'] as const)('is read again after a read that stalled at the %s', async (where) => {
    const { close } = openPage()
    stall = where
    await settle(FRESH_FOR)
    stall = 'nothing'
    waiting = 2
    await settle(FRESH_FOR)
    expect(homeStore.getSnapshot().questions).toBe(2)
    close()
  })

  it('is in doubt after an answer that stalled', async () => {
    stall = 'answer'
    const sent = sendAnswer('q1', 'c1', 'Yes')
    await settle(GIVE_UP_AFTER)
    expect(await sent).toMatchObject({ kind: 'failed', unsure: true })
    expect(unsure()).toBe(true)
    waiting = 2
    await settle(SETTLED_AFTER)
    expect([says(), unsure()]).toEqual([[2, 2], false])
  })

  it('opens the first course when it was made in another tab', async () => {
    noCourse = true
    homeStore.reload('register')
    await settle()
    expect(homeStore.getSnapshot()).toMatchObject({ courses: [], selected: null, status: 'ready' })
    const { close } = openPage()
    noCourse = false
    await settle(FRESH_FOR)
    expect(homeStore.getSnapshot()).toMatchObject({ status: 'ready', selected: { course: { id: 'c1' } } })
    expect(says()).toEqual([3, 3])
    close()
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
