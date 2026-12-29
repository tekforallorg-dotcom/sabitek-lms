import { describe, expect, it, vi } from 'vitest'
import { recentChanges } from '@/lib/instructor-home/changes'
import { createHomeStore } from '@/lib/instructor-home/client'
import { readAll } from '@/lib/instructor-home/paging'
import { drawClass } from '@/lib/instructor-home/picture'
import { summariseQuiz } from '@/lib/instructor-home/quiz-summary'
import { courseNote, matches, searchHome } from '@/lib/instructor-home/search'
import { homeSentence } from '@/lib/instructor-home/sentence'
import {
  buildLessonSequence,
  lessonStates,
  lessonWindows,
  nextStep,
  sortByProgress,
  surveyClass,
} from '@/lib/instructor-home/states'
import type { HomeCourse, HomeLearner, HomeSelected, InstructorHome } from '@/lib/instructor-home/types'

vi.mock('@/lib/auth-fetch', () => ({ authFetch: vi.fn() }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: null }) }))

const lesson = (id: string, lesson_order = 0, module_id: string | null = null) => ({ id, lesson_order, module_id })
const facts = (completed: string[] = [], passed: string[] = [], attempted: string[] = passed) => ({
  completed: new Set(completed),
  passed: new Set(passed),
  attempted: new Set(attempted),
})

/** A learner from their marks: "ddr" has done two lessons and must retry the third. */
const learner = (states: string, name = 'Aisha'): HomeLearner => ({
  id: `${name}-${states}`,
  name,
  states,
  next: states.search(/[^d]/),
  quizOnly: false,
  last: null,
})
const course = (over: Partial<HomeCourse> = {}): HomeCourse => ({
  id: 'c1',
  title: 'Basic science',
  slug: 'basic-science',
  status: 'published',
  createdAt: '2026-03-03T10:00:00Z',
  lessons: 3,
  learners: 0,
  ...over,
})
const selected = (states: string[], over: Partial<HomeSelected> = {}): HomeSelected => ({
  course: course(),
  words: { one: 'learner', many: 'learners' },
  lessons: Array.from({ length: states[0]?.length ?? 3 }, (_, i) => ({
    id: `l${i + 1}`,
    title: `Title ${i + 1}`,
    module: null,
    passMark: 70,
  })),
  learners: states.map((s, i) => learner(s, `Person ${i}`)),
  questions: 0,
  changes: [],
  ...over,
})
const say = (value: HomeSelected | null) => homeSentence({ courses: [], selected: value })

