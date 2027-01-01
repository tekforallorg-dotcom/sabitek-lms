// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The lesson page in a browser stand-in, with the server's answers made up here. */

const { router, auth, params, progress, saveNote } = vi.hoisted(() => ({
  saveNote: vi.fn(),
  router: { push: vi.fn() },
  auth: { user: { id: 'ada' } as { id: string } | null, loading: false },
  params: { slug: 'maths', lessonSlug: 'one' },
  progress: { error: null as null | { code: string; message: string } },
}))
vi.mock('next/navigation', () => ({ useRouter: () => router, useParams: () => params }))
vi.mock('@/components/providers/auth-provider', () => ({ useAuthContext: () => auth }))
vi.mock('@/components/ai/lesson-summary', () => ({ default: () => null }))
vi.mock('@/components/ai/lesson-qa', () => ({ default: () => null }))
vi.mock('@/components/lessons/LessonQuestions', () => ({ default: () => null }))
vi.mock('@/components/ui/toast', () => ({ toast: { warning: vi.fn() } }))
vi.mock('@/lib/lessons/notes', async (original) => ({ ...(await original<object>()), saveNote: (_: unknown, note: unknown) => saveNote(note) }))
vi.mock('@/lib/auth-fetch', () => ({ authFetch: async () => Response.json({}) }))
vi.mock('@/lib/supabase', () => {
  const chain: Record<string, unknown> = {}
  for (const step of ['upsert', 'update', 'eq', 'not', 'select']) chain[step] = () => chain
  chain.then = (done: (answer: unknown) => void) => done({ data: [], error: progress.error })
  return { supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) }, from: () => chain } }
})

import LessonPage from '@/app/courses/[slug]/lessons/[lessonSlug]/page'

const quiz = {
  id: 'quiz', lesson_id: 'l1', title: 'Check', pass_percentage: 50,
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
  progress.error = null
  lessonAnswer = async () => Response.json(payload())
  gradeAnswer = async () => Response.json({ score: 50, passed: true, correctAnswers: 1, totalQuestions: 2, results: [] })
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} })
    return url.startsWith('/api/quizzes/grade') ? gradeAnswer() : lessonAnswer()
  })
  // A phone: the copy of the quiz in the side column is not drawn.
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('.hidden') ? [] : [{}]) as unknown as DOMRectList
  })
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const draw = () => act(async () => root.render(createElement(LessonPage)))
/** The sign-in announces itself again: the same person, in a new object. */
const announce = (id = 'ada') => {
  auth.user = { id }
  return draw()
}
/** The copy a phone shows. */
const main = () => box.querySelector('.lg\\:col-span-2')!
const button = (name: string, within: ParentNode = box) => {
  const found = Array.from(within.querySelectorAll('button')).find((b) => (b.getAttribute('aria-label') ?? b.textContent)!.trim().startsWith(name))
  if (!found) throw new Error(`No button "${name}" in: ${box.textContent}`)
  return found
}
const press = (name: string, within?: ParentNode) => act(async () => button(name, within).click())
const choose = (question: number, option: number) =>
  act(async () => main().querySelectorAll<HTMLInputElement>(`[data-question="${question}"] input`)[option].click())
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
    await press('Start Quiz', main())
    await choose(0, 1)
    const notes = box.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(notes, 'my note')
      notes.dispatchEvent(new Event('input', { bubbles: true }))
    })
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
    await press('Start Quiz', main())
    await choose(0, 1)
    await announce('bola')
    expect(main().querySelector('[data-question]')).toBeNull()
    await press('Start Quiz', main())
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
    await press('Save Notes')
    expect(saveNote).toHaveBeenLastCalledWith({ userId: 'ada', lessonId: 'l1', text: 'mine', seen: loaded })
    expect(inTheBox()).toBe('theirs\n\nmine')
    expect(box.textContent).toContain('You also changed these notes in another window. We kept both.')

    await write('tidied')
    saveNote.mockResolvedValueOnce({ note: { ...both, content: 'tidied', updated_at: 'v4' }, merged: false })
    await press('Save Notes')
    expect(saveNote).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'tidied', seen: both }))
    expect(box.textContent).not.toContain('We kept both')
  })

  it('what is typed while a save is on its way is not lost, and a save that fails keeps the text', async () => {
    lessonAnswer = async () => Response.json(payload({ notes: loaded }))
    await draw()
    await write('mine')
    let arrive!: (answer: unknown) => void
    saveNote.mockReturnValueOnce(new Promise((done) => (arrive = done)))
    await press('Save Notes')
    await write('mine and more')
    await act(async () => arrive({ note: { id: 1, content: 'theirs\n\nmine', updated_at: 'v3' }, merged: true }))
    expect(inTheBox()).toBe('theirs\n\nmine and more')
    saveNote.mockResolvedValueOnce({ error: 'down' })
    await press('Save Notes')
    expect(box.textContent).toContain('We could not save your notes right now')
    expect(inTheBox()).toContain('and more')
  })
})

