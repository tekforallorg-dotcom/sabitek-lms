import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ answer: {} as { data: { session: unknown }; error?: unknown } }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => session.answer } } }))
import { answerOf, askServer, GIVE_UP_AFTER } from '@/lib/ask-server'
import { lessonToContinue } from '@/lib/lesson-gating'
import { checkPublish, mayPublish, publishRefusal } from '@/lib/lessons/publish-check'

describe('asking the server', () => {
  let sent: RequestInit[]
  let reply: () => Promise<Response>
  beforeEach(() => {
    sent = []
    session.answer = { data: { session: { access_token: 'mine' } } }
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      sent.push(init)
      return reply()
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each([
    ['what it was asked for', () => Response.json({ name: 'JSS 1' }), { kind: 'ok', data: { name: 'JSS 1' } }],
    ['the same in an envelope', () => Response.json({ data: { name: 'JSS 1' } }), { kind: 'ok', data: { name: 'JSS 1' } }],
    ['our own "no"', () => Response.json({ error: 'Course not found' }, { status: 404 }), { kind: 'not-found' }],
    ["somebody else's 404", () => new Response('<html>', { status: 404 }), { kind: 'failed', status: 404 }],
    ['a page of the WiFi', () => new Response('<html>'), { kind: 'failed', status: 200 }],
    ['a refusal', () => Response.json({ error: 'No' }, { status: 403 }), { kind: 'failed', status: 403 }],
  ])('%s', async (_, answer, expected) => {
    reply = async () => answer()
    expect(await askServer('/api/x')).toEqual(expected)
    expect(sent[0].headers).toEqual({ Authorization: 'Bearer mine' })
  })

  it('sends nothing for somebody whose session is not there, unless strangers may ask', async () => {
    reply = async () => Response.json({ ok: 1 })
    session.answer = { data: { session: null } }
    expect((await askServer('/api/x')).kind).toBe('failed')
    expect(sent).toEqual([])
    expect((await askServer('/api/x', 'if-any')).kind).toBe('ok')
    session.answer = { data: { session: null }, error: new Error('offline') }
    expect((await askServer('/api/x', 'if-any')).kind).toBe('failed')
    expect((await askServer('/api/x', 'no')).kind).toBe('ok')
  })

  it('gives up a request that stalls, at the start or in the middle', async () => {
    vi.useFakeTimers()
    const never = new Promise<never>(() => {})
    for (const send of [() => never, async () => ({ ok: true, status: 200, json: () => never })]) {
      const answer = answerOf(send)
      await vi.advanceTimersByTimeAsync(GIVE_UP_AFTER)
      expect(await answer).toEqual({ kind: 'failed', status: null })
    }
    expect(vi.getTimerCount()).toBe(0)
  })
})

it('goes on at the first lesson not finished, its quiz included', () => {
  const sequence = ['a', 'b', 'c'].map((id, i) => ({ id, lesson_order: i }))
  const next = (done: string[], quizzes: string[] = [], passed: string[] = []) =>
    lessonToContinue(sequence, new Set(done), new Set(quizzes), new Set(passed))?.id ?? null
  expect(next([])).toBe('a')
  expect(next(['a'])).toBe('b')
  expect(next(['a', 'b'], ['a'], [])).toBe('a')
  expect(next(['a', 'b'], ['a'], ['a'])).toBe('c')
  // Done out of order: the one that was skipped.
  expect(next(['a', 'c'])).toBe('b')
  expect(next(['a', 'b', 'c'], ['c'], ['c'])).toBeNull()
})

it('a course can be published with a lesson, and with questions in every quiz it has', () => {
  const text = { id: 'l1', title: 'Cells', content_type: 'text' }
  const quiz = { id: 'l2', title: 'Week 1: quiz', content_type: 'quiz' }
  expect(mayPublish(checkPublish([], []))).toBe(false)
  expect(mayPublish(checkPublish([text], []))).toBe(true)
  expect(checkPublish([text, quiz], []).emptyQuizzes).toEqual([{ id: 'l2', title: 'Week 1: quiz' }])
  expect(checkPublish([text], [{ lesson_id: 'l1', questions: [] }]).emptyQuizzes).toHaveLength(1)
  expect(checkPublish([quiz], [{ lesson_id: 'l2', questions: '[{"id":"q"}]' }]).emptyQuizzes).toEqual([])
  expect(publishRefusal('course_has_no_lessons')).toBe('Add a lesson before publishing.')
  expect(publishRefusal('permission denied')).toBeNull()
})