describe('the state of each lesson for one learner', () => {
  const sequence = [lesson('a', 1), lesson('b', 2), lesson('c', 3)]
  const quizzes = new Set(['a', 'b', 'c'])

  it('starts with the first lesson open and the rest locked', () => {
    expect(lessonStates(sequence, quizzes, facts())).toEqual({ states: 'oll', next: 0, quizOnly: false })
  })

  it('asks for another try when the quiz was attempted and not passed', () => {
    expect(lessonStates(sequence, quizzes, facts(['a'], ['a'], ['a', 'b']))).toMatchObject({ states: 'drl', next: 1 })
  })

  it('does not call a completed lesson done while its quiz is not passed', () => {
    // An instructor added the quiz after the learner had completed the lesson.
    expect(lessonStates(sequence, quizzes, facts(['a']))).toEqual({ states: 'oll', next: 0, quizOnly: true })
    expect(lessonStates(sequence, quizzes, facts(['a'], [], ['a']))).toEqual({ states: 'rll', next: 0, quizOnly: true })
  })

  it('needs no quiz where there is none', () => {
    expect(lessonStates(sequence, new Set(), facts(['a']))).toMatchObject({ states: 'dol', next: 1 })
  })

  it('ignores attempts at a quiz that has since been removed', () => {
    expect(lessonStates(sequence, new Set(), facts([], [], ['a']))).toMatchObject({ states: 'oll' })
  })

  it('keeps a lesson completed out of order, and still waits at the gap', () => {
    expect(lessonStates(sequence, quizzes, facts(['a', 'c'], ['a', 'c']))).toMatchObject({ states: 'dod', next: 1 })
  })

  it('has nothing next once everything is done', () => {
    expect(lessonStates(sequence, quizzes, facts(['a', 'b', 'c'], ['a', 'b', 'c']))).toEqual({
      states: 'ddd',
      next: -1,
      quizOnly: false,
    })
  })

  it('puts legacy lessons with no module last, as the lesson pages do', () => {
    const ordered = buildLessonSequence(
      [lesson('loose', 0), lesson('m2', 0, 'two'), lesson('m1', 0, 'one')],
      [
        { id: 'two', order_index: 2 },
        { id: 'one', order_index: 1 },
      ]
    )
    expect(ordered.map((l) => l.id)).toEqual(['m1', 'm2', 'loose'])
    expect(lessonStates(ordered, new Set(), facts(['m1', 'm2'])).states).toBe('ddo')
  })

  it('names the next step', () => {
    expect(nextStep(learner('dol'))).toBe('Lesson 2')
    expect(nextStep(learner('drl'))).toBe('Retry quiz 2')
    expect(nextStep({ ...learner('dol'), quizOnly: true })).toBe('Quiz 2')
    expect(nextStep(learner('ddd'))).toBe('Course complete')
  })
})

describe('the class as a whole', () => {
  it('puts every learner in exactly one group at every lesson', () => {
    const learners = ['ddd', 'dod', 'drl', 'oll', 'dol'].map((s) => learner(s))
    const survey = surveyClass(learners, 3)
    for (let i = 0; i < 3; i++) {
      expect(survey.done[i] + survey.retry[i] + survey.ready[i] + survey.earlier[i]).toBe(5)
    }
    expect(survey.finished).toBe(1)
  })

  it('sorts by how far each has got, so the ends make one edge', () => {
    const rows = sortByProgress(['oll', 'ddd', 'dol', 'drl', 'dod'].map((s) => learner(s)))
    expect(rows.map((r) => r.states)).toEqual(['ddd', 'dod', 'drl', 'dol', 'oll'])
  })

  it('draws a stroke for every completed lesson and joins rows only when they touch', () => {
    const rows = ['ddd', 'ddo', 'dol'].map((s) => learner(s))
    const count = (path: string) => path.split('z').length - 1
    expect(count(drawClass(rows, 3, { pitch: 40, row: 5 }, () => true).done.kept)).toBe(6)
    expect(count(drawClass(rows, 3, { pitch: 40, row: 1 }, () => true).done.kept)).toBe(3)
    const split = drawClass(rows, 3, { pitch: 40, row: 1 }, (l) => l.states === 'ddd').done
    expect([count(split.kept), count(split.rest)]).toEqual([3, 2])
  })

  it('cuts a long course where its modules end', () => {
    const modules = [...Array(7).fill('One'), ...Array(5).fill('Two'), ...Array(20).fill('Three'), null]
    const windows = lessonWindows(modules, 14)
    expect(windows).toEqual([
      { from: 0, to: 12 },
      { from: 12, to: 26 },
      { from: 26, to: 33 },
    ])
    expect(lessonWindows(Array(13).fill('One'), 14)).toEqual([{ from: 0, to: 13 }])
    expect(lessonWindows([], 14)).toEqual([])
  })
})

