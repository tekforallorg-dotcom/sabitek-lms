// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The lesson page in a browser stand-in, with the server's answers made up here. */

const { router, auth, params, progress, writes, session, notes, toasts, saveNote } = vi.hoisted(() => ({
  saveNote: vi.fn(),
  router: { push: vi.fn() },
  auth: { user: { id: 'ada' } as { id: string } | null, loading: false },
  params: { slug: 'maths', lessonSlug: 'one' },
  progress: { error: null as null | { code: string; message: string }, hangs: false, waits: null as null | Promise<void> },
  /** What was written down as finished, and for whom. */
  writes: [] as unknown[],
  session: { get: async () => ({ data: { session: null as { access_token: string; user: { id: string } } | null }, error: null as null | { name: string } }) },
  notes: { saved: [] as string[], error: null as null | { code: string; message: string } },
  toasts: [] as string[],
}))
vi.mock('next/navigation', () => ({ useRouter: () => router, useParams: () => params }))
vi.mock('@/components/providers/auth-provider', () => ({ useAuthContext: () => auth }))
vi.mock('@/components/ai/lesson-summary', () => ({ default: () => null }))
vi.mock('@/components/ai/lesson-qa', () => ({ default: () => null }))
vi.mock('@/components/lessons/LessonQuestions', () => ({ default: () => null }))
vi.mock('@/components/ui/toast', () => ({ toast: { warning: (text: string) => toasts.push(text) } }))
// How a note is saved is tested in grades-and-certificates.test.ts. Unless a test says otherwise it just is.
vi.mock('@/lib/lessons/notes', async (original) => ({
  ...(await original<object>()),
  saveNote: async (_: unknown, { signal: __, ...note }: { signal: unknown; text: string }) => {
    const answer = saveNote(note)
    if (answer) return answer
    if (progress.hangs) return new Promise(() => {})
    if (notes.error) return { error: notes.error }
    notes.saved.push(note.text.trim())
    return { note: { id: 1, content: note.text.trim(), updated_at: 'now' }, merged: false }
  },
}))
vi.mock('@/lib/auth-fetch', () => ({ authFetch: async () => Response.json({}) }))
vi.mock('@/lib/supabase', () => {
  const table = (name: string) => {
    const chain: Record<string, unknown> = {}
    const write = (row: { notes?: string } | { content?: string }[]) => {
      const words = Array.isArray(row) ? row[0].content : row.notes
      if (name === 'lesson_notes' && !notes.error) notes.saved.push(words!)
      return chain
    }
    for (const step of ['eq', 'not', 'select', 'abortSignal', 'single', 'maybeSingle']) chain[step] = () => chain
    chain.update = write
    chain.upsert = (row: unknown) => {
      if (name === 'user_progress') writes.push(row)
      return chain
    }
    chain.insert = write
    chain.then = (done: (answer: unknown) => void) => {
      if (progress.hangs) return
      if (name === 'lesson_notes') return done({ data: notes.saved.length ? { id: 1 } : null, error: notes.error })
      const answer = () => done({ data: [], error: progress.error })
      if (progress.waits) void progress.waits.then(answer)
      else answer()
    }
    return chain
  }
  return { supabase: { auth: { getSession: () => session.get() }, from: table } }
})

import LessonPage from '@/app/courses/[slug]/lessons/[lessonSlug]/page'

const quiz = {
  id: 'quiz', lesson_id: 'l1', title: 'Check', pass_percentage: 50, version: 'v1',
  questions: [1, 2].map((n) => ({ id: `q${n}`, question: `What is ${n}?`, options: ['a', 'b'] })),
}
const payload = (change: Record<string, unknown> = {}, lesson: Record<string, unknown> = {}) => ({
  course: { id: 'c', title: 'Maths', instructor_id: 'cole', instructor: { full_name: 'Mr Cole' } },
  isInstructor: false, enrollment: true, modules: [], completedLessonIds: [], notes: null, quiz, quizLessonIds: ['l1'], attempts: [], programLock: null,
  lessons: [{ id: 'l1', title: 'One', slug: 'one', lesson_order: 1, content_type: 'text', content: '<p>Hello</p>', course_id: 'c', ...lesson }],
  ...change,
})

let lessonAnswer: () => Promise<Response>
let gradeAnswer: () => Promise<Response>
let sent: { url: string; body: Record<string, unknown> }[]
let root: Root
let box: HTMLElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  sent = []
  router.push.mockClear()
  auth.user = { id: 'ada' }
  Object.assign(progress, { error: null, hangs: false, waits: null })
  writes.length = 0
  Object.assign(notes, { saved: [], error: null })
  session.get = async () => ({ data: { session: auth.user && { access_token: `${auth.user.id}-token`, user: auth.user } }, error: null })
  toasts.length = 0
  localStorage.clear()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://ours.supabase.co')
  lessonAnswer = async () => Response.json(payload())
  gradeAnswer = async () => Response.json({ score: 50, passed: true, correctAnswers: 1, totalQuestions: 2, results: [] })
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} })
    return url.startsWith('/api/quizzes/grade') ? gradeAnswer() : lessonAnswer()
  })
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const draw = () => act(async () => root.render(createElement(LessonPage)))
/** The sign-in announces itself again: the same person, in a new object. */
const announce = (id = 'ada') => {
  auth.user = { id }
  return draw()
}
/** The lesson and its quiz, without the message box and the outline. */
const main = () => box.querySelector('article')!
const button = (name: string, within: ParentNode = box) => {
  const found = Array.from(within.querySelectorAll('button')).find((b) => (b.getAttribute('aria-label') ?? b.textContent)!.trim().startsWith(name))
  if (!found) throw new Error(`No button "${name}" in: ${box.textContent}`)
  return found
}
const press = (name: string, within?: ParentNode) => act(async () => button(name, within).click())
const choose = (question: number, option: number) =>
  act(async () => main().querySelectorAll<HTMLInputElement>(`[data-question="${question}"] input`)[option].click())