describe('handing in the quiz', () => {
  const start = async () => {
    await draw()
    await press('Start Quiz', main())
  }

  it('each question and its choices are one group, named by the question', async () => {
    await start()
    const groups = Array.from(main().querySelectorAll('fieldset'))
    expect(groups.map((group) => group.querySelector(':scope > legend')!.textContent)).toEqual(['1. What is 1?', '2. What is 2?'])
    // The two copies of the quiz do not fight over one choice.
    await choose(0, 1)
    expect(Array.from(box.querySelectorAll<HTMLInputElement>('input:checked'))).toHaveLength(2)
  })

  it('too early: names the first question left out and goes to it', async () => {
    await start()
    await choose(0, 1)
    await press('Submit Quiz', main())
    expect(main().querySelector('[role=alert]')!.textContent).toBe('Question 2 still needs an answer.')
    expect(document.activeElement).toBe(main().querySelector('[data-question="1"] input'))
    expect(grades()).toHaveLength(0)
  })

  it('two quick taps send once, and the button says it is saving', async () => {
    let arrive!: () => void
    gradeAnswer = () => new Promise((done) => (arrive = () => done(Response.json({ score: 0, passed: false, correctAnswers: 0, totalQuestions: 2, results: [] }))))
    await start()
    await choose(0, 1)
    await choose(1, 0)
    await act(async () => {
      const submit = button('Submit Quiz', main())
      submit.click()
      submit.click()
    })
    expect(grades()).toHaveLength(1)
    expect(button('Saving your answers…', main()).disabled).toBe(true)
    await act(async () => arrive())
    expect(main().textContent).toContain('Score: 0%')
  })

  it('failed: says which to study, and that the right answers come with a pass', async () => {
    const results = [{ question_id: 'q1', selected_answer: 1, is_correct: true }, { question_id: 'q2', selected_answer: 0, is_correct: false }]
    gradeAnswer = async () => Response.json({ score: 50, passed: false, correctAnswers: 1, totalQuestions: 2, results })
    await start()
    await choose(0, 1)
    await choose(1, 0)
    await press('Submit Quiz', main())
    expect(main().textContent).toContain('Your: a ✗')
    expect(main().textContent).toContain('Study the questions marked ✗')
    expect(main().textContent).not.toContain('Correct:')
  })

  it('a lost connection keeps the answers, and Try again sends the same id', async () => {
    gradeAnswer = offline
    await start()
    await choose(0, 1)
    await choose(1, 0)
    await press('Submit Quiz', main())
    expect(main().querySelector('[role=alert]')!.textContent).toContain('Your answers are still here')
    expect(main().querySelectorAll('input:checked')).toHaveLength(2)
    gradeAnswer = async () => Response.json({ retryAfter: 5 }, { status: 429 })
    await press('Try again', main())
    expect(main().querySelector('[role=alert]')!.textContent).toContain('Wait 5 seconds')
    // Answers changed before the next try are different answers.
    await choose(1, 1)
    gradeAnswer = async () => Response.json({ score: 0, passed: false, correctAnswers: 0, totalQuestions: 2, results: [] })
    await press('Submit Quiz', main())
    const ids = grades().map((call) => call.body.submissionId)
    expect(ids[0]).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).not.toBe(ids[0])
    // A new go at the quiz is a new attempt, even with the same answers.
    await press('Try Again', main())
    await choose(0, 1)
    await choose(1, 1)
    await press('Submit Quiz', main())
    expect(grades()[3].body.submissionId).not.toBe(ids[2])
    expect(router.push).not.toHaveBeenCalled()
  })

  it('passed, but the line dropped before the lesson was marked complete: offers to try again', async () => {
    progress.error = { code: '', message: 'TypeError: Failed to fetch' }
    await start()
    await choose(0, 1)
    await choose(1, 0)
    await press('Submit Quiz', main())
    expect(box.textContent).toContain('Not saved yet')
    progress.error = null
    await press('Try again')
    expect(box.textContent).toContain('Get certificate')
  })
})

describe('the end of the course', () => {
  const certificate = () => Array.from(box.querySelectorAll('a')).find((link) => link.textContent!.includes('Get certificate'))

  it('the finished last lesson leads to the certificate', async () => {
    lessonAnswer = async () => Response.json(payload({ quiz: null, quizLessonIds: [] }))
    await draw()
    expect(certificate()).toBeUndefined()
    await press('Complete')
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
    await openWith({ content_type: 'pdf', pdf_url: 'https://files.example/a.pdf' })
    expect(box.querySelector('iframe')).toBeNull()
    await press('Open the PDF')
    expect(box.querySelector('iframe')!.src).toContain('https://files.example/a.pdf')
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