describe('the sentence', () => {
  it('puts unanswered questions first', () => {
    expect(say(selected(['rll'], { questions: 1 }))).toMatchObject({
      sentence: '1 question from a learner is waiting for an answer.',
      action: { kind: 'questions' },
      lesson: 0,
    })
    expect(say(selected(['rll'], { questions: 3 })).sentence).toBe(
      '3 questions from learners are waiting for an answer.'
    )
  })

  it('then learners who need another try', () => {
    expect(say(selected(['drl', 'drl', 'drl', 'ddd']))).toMatchObject({
      sentence: '3 learners need another try at lesson 2.',
      support: 'Title 2 · Pass mark 70%',
      button: 'See 3 learners',
      action: { kind: 'filter', filter: 'retry', lesson: 1 },
      lesson: 1,
    })
    expect(say(selected(['drl'])).sentence).toBe('1 learner needs another try at lesson 2.')
  })

  it('prefers the crowded lesson when somebody there needs another try', () => {
    // Two retries at lesson 1, one at lesson 3, but five people wait at lesson 3.
    const states = ['rll', 'rll', 'ddr', 'ddo', 'ddo', 'ddo', 'ddo']
    expect(say(selected(states)).lesson).toBe(2)
  })

  it('then the lesson where most learners are waiting', () => {
    expect(say(selected(['oll', 'oll', 'dol']))).toMatchObject({
      sentence: '2 learners have not finished lesson 1 yet.',
      button: 'See 2 learners',
      action: { kind: 'filter', filter: 'waiting', lesson: 0 },
    })
    expect(say(selected(['dol', 'dol', 'oll'])).sentence).toBe('2 learners are on lesson 2.')
    expect(say(selected(['dol'])).sentence).toBe('1 learner is on lesson 2.')
    expect(say(selected(['oll'])).sentence).toBe('1 learner has not finished lesson 1 yet.')
  })

  it('then everyone finished, and nobody joined', () => {
    expect(say(selected(['ddd', 'ddd']))).toMatchObject({
      sentence: 'All 2 learners have finished this course.',
      action: { kind: 'share' },
      lesson: -1,
    })
    expect(say(selected(['ddd'])).sentence).toBe('Your only learner has finished this course.')
    expect(say(selected([]))).toMatchObject({ sentence: 'No one has joined yet.', action: { kind: 'share' } })
  })

  it('then a course still being written, or no course', () => {
    const draft = selected([], { course: course({ status: 'draft' }) })
    expect(say(draft)).toMatchObject({
      sentence: 'Finish writing Basic science.',
      button: 'Continue writing',
      action: { kind: 'write' },
    })
    expect(say({ ...draft, lessons: [] }).button).toBe('Add the first lesson')
    // Published with nothing in it: sharing the link would help nobody.
    expect(say(selected([], { lessons: [] })).action.kind).toBe('write')
    expect(say(null)).toMatchObject({ sentence: 'Create your first course.', action: { kind: 'create' } })
  })

  it('uses the organisation’s own word', () => {
    const pupils = { words: { one: 'pupil', many: 'pupils' } }
    expect(say(selected(['rll', 'rll'], pupils)).sentence).toBe('2 pupils need another try at lesson 1.')
  })
})

describe('reading more rows than one request may answer', () => {
  const table = Array.from({ length: 9600 }, (_, i) => i)
  const from = (rows: number[], cap: number) =>
    vi.fn(async (start: number, end: number, first: boolean) => ({
      data: rows.slice(start, Math.min(end + 1, start + cap)),
      error: null,
      count: first ? rows.length : null,
    }))

  it('reads past 1,000 rows, each exactly once', async () => {
    const page = from(table, 1000)
    expect(await readAll(page)).toEqual(table)
    expect(page).toHaveBeenCalledTimes(10)
  })

  it('copes with a project that answers fewer rows than asked for', async () => {
    expect(await readAll(from(table, 300))).toEqual(table)
  })

  it('asks once when one page is enough', async () => {
    const page = from(table.slice(0, 1000), 1000)
    expect(await readAll(page)).toHaveLength(1000)
    expect(page).toHaveBeenCalledTimes(1)
    expect(await readAll(from([], 1000))).toEqual([])
  })

  it('fails as a whole when any page fails', async () => {
    const page = vi.fn(async (start: number) =>
      start === 0
        ? { data: table.slice(0, 1000), error: null, count: 3000 }
        : { data: null, error: { message: 'timeout' } }
    )
    await expect(readAll(page)).rejects.toThrow('timeout')
  })
})