const write = (words: string) =>
  act(async () => {
    const field = box.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
/** Gone to another page, or reloaded, and back. */
const reopen = async (as = 'ada') => {
  await act(async () => root.unmount())
  root = createRoot(box)
  auth.user = { id: as }
  await draw()
}
const kept = () => Object.keys(localStorage).filter((key) => /^sabitek:(quiz|notes):/.test(key))
const chosen = () => Array.from(main().querySelectorAll('fieldset'), (group) => Array.from(group.querySelectorAll('input')).findIndex((one) => one.checked))
const loads = () => sent.filter((call) => call.url.includes('lesson-data')).length
const grades = () => sent.filter((call) => call.url.includes('grade'))
const offline = async () => {
  throw new TypeError('Failed to fetch')
}

describe('a lesson that does not load', () => {
  it('says so with Try again, stays where it is, and opens on the next try', async () => {
    for (const failure of [
      offline,
      async () => Response.json({ error: 'Too many requests', retryAfter: 12 }, { status: 429 }),
      async () => Response.json({ error: 'Failed to load lesson' }, { status: 500 }),
      // A school's own Wi-Fi sign-in page.
      async () => new Response('<html>Sign in to the network</html>'),
    ]) {
      lessonAnswer = failure
      await draw()
      expect(box.textContent).toContain('This lesson did not open')
      await press('Try again')
      expect(router.push).not.toHaveBeenCalled()
    }
    lessonAnswer = async () => Response.json({ retryAfter: 12 }, { status: 429 })
    await press('Try again')
    expect(box.textContent).toContain('Wait 12 seconds, then press Try again.')
    lessonAnswer = async () => Response.json(payload())
    await press('Try again')
    expect(box.textContent).toContain('Hello')
  })

  it('a lesson that is not there, and one that is not theirs, still go where they went', async () => {
    lessonAnswer = async () => Response.json({ code: 'lesson_not_found' }, { status: 404 })
    await draw()
    expect(router.push).toHaveBeenLastCalledWith('/courses/maths')
    lessonAnswer = async () => Response.json({ code: 'course_not_found' }, { status: 404 })
    await announce()
    expect(router.push).toHaveBeenLastCalledWith('/courses')
  })
})

describe('while a lesson is open', () => {
  it('a refresh that fails takes nothing away, and one that works keeps what was typed', async () => {
    await draw()
    await press('Take the quiz', main())
    await choose(0, 1)
    await write('my note')
    for (const next of [offline, async () => Response.json({}, { status: 429 }), async () => Response.json({}, { status: 401 }), async () => Response.json(payload({ notes: { id: 1, content: 'older' } }))]) {
      lessonAnswer = next
      await announce()
      expect(box.querySelector('textarea')!.value).toBe('my note')
      expect(main().querySelectorAll<HTMLInputElement>('[data-question="0"] input')[1].checked).toBe(true)
    }
    expect(router.push).not.toHaveBeenCalled()
  })

  it('asks once while an answer is on its way, however often the sign-in announces itself', async () => {
    await draw()
    await announce()
    expect(loads()).toBe(2)
    let arrive!: () => void
    lessonAnswer = () => new Promise((done) => (arrive = () => done(Response.json(payload()))))
    await announce()
    await announce()
    await announce()
    expect(loads()).toBe(3)
    await act(async () => arrive())
  })

  it('another pupil on the same computer starts clean', async () => {
    await draw()
    await press('Take the quiz', main())
    await choose(0, 1)
    await announce('bola')
    expect(main().querySelector('[data-question]')).toBeNull()
    await press('Take the quiz', main())
    expect(main().querySelector('input:checked')).toBeNull()
  })
})

describe('notes', () => {
  const write = (text: string) =>
    act(async () => {
      const notes = box.querySelector('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(notes, text)
      notes.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const inTheBox = () => box.querySelector('textarea')!.value
  const loaded = { id: 1, content: 'old', updated_at: 'v1' }

  it('sends the version it was written from, and shows both texts when another window saved first', async () => {
    lessonAnswer = async () => Response.json(payload({ notes: loaded }))
    await draw()
    await write('mine')
    // A refresh brings a newer note; what is being written still started from the old one.
    lessonAnswer = async () => Response.json(payload({ notes: { id: 1, content: 'theirs', updated_at: 'v2' } }))
    await announce()
    const both = { id: 1, content: 'theirs\n\nmine', updated_at: 'v3' }
    saveNote.mockResolvedValueOnce({ note: both, merged: true })
    await press('Save notes')
    expect(saveNote).toHaveBeenLastCalledWith({ userId: 'ada', lessonId: 'l1', text: 'mine', seen: loaded })
    expect(inTheBox()).toBe('theirs\n\nmine')
    expect(box.textContent).toContain('You also changed these notes in another window. We kept both.')

    await write('tidied')
    saveNote.mockResolvedValueOnce({ note: { ...both, content: 'tidied', updated_at: 'v4' }, merged: false })
    await press('Save notes')
    expect(saveNote).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'tidied', seen: both }))
    expect(box.textContent).not.toContain('We kept both')
  })

  it('what is typed while a save is on its way is not lost, and a save that fails keeps the text', async () => {
    lessonAnswer = async () => Response.json(payload({ notes: loaded }))
    await draw()
    await write('mine')
    let arrive!: (answer: unknown) => void
    saveNote.mockReturnValueOnce(new Promise((done) => (arrive = done)))
    await press('Save notes')
    await write('mine and more')
    await act(async () => arrive({ note: { id: 1, content: 'theirs\n\nmine', updated_at: 'v3' }, merged: true }))
    expect(inTheBox()).toBe('theirs\n\nmine and more')
    saveNote.mockResolvedValueOnce({ error: 'down' })
    await press('Save notes')
    expect(box.textContent).toContain('Your notes are kept on this computer for now')
    expect(inTheBox()).toContain('and more')
  })
})

describe('handing in the quiz', () => {
  const start = async () => {
    await draw()
    await press('Take the quiz', main())
  }

  it('each question and its choices are one group, named by the question', async () => {
    await start()
    const groups = Array.from(main().querySelectorAll('fieldset'))
    expect(groups.map((group) => group.querySelector(':scope > legend')!.textContent)).toEqual(['1. What is 1?', '2. What is 2?'])
    // The quiz is on the page once, and what was picked is picked once.
    await choose(0, 1)
    expect(Array.from(box.querySelectorAll<HTMLInputElement>('input:checked'))).toHaveLength(1)
    expect(main().textContent).toContain('1 of 2 answered')
  })

  it('too early: names the first question left out and goes to it', async () => {
    await start()
    await choose(0, 1)
    await press('Submit answers', main())
    expect(main().querySelector('[role=alert]')!.textContent).toBe('Question 2 still needs an answer.')
    expect(document.activeElement).toBe(main().querySelector('[data-question="1"] input'))
    // The line at the end is out of sight from there, so the question says it too.
    expect(main().querySelector('[data-question="1"]')!.textContent).toContain('This question still needs an answer.')
    expect(main().querySelector('[data-question="0"]')!.textContent).not.toContain('needs an answer')
    expect(grades()).toHaveLength(0)
  })

  it('two quick taps send once, and the button says it is saving', async () => {
    let arrive!: () => void
    gradeAnswer = () => new Promise((done) => (arrive = () => done(Response.json({ score: 0, passed: false, correctAnswers: 0, totalQuestions: 2, results: [] }))))
    await start()
    await choose(0, 1)
    await choose(1, 0)
    await act(async () => {
      const submit = button('Submit answers', main())
      submit.click()
      submit.click()
    })
    expect(grades()).toHaveLength(1)
    expect(button('Saving your answers…', main()).disabled).toBe(true)
    await act(async () => arrive())
    expect(main().textContent).toContain('You got 0 of 2 right. You need 1 to pass.')
  })

  it('failed: says which to study, and that the right answers come with a pass', async () => {
    const results = [{ question_id: 'q1', selected_answer: 1, is_correct: true }, { question_id: 'q2', selected_answer: 0, is_correct: false }]
    gradeAnswer = async () => Response.json({ score: 50, passed: false, correctAnswers: 1, totalQuestions: 2, results })
    await start()
    await choose(0, 1)
    await choose(1, 0)
    await press('Submit answers', main())
    expect(main().textContent).toContain('Your answer: aNot right')
    expect(main().textContent).toContain('You will see the right answers once you pass.')
    expect(main().textContent).not.toContain('Right answer:')
  })

  it('a lost connection keeps the answers, and Try again sends the same id', async () => {
    gradeAnswer = offline
    await start()
    await choose(0, 1)
    await choose(1, 0)
    await press('Submit answers', main())
    expect(main().querySelector('[role=alert]')!.textContent).toContain('Your answers are still here')
    expect(main().querySelectorAll('input:checked')).toHaveLength(2)
    gradeAnswer = async () => Response.json({ retryAfter: 5 }, { status: 429 })
    await press('Try again', main())
    expect(main().querySelector('[role=alert]')!.textContent).toContain('Wait 5 seconds')
    // Answers changed before the next try are different answers.
    await choose(1, 1)
    gradeAnswer = async () => Response.json({ score: 0, passed: false, correctAnswers: 0, totalQuestions: 2, results: [] })
    await press('Submit answers', main())
    const ids = grades().map((call) => call.body.submissionId)
    expect(ids[0]).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).not.toBe(ids[0])
    // A new go at the quiz is a new attempt, even with the same answers.
    await press('Try again', main())
    await choose(0, 1)
    await choose(1, 1)
    await press('Submit answers', main())
    expect(grades()[3].body.submissionId).not.toBe(ids[2])
    expect(router.push).not.toHaveBeenCalled()
  })

  it('passed, but the line dropped before the lesson was marked complete: offers to try again', async () => {
    progress.error = { code: '', message: 'TypeError: Failed to fetch' }
    await start()
    await choose(0, 1)
    await choose(1, 0)
    await press('Submit answers', main())
    expect(box.textContent).toContain('Not saved yet')
    progress.error = null
    await press('Try again')
    expect(box.textContent).toContain('Get certificate')
  })
})

describe('work that is not saved yet', () => {
  const start = async () => {
    await draw()
    await press('Take the quiz', main())
  }

  it('answers chosen so far are there again, until Cancel', async () => {
    await start()
    await choose(1, 0)
    await reopen()
    expect(chosen()).toEqual([-1, 0])
    expect(main().textContent).toContain('1 of 2 answered')
    await press('Clear answers and close', main())
    expect(kept()).toEqual([])
    await reopen()
    expect(main().querySelector('fieldset')).toBeNull()
  })

  it('a hand-in whose result was lost is offered again under the same id, and then forgotten', async () => {
    gradeAnswer = offline
    await start()
    await choose(0, 1)
    await choose(1, 0)
    await press('Submit answers', main())
    await reopen()
    expect(chosen()).toEqual([1, 0])
    expect(main().querySelector('[role=alert]')!.textContent).toContain('we did not get your result')
    gradeAnswer = async () => Response.json({ score: 50, passed: true, correctAnswers: 1, totalQuestions: 2, results: [] })
    await press('Try again', main())
    expect(grades()[1].body).toEqual(grades()[0].body)
    expect(grades()[0].body.version).toBe('v1')
    expect(kept()).toEqual([])
  })

  it('left before the reply came: the same', async () => {
    gradeAnswer = () => new Promise(() => {})
    await start()
    await choose(0, 1)
    await choose(1, 0)
    await press('Submit answers', main())
    await reopen()
    expect(button('Try again', main()).disabled).toBe(false)
  })

  it('notes are there again and say so, until they are saved', async () => {
    await draw()
    await write('my note')
    await reopen()
    expect(box.querySelector('textarea')!.value).toBe('my note')
    expect(box.textContent).toContain('They are not saved yet')
    notes.error = { code: '', message: 'TypeError: Failed to fetch' }
    await press('Save notes')
    expect(box.textContent).toContain('Your notes are kept on this computer for now')
    expect(kept()).toHaveLength(1)
    notes.error = null
    await press('OK')
    await press('Save notes')
    expect(notes.saved).toEqual(['my note'])
    expect(kept()).toEqual([])
    expect(box.textContent).not.toContain('They are not saved yet')
  })

  it('notes that were saved after all are not called unsaved, and an emptied box does not hide them', async () => {
    await draw()
    await write('my note')
    lessonAnswer = async () => Response.json(payload({ notes: { id: 1, content: 'my note' } }))
    await reopen()
    expect(box.textContent).not.toContain('They are not saved yet')
    expect(kept()).toEqual([])
    await write(' ')
    await reopen()
    expect(box.querySelector('textarea')!.value).toBe('my note')
  })

  it('a line taken out of the notes stays out after a reload, and a change made elsewhere is kept with theirs', async () => {
    const was = { id: 1, content: 'one\ntwo', updated_at: 'v1' }
    lessonAnswer = async () => Response.json(payload({ notes: was }))
    await draw()
    await write('one')
    await reopen()
    expect(box.querySelector('textarea')!.value).toBe('one')
    expect(box.textContent).not.toContain('We kept both')

    lessonAnswer = async () => Response.json(payload({ notes: { ...was, content: 'three', updated_at: 'v2' } }))
    await reopen()
    expect(box.querySelector('textarea')!.value).toBe('three\n\none')
    expect(box.textContent).toContain('We kept both')
    // Tidied from there: reloading again changes nothing.
    await write('three')
    await write('three and one')
    await reopen()
    expect(box.querySelector('textarea')!.value).toBe('three and one')
  })

  it('another pupil sees none of it', async () => {
    await start()
    await choose(0, 1)
    await write('my note')
    await reopen('bola')
    expect(box.querySelector('textarea')!.value).toBe('')
    expect(main().querySelector('fieldset')).toBeNull()
    await reopen('ada')
    expect(chosen()).toEqual([1, -1])
  })
})

describe('the teacher changes the quiz meanwhile', () => {
  const changed = { ...quiz, version: 'v2', questions: [quiz.questions[1], quiz.questions[0]] }
  const showing = (now: unknown) => async () => Response.json(payload({ quiz: now, quizLessonIds: now ? ['l1'] : [] }))
  const start = async () => {
    await draw()
    await press('Take the quiz', main())
    await choose(0, 1)
    await choose(1, 0)
  }
  const told = () => main().querySelector('[role=alert]')?.textContent

  it('seen on a refresh, or on coming back: told, and the choices are cleared', async () => {
    for (const again of [announce, reopen]) {
      lessonAnswer = showing(quiz)
      await reopen()
      await start()
      lessonAnswer = showing(changed)
      await again()
      expect(told()).toBe('Your instructor has changed this quiz. Please choose your answers again.')
      expect(chosen()).toEqual([-1, -1])
      expect(main().querySelector('legend')!.textContent).toBe('1. What is 2?')
      expect(kept()).toEqual([])
      await press('Clear answers and close', main())
    }
  })

  it('found by the server on hand-in: told, and the new quiz is fetched', async () => {
    await start()
    lessonAnswer = showing(changed)
    gradeAnswer = async () => Response.json({ error: 'changed', code: 'quiz_changed' }, { status: 409 })
    await press('Submit answers', main())
    expect(told()).toBe('Your instructor has changed this quiz. Please choose your answers again.')
    expect(chosen()).toEqual([-1, -1])
    expect(main().querySelector('legend')!.textContent).toBe('1. What is 2?')
  })

  it('a refresh without a change keeps every choice, and a result stays on screen', async () => {
    await start()
    await announce()
    expect(chosen()).toEqual([1, 0])
    await press('Submit answers', main())
    lessonAnswer = showing(changed)
    await announce()
    expect(main().textContent).toContain('You passed with 1 of 2 right.')
  })

  it('a quiz that was taken away is gone on the next refresh, and after a hand-in', async () => {
    await start()
    lessonAnswer = showing(null)
    await announce()
    expect(main().querySelector('fieldset')).toBeNull()
    expect(box.textContent).not.toContain('Take the quiz')
    expect(toasts).toEqual(['Your instructor has taken this quiz away.'])
    expect(kept()).toEqual([])
    lessonAnswer = showing(quiz)
    await reopen()
    await start()
    lessonAnswer = showing(null)
    gradeAnswer = async () => Response.json({ error: 'No quiz for this lesson' }, { status: 404 })
    await press('Submit answers', main())
    expect(box.textContent).not.toContain('Submit answers')
  })
})

describe('thirty seconds, the sign-in included', () => {
  const never = () => new Promise<never>(() => {})
  const wait = () => act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))

  it('a session that cannot be renewed does not hold up a lesson, a hand-in, notes or "Complete"', async () => {
    vi.useFakeTimers()
    const real = session.get
    session.get = never
    await draw()
    await wait()
    expect(box.textContent).toContain('This lesson did not open')
    session.get = real
    await press('Try again')
    await press('Take the quiz', main())
    await choose(0, 1)
    await choose(1, 0)
    session.get = never
    await press('Submit answers', main())
    expect(button('Saving your answers…', main()).disabled).toBe(true)
    await wait()
    expect(button('Try again', main()).disabled).toBe(false)
    expect(grades()).toHaveLength(0)
    // The database client renews the session for itself, and hangs the same way.
    progress.hangs = true
    await write('my note')
    await press('Save notes')
    await wait()
    expect(box.textContent).toContain('Your notes are kept on this computer for now')
    await press('OK')
    session.get = real
    lessonAnswer = async () => Response.json(payload({ quiz: null, quizLessonIds: [] }))
    await reopen()
    await press('Mark as finished')
    await wait()
    expect(box.textContent).toContain('We could not mark this lesson complete')
  })

  it('a renewal the line refused is a lost connection, not "signed out"', async () => {
    session.get = async () => ({ data: { session: null }, error: { name: 'AuthRetryableFetchError' } })
    await draw()
    expect(box.textContent).toContain('This lesson did not open')
    expect(router.push).not.toHaveBeenCalled()
    session.get = async () => ({ data: { session: null }, error: null })
    await press('Try again')
    expect(router.push).toHaveBeenCalledWith('/auth/login?redirect=%2Fcourses%2Fmaths%2Flessons%2Fone')
  })
})

