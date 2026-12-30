import { describe, expect, it, vi } from 'vitest'
import { notificationsFor, type Notification } from '@/hooks/useNotifications'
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
  stateInWords,
  surveyCourse,
} from '@/lib/instructor-home/states'
import type { CourseStatus, HomeCourse, HomeLearner, HomeSelected, InstructorHome } from '@/lib/instructor-home/types'

vi.mock('@/lib/auth-fetch', () => ({ authFetch: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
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
const say = (value: HomeSelected | null) => homeSentence(value)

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
    const survey = surveyCourse(learners, 3)
    for (let i = 0; i < 3; i++) {
      expect(survey.done[i] + survey.retry[i] + survey.ready[i] + survey.earlier[i]).toBe(5)
    }
    expect(survey.finished).toBe(1)
  })

  it('gives a learner with several older gaps one place, and counts them once', () => {
    // Three lessons were completed, then a quiz was added to each of them.
    const after = lessonStates(
      ['a', 'b', 'c', 'd'].map((id, i) => lesson(id, i)),
      new Set(['a', 'b', 'c']),
      facts(['a', 'b', 'c', 'd'], [], ['b'])
    )
    expect(after).toEqual({ states: 'orod', next: 0, quizOnly: true })
    const one: HomeLearner = { id: 'x', name: 'Ada', last: null, ...after }

    const survey = surveyCourse([one], 4)
    const waiting = survey.retry.map((n, i) => n + survey.ready[i])
    expect(waiting).toEqual([1, 0, 0, 0])
    expect(survey.earlier).toEqual([0, 1, 1, 1])
    expect(nextStep(one)).toBe('Quiz 1')
    // The older gap keeps its own mark and words in the learner's row...
    expect(stateInWords(one, 1)).toBe('Needs another try at the quiz')
    expect(stateInWords(one, 2)).toBe('Lesson completed, quiz still to do')
    // ...and is not a tick in the shape, which shows places.
    expect(drawClass([one], 4, { pitch: 40, row: 5 }, () => true).retry.kept).toBe('')
  })

  it('sorts by how far each has got, so the ends make one edge', () => {
    const rows = sortByProgress(['oll', 'ddd', 'dol', 'drl', 'dod'].map((s) => learner(s)))
    expect(rows.map((r) => r.states)).toEqual(['ddd', 'drl', 'dod', 'dol', 'oll'])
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

  it('is always about the lesson where most are waiting, whoever is retrying elsewhere', () => {
    // Two need another try at lesson 1, but three are simply on lesson 3.
    expect(say(selected(['rll', 'rll', 'ddo', 'ddo', 'ddo']))).toMatchObject({
      sentence: '3 learners are on lesson 3.',
      button: 'See 3 learners',
      action: { kind: 'filter', filter: 'waiting', lesson: 2 },
      lesson: 2,
    })
    // One of the crowd needs another try: that is what there is to say about them.
    expect(say(selected(['rll', 'rll', 'ddr', 'ddo', 'ddo']))).toMatchObject({
      sentence: '1 learner needs another try at lesson 3.',
      action: { kind: 'filter', filter: 'retry', lesson: 2 },
      lesson: 2,
    })
  })

  it('then learners who are simply on a lesson', () => {
    expect(say(selected(['oll', 'oll', 'dol']))).toMatchObject({
      sentence: '2 learners are on lesson 1.',
      button: 'See 2 learners',
      action: { kind: 'filter', filter: 'waiting', lesson: 0 },
    })
    expect(say(selected(['dol'])).sentence).toBe('1 learner is on lesson 2.')
  })

  it('offers the course link only while the course is published', () => {
    const states: [CourseStatus, string[], string, string][] = [
      ['published', [], 'No one has joined yet.', 'share'],
      ['published', ['ddd'], 'Your only learner has finished this course.', 'share'],
      ['draft', ['ddd'], 'Your only learner has finished this course.', 'write'],
      ['unpublished', ['ddd'], 'Your only learner has finished this course.', 'write'],
      ['unpublished', [], 'Basic science is not published.', 'write'],
      ['archived', ['ddd'], 'Your only learner has finished this course.', 'write'],
      ['archived', [], 'Basic science is archived.', 'write'],
      ['draft', [], 'Finish writing Basic science.', 'write'],
    ]
    for (const [status, learners, sentence, kind] of states) {
      const got = say(selected(learners, { course: course({ status }) }))
      expect([status, got.sentence, got.action.kind]).toEqual([status, sentence, kind])
      if (status !== 'published') expect(got.support + got.button).not.toMatch(/link/i)
    }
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
  const base = { enrolments: [], completions: [], questions: [], nameOf, finished: new Map<string, string>() }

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

  it('dates a finish by the last requirement met, not the last lesson', () => {
    const changes = recentChanges({
      ...base,
      // The last lesson was in October; a quiz added later was passed in December.
      finished: new Map([['Ada', '2026-12-12T09:00:00Z']]),
      completions: [{ user: 'Ada', lesson: 1, at: '2026-10-03T09:00:00Z' }],
    })
    expect(changes).toEqual([
      { kind: 'finished', at: '2026-12-12T09:00:00Z', name: 'Ada' },
      { kind: 'completed', at: '2026-10-03T09:00:00Z', name: 'Ada', lesson: 1, count: 1 },
    ])
  })

  it('tells the day somebody finished once', () => {
    const changes = recentChanges({
      ...base,
      finished: new Map([['Ada', '2026-10-03T09:00:00Z']]),
      completions: [{ user: 'Ada', lesson: 1, at: '2026-10-03T09:00:00Z' }],
    })
    expect(changes.map((c) => c.kind)).toEqual(['finished'])
  })

  it('keeps the newest few', () => {
    const questions = Array.from({ length: 9 }, (_, i) => ({ user: 'Ada', lesson: 0, at: `2026-10-0${i + 1}T09:00:00Z` }))
    const changes = recentChanges({ ...base, questions })
    expect(changes).toHaveLength(6)
    expect(changes[0].at).toBe('2026-10-09T09:00:00Z')
  })
})

describe('quiz results', () => {
  const attempt = (user_id: string, right: boolean, created_at = '2026-10-10T09:00:00+00:00') => ({
    user_id,
    score_percentage: right ? 100 : 0,
    passed: right,
    answers: [{ question_id: 'q-0', is_correct: right }],
    created_at,
  })

  it('counts attempts and people separately', () => {
    const result = summariseQuiz(
      [{ question: 'Which is greater?' }],
      '2026-10-01T09:00:00Z',
      [attempt('ada', false), attempt('ada', false), attempt('ada', true), attempt('bola', true)]
    )
    expect(result).toMatchObject({ attempts: 4, people: 2, peoplePassed: 2, averageScore: 50, counted: 4 })
    expect(result.questions).toEqual([{ text: 'Which is greater?', answers: 4, correct: 2, people: 2 }])
  })

  it('leaves out answers given before the quiz was last changed, and says how many are left', () => {
    const result = summariseQuiz(
      [{ question: 'New words, same id' }],
      '2026-10-09T09:00:00Z',
      [attempt('ada', false, '2026-10-02T09:00:00+00:00'), attempt('bola', true)]
    )
    // They did try, whatever the question said then.
    expect(result).toMatchObject({ attempts: 2, people: 2, counted: 1, changedAt: '2026-10-09T09:00:00Z' })
    expect(result.questions).toEqual([{ text: 'New words, same id', answers: 1, correct: 1, people: 1 }])
  })

  it('has no average when nobody has tried', () => {
    expect(summariseQuiz([{ question: 'Q' }], null, [])).toMatchObject({ attempts: 0, averageScore: null })
  })
})

describe('search', () => {
  const courses = [
    course(),
    course({ id: 'c2', status: 'draft', createdAt: '2026-05-01T10:00:00Z' }),
    course({ id: 'c3', title: 'Fractions', status: 'unpublished' }),
  ]
  const open = {
    ...selected(['oll']),
    learners: [learner('oll', 'Ọlámidé Adéyẹmí'), learner('oll', 'Ɗanladi Eze')],
  }

  it('finds Nigerian names typed without their marks', () => {
    expect(matches('Ọlámidé Adéyẹmí', 'ola ade')).toBe(true)
    expect(matches('Ẹ̀gbọ́n', 'egbon')).toBe(true)
    expect(matches('Ɗanladi Eze', 'danladi')).toBe(true)
    expect(matches('Ọlámidé', 'mide')).toBe(false)
  })

  it('groups results and leaves out empty groups', () => {
    expect(searchHome(courses, open, 'ola').map((g) => g.title)).toEqual(['Learners on Basic science'])
    expect(searchHome(courses, open, 'create').flatMap((g) => g.results.map((r) => r.label))).toEqual(['Create a course'])
    expect(searchHome(courses, open, 'zzz')).toEqual([])
    expect(searchHome(null, null, '')[0].title).toBe('Actions')
  })

  it('tells two courses with the same name apart', () => {
    expect(courseNote(courses[0], courses)).toBe('created 3 Mar 2026')
    expect(courseNote(courses[1], courses)).toBe('draft, created 1 May 2026')
    expect(courseNote(courses[2], courses)).toBe('not published')
  })
})

describe('the browser’s copy', () => {
  const registerOf = (id: string): HomeSelected => ({
    ...selected(['oll'], { questions: 2 }),
    course: course({ id }),
    learners: [learner('oll', `Learner of ${id}`)],
  })
  const homeFor = (id: string): InstructorHome => ({
    courses: [course({ id: 'c1' }), course({ id: 'c2' })],
    questions: 2,
    setup: [],
    selected: registerOf(id),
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
  const listOnly = { courses: homeFor('c1').courses, questions: 2, setup: [] }
  /** Answers for any course until a test changes `on`. */
  const server = () => {
    const on: { register: (id: string | null) => Response; list: () => Response } = {
      register: (id) => reply(200, homeFor(id ?? 'c1')),
      list: () => reply(200, listOnly),
    }
    const request = vi.fn(async (path: string) =>
      path === '/api/instructor/courses' ? on.list() : on.register(path.split('courseId=')[1] ?? null)
    )
    return { on, request, asked: () => request.mock.calls.map(([path]) => path) }
  }
  const signIn = async (deps: ReturnType<typeof server>, storage = memory()) => {
    const store = createHomeStore({ request: deps.request, storage: () => storage })
    store.start('mariam')
    store.need('register')
    await settle()
    return store
  }
  /** Every learner's name anywhere in what the pages can draw. */
  const names = (store: ReturnType<typeof createHomeStore>) =>
    (store.getSnapshot().selected?.learners ?? []).map((person) => person.name)

  it('opens the remembered course, for the same person only', async () => {
    const deps = server()
    const storage = memory({ 'sabitek-instructor-course': 'mariam c2' })
    const store = await signIn(deps, storage)
    store.start('bola')
    store.need('register')
    await settle()
    expect(deps.asked()).toEqual(['/api/instructor/home?courseId=c2', '/api/instructor/home'])
  })

  it('drops a course’s learners the moment it is refused, even if nothing else loads', async () => {
    // As reproduced in review: A and B opened, A taken away, then A chosen
    // again while the connection fails.
    const deps = server()
    const store = await signIn(deps)
    store.choose('c2')
    await settle()
    let fallBack: (r: Response) => void = () => {}
    deps.on.register = (id) => (id === 'c1' ? reply(403) : (new Promise((r) => (fallBack = r)) as unknown as Response))
    store.choose('c1')
    expect(names(store)).toEqual(['Learner of c1'])
    await settle()
    // The refusal is in; the next request has not been answered yet.
    expect(names(store)).toEqual([])
    fallBack(reply(500))
    await settle()
    expect(store.getSnapshot()).toMatchObject({ selected: null, status: 'failed' })
    // And it is not kept anywhere to come back.
    deps.on.register = () => reply(500)
    store.choose('c1')
    expect(names(store)).toEqual([])
  })

  it('drops everything when the person is signed out or their account is closed', async () => {
    for (const status of [401, 403]) {
      const deps = server()
      const store = await signIn(deps)
      deps.on.register = () => reply(status)
      store.reload('register')
      await settle()
      expect(store.getSnapshot()).toMatchObject({ selected: null, courses: null, status: 'denied', listStatus: 'denied' })
    }
  })

  it('drops them too when a record or an inbox is refused', async () => {
    const deps = server()
    const store = await signIn(deps)
    deps.on.register = () => reply(500)
    store.refused(403, 'c1')
    expect(names(store)).toEqual([])
    const other = await signIn(server())
    other.refused(401, 'c1')
    expect(other.getSnapshot().status).toBe('denied')
  })

  it('keeps what is drawn through a fault, and says so', async () => {
    const deps = server()
    const store = await signIn(deps)
    deps.on.register = () => reply(500)
    store.reload('register')
    await settle()
    expect(store.getSnapshot().status).toBe('failed')
    expect(names(store)).toEqual(['Learner of c1'])
  })

  it('says it failed, and never shows an empty course instead', async () => {
    const deps = server()
    deps.on.register = () => reply(500)
    const store = await signIn(deps)
    expect(store.getSnapshot()).toMatchObject({ selected: null, status: 'failed' })
  })

  it('loads the course list when the register cannot be read', async () => {
    const deps = server()
    deps.on.register = () => reply(500)
    const store = await signIn(deps)
    store.need('list')
    await settle()
    expect(store.getSnapshot()).toMatchObject({ status: 'failed', listStatus: 'ready' })
    expect(store.getSnapshot().courses).toHaveLength(2)
  })

  it('forgets everything when somebody else signs in, even an answer on its way', async () => {
    let finish: (r: Response) => void = () => {}
    const store = createHomeStore({
      request: () => new Promise<Response>((resolve) => (finish = resolve)),
      storage: () => null,
    })
    store.start('mariam')
    store.need('register')
    store.start(null)
    finish(reply(200, homeFor('c1')))
    await settle()
    expect(store.getSnapshot()).toMatchObject({ person: null, selected: null, courses: null })
  })

  it('shows a course opened before at once, and does not ask twice in a row', async () => {
    const deps = server()
    const storage = memory()
    const store = await signIn(deps, storage)
    store.need('register')
    store.need('list')
    expect(deps.request).toHaveBeenCalledTimes(1)
    store.choose('c2')
    expect(store.getSnapshot()).toMatchObject({ opening: 'c2', selected: null })
    await settle()
    store.choose('c1')
    expect(names(store)).toEqual(['Learner of c1'])
    // Only the ids are written down, never a learner's record.
    expect([...storage.values.values()]).toEqual(['mariam c1'])
  })

  it('counts an answered question at once', async () => {
    const store = await signIn(server())
    store.answered('c1')
    expect(store.getSnapshot().questions).toBe(1)
    expect(store.getSnapshot().selected?.questions).toBe(1)
  })
})

describe('notifications on a shared computer', () => {
  it('are shown to the person they were read for, and to nobody else', () => {
    const items = [{ id: 'n1' }] as unknown as Notification[]
    const loaded = { userId: 'mariam', items, failed: false }
    expect(notificationsFor(loaded, 'mariam').items).toBe(items)
    expect(notificationsFor(loaded, 'bola').items).toEqual([])
    expect(notificationsFor(loaded, undefined).items).toEqual([])
  })
})