describe('recent changes', () => {
  const nameOf = (user: string) => user
  const base = { enrolments: [], completions: [], questions: [], nameOf, finished: new Set<string>() }

  it('groups people who joined on one day and one person’s work on one day', () => {
    const changes = recentChanges({
      ...base,
      enrolments: ['Ada', 'Bola'].map((user) => ({ user, at: '2026-10-01T09:00:00Z' })),
      completions: [
        { user: 'Ada', lesson: 1, at: '2026-10-02T09:30:00Z' },
        { user: 'Ada', lesson: 0, at: '2026-10-02T09:00:00Z' },
      ],
    })
    expect(changes).toEqual([
      { kind: 'completed', at: '2026-10-02T09:30:00Z', name: 'Ada', lesson: 1, count: 2 },
      { kind: 'joined', at: '2026-10-01T09:00:00Z', name: 'Ada', count: 2 },
    ])
  })

  it('says somebody finished only on their last day of work', () => {
    const changes = recentChanges({
      ...base,
      finished: new Set(['Ada']),
      completions: [
        { user: 'Ada', lesson: 0, at: '2026-10-01T09:00:00Z' },
        { user: 'Ada', lesson: 1, at: '2026-10-03T09:00:00Z' },
      ],
    })
    expect(changes.map((c) => c.kind)).toEqual(['finished', 'completed'])
  })

  it('keeps the newest few', () => {
    const questions = Array.from({ length: 9 }, (_, i) => ({ user: 'Ada', lesson: 0, at: `2026-10-0${i + 1}T09:00:00Z` }))
    const changes = recentChanges({ ...base, questions })
    expect(changes).toHaveLength(6)
    expect(changes[0].at).toBe('2026-10-09T09:00:00Z')
  })
})

describe('quiz results', () => {
  it('counts attempts and people separately', () => {
    const answers = (right: boolean) => [{ question_id: 'q-0', is_correct: right }]
    const result = summariseQuiz(
      [{ question: 'Which is greater?' }],
      [
        { user_id: 'ada', score_percentage: 0, passed: false, answers: answers(false) },
        { user_id: 'ada', score_percentage: 50, passed: false, answers: answers(false) },
        { user_id: 'ada', score_percentage: 100, passed: true, answers: answers(true) },
        { user_id: 'bola', score_percentage: 100, passed: true, answers: answers(true) },
      ]
    )
    expect(result).toMatchObject({ attempts: 4, people: 2, peoplePassed: 2, averageScore: 63 })
    expect(result.questions).toEqual([{ text: 'Which is greater?', answers: 4, correct: 2, people: 2 }])
  })

  it('has no average when nobody has tried', () => {
    expect(summariseQuiz([{ question: 'Q' }], [])).toMatchObject({ attempts: 0, averageScore: null })
  })
})

describe('search', () => {
  const home: InstructorHome = {
    courses: [course(), course({ id: 'c2', status: 'draft', createdAt: '2026-05-01T10:00:00Z' }), course({ id: 'c3', title: 'Fractions' })],
    questions: 0,
    setup: [],
    selected: { ...selected(['oll']), learners: [learner('oll', 'Ọlámidé Adéyẹmí'), learner('oll', 'Ɗanladi Eze')] },
  }

  it('finds Nigerian names typed without their marks', () => {
    expect(matches('Ọlámidé Adéyẹmí', 'ola ade')).toBe(true)
    expect(matches('Ẹ̀gbọ́n', 'egbon')).toBe(true)
    expect(matches('Ɗanladi Eze', 'danladi')).toBe(true)
    expect(matches('Ọlámidé', 'mide')).toBe(false)
  })

  it('groups results and leaves out empty groups', () => {
    expect(searchHome(home, 'ola').map((g) => g.title)).toEqual(['Learners on Basic science'])
    expect(searchHome(home, 'create').flatMap((g) => g.results.map((r) => r.label))).toEqual(['Create a course'])
    expect(searchHome(home, 'zzz')).toEqual([])
    expect(searchHome(null, '')[0].title).toBe('Actions')
  })

  it('tells two courses with the same name apart', () => {
    expect(courseNote(home.courses[0], home.courses)).toBe('created 3 Mar 2026')
    expect(courseNote(home.courses[1], home.courses)).toBe('draft, created 1 May 2026')
    expect(courseNote(home.courses[2], home.courses)).toBe('')
  })
})