describe('the end of the course', () => {
  const certificate = () => Array.from(box.querySelectorAll('a')).find((link) => link.textContent!.includes('Get certificate'))

  it('the finished last lesson leads to the certificate', async () => {
    lessonAnswer = async () => Response.json(payload({ quiz: null, quizLessonIds: [] }))
    await draw()
    expect(certificate()).toBeUndefined()
    await press('Mark as finished')
    expect(certificate()!.getAttribute('href')).toBe('/courses/maths')
  })

  it('not with lessons left, and not for the instructor', async () => {
    const two = [{ id: 'l0', title: 'Zero', slug: 'zero', lesson_order: 0 }, payload().lessons[0]]
    for (const change of [{ completedLessonIds: ['l1'], lessons: two }, { completedLessonIds: ['l1'], isInstructor: true }]) {
      lessonAnswer = async () => Response.json(payload({ quiz: null, quizLessonIds: [], ...change }))
      await announce()
      expect(box.textContent).toContain('Lesson')
      expect(certificate()).toBeUndefined()
    }
  })
})

describe('two people, one after the other, on one computer', () => {
  const passed = () => Response.json({ score: 100, passed: true, correctAnswers: 2, totalQuestions: 2, results: [] })
  const completions = () => sent.filter((call) => call.url.includes('memory'))
  const handIn = async () => {
    await draw()
    await press('Take the quiz')
    await choose(0, 1)
    await choose(1, 0)
    await press('Submit answers')
  }

  it('a result that comes back after the switch is not shown to the next person, and nothing is done in their name', async () => {
    let arrive!: () => void
    gradeAnswer = () => new Promise((done) => (arrive = () => done(passed())))
    await handIn()
    await announce('bola')
    const before = box.innerHTML
    await act(async () => arrive())
    expect(box.innerHTML).toBe(before)
    expect(box.textContent).toContain('Pass this quiz to finish the lesson.')
    expect(box.textContent).not.toMatch(/You passed|Next lesson|Saving/)
    expect(writes).toEqual([])
    expect(completions()).toEqual([])
    expect(kept()).toEqual([])
  })

  it('answers without a result stay with the one who gave them', async () => {
    let fail!: (why: Error) => void
    gradeAnswer = () => new Promise((_, no) => (fail = no))
    await handIn()
    await announce('bola')
    await act(async () => fail(new TypeError('Failed to fetch')))
    expect(box.textContent).not.toContain('Your answers are still here')
    await press('Take the quiz')
    expect(chosen()).toEqual([-1, -1])
    await announce('ada')
    expect(chosen()).toEqual([1, 0])
    expect(button('Try again')).toBeTruthy()
  })

  it('a lesson marked as finished after the switch is not finished for the next person', async () => {
    lessonAnswer = async () => Response.json(payload({ quiz: null, quizLessonIds: [] }))
    await draw()
    let arrive!: () => void
    progress.waits = new Promise((done) => (arrive = done))
    await press('Mark as finished')
    await announce('bola')
    await act(async () => arrive())
    expect(box.textContent).toContain('Finished reading this lesson?')
    expect(button('Mark as finished').disabled).toBe(false)
    expect(box.textContent).not.toContain('Get certificate')
    expect(completions()).toEqual([])
  })

  it('a completion that fails after the switch says nothing to the next person', async () => {
    lessonAnswer = async () => Response.json(payload({ quiz: null, quizLessonIds: [] }))
    await draw()
    let arrive!: () => void
    progress.waits = new Promise((done) => (arrive = done))
    progress.error = { code: '', message: 'TypeError: Failed to fetch' }
    await press('Mark as finished')
    await announce('bola')
    await act(async () => arrive())
    expect(box.querySelector('dialog')).toBeNull()
  })

  it('a lesson asked for by the one before sends nobody anywhere', async () => {
    let arrive!: () => void
    lessonAnswer = () => new Promise((done) => (arrive = () => done(Response.json({ code: 'lesson_not_found' }, { status: 404 }))))
    await draw()
    lessonAnswer = async () => Response.json(payload())
    await announce('bola')
    await act(async () => arrive())
    expect(router.push).not.toHaveBeenCalled()
    expect(box.textContent).toContain('Hello')
  })

  it('somebody else signed in, in another tab: the answers are not sent as theirs', async () => {
    await draw()
    await press('Take the quiz')
    await choose(0, 1)
    await choose(1, 0)
    session.get = async () => ({ data: { session: { access_token: 'bola-token', user: { id: 'bola' } } }, error: null })
    await press('Submit answers')
    expect(grades()).toHaveLength(0)
    expect(main().querySelector('[role=alert]')!.textContent).toContain('You are signed out.')
  })

  it('a late result takes away the answers that were sent, and never newer ones', async () => {
    for (const reopened of [false, true]) {
      let arrive!: () => void
      gradeAnswer = () => new Promise((done) => (arrive = () => done(passed())))
      await reopen()
      await handIn()
      const key = kept()[0]
      expect(JSON.parse(localStorage.getItem(key)!).sent).toBeTruthy()
      if (reopened) {
        await reopen()
        await choose(1, 1)
      } else {
        // The same lesson in another tab, which shares this storage.
        localStorage.setItem(key, JSON.stringify({ answers: { q1: 1, q2: 1 }, version: 'v1' }))
      }
      await act(async () => arrive())
      expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ answers: { q1: 1, q2: 1 }, version: 'v1' })
      if (reopened) expect(chosen()).toEqual([1, 1])
      localStorage.clear()
    }
  })

  it('the same person in another lesson: the result is saved for the lesson it is of, and not shown on this one', async () => {
    let arrive!: () => void
    gradeAnswer = () => new Promise((done) => (arrive = () => done(passed())))
    await handIn()
    const other = { ...payload().lessons[0], id: 'l2', title: 'Two', slug: 'two', lesson_order: 2, content: '<p>Second</p>' }
    lessonAnswer = async () => Response.json(payload({ quiz: null, lessons: [payload().lessons[0], other], completedLessonIds: [] }))
    params.lessonSlug = 'two'
    await announce()
    params.lessonSlug = 'one'
    await act(async () => arrive())
    expect(writes).toEqual([expect.objectContaining({ user_id: 'ada', lesson_id: 'l1' })])
    expect(main().textContent).not.toContain('You passed')
    expect(main().textContent).toContain('Finished reading this lesson?')
  })
})

describe('what the server does not hand out', () => {
  it('a place that has ended: says so, and offers no lesson', async () => {
    const [{ content: _, ...without }] = payload().lessons
    lessonAnswer = async () => Response.json(payload({ lessons: [without], quiz: null }))
    await draw()
    expect(box.textContent).toContain('This course is not open to you at the moment.')
    expect(box.textContent).not.toContain('Mark as finished')
    await press('See your courses')
    expect(router.push).toHaveBeenLastCalledWith('/dashboard')
  })

  it('a lesson nobody has written yet says that, and can be passed over', async () => {
    for (const content of ['', null, '<p></p>', '<p>&nbsp;</p>']) {
      lessonAnswer = async () => Response.json(payload({ quiz: null, quizLessonIds: [] }, { content }))
      await reopen()
      expect(box.textContent).toContain('This lesson has no text yet.')
      expect(box.textContent).not.toContain('min read')
      expect(button('Mark as finished')).toBeTruthy()
    }
  })
})

describe('the one thing to do next', () => {
  const [one] = payload().lessons
  const two = { ...one, id: 'l2', title: 'Two', slug: 'two', lesson_order: 2, content: '' }
  const three = { ...two, id: 'l3', title: 'Three', slug: 'three', lesson_order: 3 }
  const show = async (change: Record<string, unknown>) => {
    lessonAnswer = async () => Response.json(payload({ lessons: [one, two, three], ...change }))
    await reopen()
  }
  /** What is said right after the lesson, and the red button under it. */
  const now = () => {
    const panel = box.querySelector('[aria-label="What to do next"]')!
    return [panel.querySelector('h2')!.textContent, panel.querySelector('.bg-red-600')!.textContent]
  }

  it('the line drops as a passing quiz is sent: sent again it counts once, finishes the lesson and opens the next', async () => {
    gradeAnswer = offline
    await show({})
    expect(now()).toEqual(['Pass this quiz to finish the lesson.', 'Take the quiz'])
    await press('Take the quiz')
    await choose(0, 1)
    await choose(1, 0)
    await press('Submit answers')
    expect(chosen()).toEqual([1, 0])
    await reopen()
    expect(chosen()).toEqual([1, 0])
    gradeAnswer = async () => Response.json({ score: 100, passed: true, correctAnswers: 2, totalQuestions: 2, results: [] })
    await press('Try again')
    expect(new Set(grades().map((call) => call.body.submissionId)).size).toBe(1)
    expect(now()).toEqual(['You passed with 2 of 2 right.', 'Next lesson'])
    expect(kept()).toEqual([])
    await press('Next lesson')
    expect(router.push).toHaveBeenLastCalledWith('/courses/maths/lessons/two')
  })

  it('reading, then finished, with one red button at a time', async () => {
    await show({ quiz: null, quizLessonIds: [] })
    expect(now()).toEqual(['Finished reading this lesson?', 'Mark as finished'])
    expect(main().querySelectorAll('.bg-red-600')).toHaveLength(1)
    await press('Mark as finished')
    expect(now()).toEqual(['You’ve finished this lesson.', 'Next lesson'])
    expect(main().querySelectorAll('.bg-red-600')).toHaveLength(1)
  })

  it('a video is played first, by either button, and can still be finished without playing it', async () => {
    const video = { ...one, content_type: 'youtube', youtube_url: 'https://youtu.be/dQw4w9WgXcQ' }
    await show({ quiz: null, quizLessonIds: [], lessons: [video, two] })
    expect(now()).toEqual(['Watch the video to begin this lesson.', 'Play video'])
    expect(button('I have already watched it')).toBeTruthy()
    await act(async () => box.querySelector<HTMLButtonElement>('[aria-label="What to do next"] .bg-red-600')!.click())
    expect(box.querySelector('iframe')).not.toBeNull()
    expect(now()).toEqual(['Finished watching this lesson?', 'Mark as finished'])
    // Nothing that works in the page: it is not asked for.
    await show({ quiz: null, quizLessonIds: [], lessons: [{ ...video, youtube_url: null }, two] })
    expect(now()).toEqual(['Finished watching this lesson?', 'Mark as finished'])
  })

  it('a passed result can be closed, and the quiz taken again', async () => {
    await show({})
    await press('Take the quiz')
    await choose(0, 1)
    await choose(1, 0)
    await press('Submit answers')
    await press('Close')
    expect(now()).toEqual(['You’ve finished this lesson.', 'Next lesson'])
    expect(button('Take the quiz again')).toBeTruthy()
  })

  it('no certificate while a quiz that was added since is not passed', async () => {
    params.lessonSlug = 'three'
    await show({ quiz: null, quizLessonIds: ['l1'], completedLessonIds: ['l1', 'l2', 'l3'] })
    params.lessonSlug = 'one'
    expect(now()).toEqual(['All lessons completed. One quiz remains.', 'Continue learning'])
    expect(box.querySelector('nav')!.textContent).toContain('3 of 3 finished, one quiz remains')
    expect(box.textContent).not.toContain('Get certificate')
    await press('Continue learning')
    expect(router.push).toHaveBeenLastCalledWith('/courses/maths/lessons/one')
  })

  it('failed: how many, and how many it takes; a pass from before still counts', async () => {
    gradeAnswer = async () => Response.json({ score: 0, passed: false, correctAnswers: 0, totalQuestions: 2, results: [] })
    await show({ completedLessonIds: ['l1'], attempts: [{ lesson_id: 'l1', passed: true }] })
    await press('Take the quiz again')
    await choose(0, 1)
    await choose(1, 1)
    await press('Submit answers')
    expect(now()).toEqual(['You got 0 of 2 right. You need 1 to pass.', 'Try again'])
    expect(box.textContent).toContain('You passed this quiz before, and that still counts.')
  })

  it('a locked lesson says which one opens it, and goes nowhere', async () => {
    await show({ quiz: null, quizLessonIds: [] })
    router.push.mockClear()
    await act(async () => Array.from(box.querySelectorAll('nav button')).find((row) => row.textContent!.includes('Three'))!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(box.querySelector('dialog')!.textContent).toContain('Finish “One” to open this lesson.')
    expect(router.push).not.toHaveBeenCalled()
  })

  it('what keeps the next lesson closed is named, and gone to', async () => {
    params.lessonSlug = 'two'
    await show({ quiz: null, quizLessonIds: ['l1'], completedLessonIds: ['l1', 'l2'] })
    params.lessonSlug = 'one'
    expect(now()).toEqual(['Pass the quiz in “One” to open the next lesson.', 'Go to that lesson'])
    await press('Go to that lesson')
    expect(router.push).toHaveBeenLastCalledWith('/courses/maths/lessons/one')
  })

  it('"Mark as finished" pressed twice on a slow line is one press', async () => {
    await show({ quiz: null, quizLessonIds: [] })
    progress.hangs = true
    await press('Mark as finished')
    expect(button('Saving...').disabled).toBe(true)
  })
})

describe('videos and files wait to be asked for', () => {
  const openWith = async (lesson: Record<string, unknown>) => {
    lessonAnswer = async () => Response.json(payload({ quiz: null, quizLessonIds: [] }, lesson))
    await draw()
  }

  it('YouTube: nothing is loaded before Play, then a frame with a name, and a link below', async () => {
    await openWith({ content_type: 'youtube', youtube_url: '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" onload="alert(1)"></iframe>' })
    expect(box.querySelector('iframe')).toBeNull()
    expect(box.innerHTML).not.toContain('alert')
    await press('Play video: One')
    const frame = box.querySelector('iframe')!
    expect([frame.title, frame.src]).toEqual(['Video: One', 'https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1'])
    expect(Array.from(box.querySelectorAll('a')).find((a) => a.textContent === 'Open on YouTube')!.href).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    // Looking away and back does not stop the video.
    await announce()
    expect(box.querySelector('iframe')).toBe(frame)
  })

  it('an uploaded video is not fetched ahead, and one that fails can be tried again', async () => {
    await openWith({ content_type: 'video', video_url: 'https://files.example/a.mp4' })
    const video = box.querySelector('video')!
    expect(video.getAttribute('preload')).toBe('none')
    await act(async () => video.dispatchEvent(new Event('error')))
    expect(box.textContent).toContain('The video did not load')
    await press('Try again')
    expect(box.querySelector('video')).not.toBe(video)
    expect(box.querySelector('video')).not.toBeNull()
  })

  it('a PDF and slides open on a tap', async () => {
    const file = 'https://ours.supabase.co/storage/v1/object/public/course-materials/a.pdf'
    await openWith({ content_type: 'pdf', pdf_url: file })
    expect(box.querySelector('iframe')).toBeNull()
    await press('Open the PDF')
    expect(box.querySelector('iframe')!.src).toContain(file)
  })

  it("somebody else's page is never put in our frame: a link says where it goes", async () => {
    await openWith({ content_type: 'pdf', pdf_url: 'https://files.example/sign-in' })
    expect(box.textContent).toContain('This lesson is a PDF on another website: files.example')
    expect(box.textContent).not.toContain('Open the PDF')
    const link = Array.from(box.querySelectorAll('a')).find((a) => a.textContent === 'Open the file in a new tab')!
    expect([link.href, link.target, link.rel]).toEqual(['https://files.example/sign-in', '_blank', 'noopener noreferrer'])
  })

  it('an address that is not one is never used', async () => {
    for (const lesson of [
      { content_type: 'pdf', pdf_url: 'javascript:alert(1)' }, { content_type: 'video', video_url: 'javascript:alert(1)' },
      { content_type: 'powerpoint', powerpoint_url: 'javascript:alert(1)' }, { content_type: 'youtube', youtube_url: 'javascript:alert(1)' },
    ]) {
      await act(async () => root.unmount())
      root = createRoot(box)
      await openWith(lesson)
      expect(box.textContent).toContain('cannot be opened')
      expect(box.innerHTML).not.toContain('javascript:')
    }
  })
})