describe('the browser’s copy', () => {
  const homeFor = (id: string): InstructorHome => ({
    courses: [course({ id })],
    questions: 0,
    setup: [],
    selected: { ...selected(['oll']), course: course({ id }) },
  })
  const reply = (status: number, body?: unknown) => ({ ok: status === 200, status, json: async () => body }) as Response
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  const memory = (initial: Record<string, string> = {}) => {
    const values = new Map(Object.entries(initial))
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    }
  }

  it('opens the remembered course, for the same person only', async () => {
    const storage = memory({ 'sabitek-instructor-course': 'mariam c9' })
    const request = vi.fn(async (path: string) => reply(200, homeFor(path.endsWith('c9') ? 'c9' : 'c1')))
    const store = createHomeStore({ request, storage: () => storage })
    store.start('mariam')
    store.start('bola')
    await settle()
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/api/instructor/home?courseId=c9',
      '/api/instructor/home',
    ])
  })

  it('falls back when the remembered course is no longer theirs', async () => {
    const storage = memory({ 'sabitek-instructor-course': 'mariam gone' })
    const request = vi.fn(async (path: string) => (path.includes('gone') ? reply(403) : reply(200, homeFor('c1'))))
    const store = createHomeStore({ request, storage: () => storage })
    store.start('mariam')
    await settle()
    expect(store.getSnapshot()).toMatchObject({ status: 'ready', opening: null })
    expect(storage.values.size).toBe(0)
  })

  it('says it failed, and never shows an empty class instead', async () => {
    const request = vi.fn(async () => reply(500))
    const store = createHomeStore({ request, storage: () => null })
    store.start('mariam')
    await settle()
    expect(store.getSnapshot()).toEqual({ person: 'mariam', home: null, opening: null, status: 'failed' })
    store.reload()
    expect(store.getSnapshot().status).toBe('loading')
  })

  it('forgets everything when somebody else signs in, even an answer on its way', async () => {
    let finish: (r: Response) => void = () => {}
    const store = createHomeStore({
      request: () => new Promise<Response>((resolve) => (finish = resolve)),
      storage: () => null,
    })
    store.start('mariam')
    store.start(null)
    finish(reply(200, homeFor('c1')))
    await settle()
    expect(store.getSnapshot().home).toBeNull()
  })

  it('shows a course opened before at once, and does not ask twice in a row', async () => {
    const request = vi.fn(async (path: string) => reply(200, homeFor(path.split('courseId=')[1] ?? 'c1')))
    const storage = memory()
    const store = createHomeStore({ request, storage: () => storage })
    store.start('mariam')
    await settle()
    store.refresh()
    expect(request).toHaveBeenCalledTimes(1)
    store.choose('c2')
    expect(store.getSnapshot().opening).toBe('c2')
    await settle()
    store.choose('c1')
    expect(store.getSnapshot()).toMatchObject({ opening: null, status: 'ready' })
    expect(store.getSnapshot().home?.selected?.course.id).toBe('c1')
    // Only the ids are written down, never a learner's record.
    expect([...storage.values.values()]).toEqual(['mariam c1'])
  })
})
