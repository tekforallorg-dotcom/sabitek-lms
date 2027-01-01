import { describe, expect, it, vi } from 'vitest'
import { ACCOUNT_CLOSED, COURSE_REFUSED } from '@/lib/api-refusals'
import { createHomeStore } from '@/lib/instructor-home/client'
import { readAll } from '@/lib/instructor-home/paging'
import { greeting, initials, inUseFirst, plainLead, plainLearner } from '@/lib/instructor-home/plain'
import { buildLessonSequence, lessonStates, mostRetried } from '@/lib/instructor-home/states'
import type { CourseStatus, HomeCourse, HomeLearner, HomeSelected, InstructorHome } from '@/lib/instructor-home/types'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: null }), watchPerson: vi.fn() }))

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
})
const course = (over: Partial<HomeCourse> = {}): HomeCourse => ({
  id: 'c1',
  title: 'Basic science',
  slug: 'basic-science',
  status: 'published',
  createdAt: '2026-03-03T10:00:00Z',
  school: false,
  cover: null,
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
  })),
  learners: states.map((s, i) => learner(s, `Person ${i}`)),
  questions: 0,
  ...over,
})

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

})

describe('where most learners are retrying a quiz', () => {
  it('counts each learner once, at their one place', () => {
    expect(mostRetried(['ddr', 'ddr', 'rll', 'ddd', 'dol'].map((states, i) => learner(states, `P${i}`)))).toEqual({ lesson: 2, learners: 2 })
    // Older gaps at other lessons are not a second place.
    expect(mostRetried([learner('orod')])).toBeNull()
    expect(mostRetried([])).toBeNull()
  })

  it('takes the earlier lesson on a tie', () => {
    expect(mostRetried([learner('ddr', 'A'), learner('rll', 'B')])).toEqual({ lesson: 0, learners: 1 })
  })
})

describe('reading more rows than one request may answer', () => {
  const id = (n: number) => String(n).padStart(6, '0')
  const rowsTo = (n: number) => Array.from({ length: n }, (_, i) => ({ id: id(i * 10) }))

  /**
   * A table that answers as Supabase does: `cap` rows at most, each request on
   * the rows as they are at that moment. `between` runs after the first page.
   */
  const tableOf = (
    start: { id: string }[],
    {
      cap = 1000,
      between = () => {},
      fail = -1,
      // What the page starting at `from` sees, when requests side by side see different moments.
      seen = (_from: number, now: { id: string }[]) => now,
    } = {}
  ) => {
    const rows = [...start]
    const requests: string[] = []
    const query = (options?: { count: 'exact' }) => {
      let after = ''
      let from = 0
      let to = Infinity
      const builder = {
        order: () => builder,
        range: (a: number, b: number) => ((from = a), (to = b), builder),
        gt: (_: string, value: string) => ((after = value), builder),
        limit: (n: number) => ((to = n - 1), builder),
        then: (done: (page: unknown) => unknown) => {
          const turn = requests.push(after ? 'after' : from ? 'offset' : options ? 'first' : 'again')
          if (turn === fail) return Promise.resolve({ data: null, error: { message: 'timeout' } }).then(done)
          const all = seen(from, rows).filter((row) => row.id > after)
          if (options && from > all.length) {
            const error = { message: 'Requested range not satisfiable', code: 'PGRST103' }
            return Promise.resolve({ data: null, error }).then(done)
          }
          const page = { data: all.slice(from, Math.min(to + 1, from + cap)), error: null, count: options ? all.length : null }
          if (turn === 1) between.call(null)
          return Promise.resolve(page).then(done)
        },
      }
      return builder as unknown as PromiseLike<{ data: { id: string }[]; error: null; count: number | null }>
    }
    return { rows, query, requests }
  }
  const insert = (rows: { id: string }[], n: string) => {
    rows.push({ id: n })
    rows.sort((a, b) => (a.id < b.id ? -1 : 1))
  }

  it('reads past 1,000 rows, each exactly once, pages side by side', async () => {
    const table = tableOf(rowsTo(9600))
    expect(await readAll(table.query)).toEqual(table.rows)
    expect(table.requests.filter((kind) => kind !== 'first' && kind !== 'offset')).toEqual([])
  })

  it('copes with a project that answers fewer rows than asked for', async () => {
    const table = tableOf(rowsTo(9600), { cap: 300 })
    expect(await readAll(table.query)).toEqual(table.rows)
  })

  it('asks for no page more when the last one is full', async () => {
    const table = tableOf(rowsTo(3000))
    expect(await readAll(table.query)).toEqual(table.rows)
    expect(table.requests).toEqual(['first', 'offset', 'offset'])
  })

  it('asks once when one page is enough', async () => {
    const table = tableOf(rowsTo(1000))
    expect(await readAll(table.query)).toHaveLength(1000)
    expect(table.requests).toEqual(['first'])
    expect(await readAll(tableOf([]).query)).toEqual([])
  })

  it('loses nobody when a row is added between two pages, wherever it lands', async () => {
    // Among the rows already read, among those to come, and at the very end.
    for (const added of ['000005', '015005', '999999']) {
      const before = rowsTo(2000)
      const table: ReturnType<typeof tableOf> = tableOf(before, { between: () => insert(table.rows, added) })
      const read = new Set((await readAll(table.query)).map((row) => row.id))
      expect(before.filter((row) => !read.has(row.id)), added).toEqual([])
    }
  })

  it('loses nobody when a row is deleted between two pages', async () => {
    for (const gone of [5, 1500]) {
      const before = rowsTo(2500)
      const table: ReturnType<typeof tableOf> = tableOf(before, { between: () => void table.rows.splice(gone, 1) })
      const read = await readAll(table.query)
      expect(read, String(gone)).toEqual(table.rows)
      expect(table.requests).toContain('after')
    }
  })

  it('loses nobody when only one of the pages read side by side sees a new row', async () => {
    // As reproduced in review: 2,500 rows, and the middle page alone sees 2,501.
    const before = rowsTo(2500)
    const after = [...before]
    insert(after, '012345')
    const table = tableOf(before, { seen: (from, now) => (from === 1000 ? after : now) })
    const read = new Set((await readAll(table.query)).map((row) => row.id))
    expect(before.filter((row) => !read.has(row.id))).toEqual([])
    expect(table.requests).toContain('after')
  })

  it('reads again when so many rows went that a page starts past the end', async () => {
    const table: ReturnType<typeof tableOf> = tableOf(rowsTo(2500), { between: () => void table.rows.splice(500, 1200) })
    expect(await readAll(table.query)).toEqual(table.rows)
  })

  it('fails as a whole when any page fails', async () => {
    await expect(readAll(tableOf(rowsTo(3000), { fail: 3 }).query)).rejects.toThrow('timeout')
  })

  it('stops when even the ids cannot be trusted', async () => {
    const same = Array.from({ length: 3000 }, () => ({ id: id(1) }))
    await expect(readAll(tableOf(same).query)).rejects.toThrow('do not move forward')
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
  const notTheirCourse = () => reply(403, { code: COURSE_REFUSED })
  const accountClosed = () => reply(403, { code: ACCOUNT_CLOSED })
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
    store.reload('register')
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
    store.reload('register')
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
    deps.on.register = (id) => (id === 'c1' ? notTheirCourse() : (new Promise((r) => (fallBack = r)) as unknown as Response))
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
    for (const answer of [() => reply(401), accountClosed, () => reply(403)]) {
      const deps = server()
      const store = await signIn(deps)
      deps.on.register = answer
      store.reload('register')
      await settle()
      expect(store.getSnapshot()).toMatchObject({ selected: null, courses: null, status: 'denied', listStatus: 'denied' })
    }
  })

  it('drops them too when a record or an inbox is refused', async () => {
    const deps = server()
    const store = await signIn(deps)
    deps.on.register = () => reply(500)
    store.refused('course', 'c1')
    expect(names(store)).toEqual([])
    const other = await signIn(server())
    other.refused('person', 'c1')
    expect(other.getSnapshot().status).toBe('denied')
  })

  /** A server whose answers wait until they are let go, one by one. */
  const slowServer = () => {
    const waiting: { path: string; answer: (r: Response) => void }[] = []
    const request = vi.fn((path: string) => new Promise<Response>((answer) => waiting.push({ path, answer })))
    const answer = async (part: string, response: Response) => {
      const at = waiting.findIndex(({ path }) => path.includes(part))
      if (at < 0) throw new Error(`Nothing was asked about ${part}`)
      waiting.splice(at, 1)[0].answer(response)
      await settle()
    }
    return { request, answer, waiting }
  }
  const openBoth = async () => {
    const slow = slowServer()
    const store = createHomeStore({ request: slow.request, storage: () => memory() })
    store.start('mariam')
    store.reload('register')
    await slow.answer('/home', reply(200, homeFor('c1')))
    store.choose('c2')
    await slow.answer('c2', reply(200, homeFor('c2')))
    return { ...slow, store }
  }

  it('acts on a course refusal that something newer has overtaken', async () => {
    const { store, answer, waiting } = await openBoth()
    store.choose('c1')
    store.choose('c2')
    await answer('c1', notTheirCourse())
    expect(store.getSnapshot().courses?.map(({ id }) => id)).toEqual(['c2'])
    // The other course stays on screen, undisturbed...
    expect(names(store)).toEqual(['Learner of c2'])
    expect(store.getSnapshot().status).toBe('ready')
    await answer('c2', reply(200, homeFor('c2')))
    // ...and there is nothing left of the refused one to show.
    store.choose('c1')
    expect(names(store)).toEqual([])
    expect(waiting.some(({ path }) => path.includes('c1'))).toBe(true)
  })

  it('does not let a register asked for before a refusal bring the course back', async () => {
    // As reproduced in review, and with the course remembered from last time.
    for (const storage of [memory(), memory({ 'sabitek-instructor-course': 'mariam c1' })]) {
      const slow = slowServer()
      const store = createHomeStore({ request: slow.request, storage: () => storage })
      store.start('mariam')
      store.reload('register')
      store.refused('course', 'c1')
      await slow.answer('/home', reply(200, homeFor('c1')))
      expect(names(store)).toEqual([])
      await slow.answer('/home', reply(200, homeFor('c2')))
      expect(names(store)).toEqual(['Learner of c2'])
    }
  })

  it('clears every course on an account refusal, whatever was asked', async () => {
    const { store, answer } = await openBoth()
    store.choose('c1')
    await answer('c1', accountClosed())
    expect(store.getSnapshot()).toMatchObject({ selected: null, courses: null, status: 'denied' })
    store.choose('c2')
    expect(names(store)).toEqual([])
    // Overtaken as well.
    const again = await openBoth()
    again.store.choose('c1')
    again.store.choose('c2')
    await again.answer('c1', accountClosed())
    expect(names(again.store)).toEqual([])
    expect(again.store.getSnapshot().status).toBe('denied')
  })

  it('does not act on a refusal meant for the last person', async () => {
    const { store, answer } = await openBoth()
    store.choose('c1')
    store.start('bola')
    store.reload('register')
    await answer('c1', accountClosed())
    expect(store.getSnapshot()).toMatchObject({ person: 'bola', status: 'loading' })
  })

  it('tells the Questions page to start again after any refusal', async () => {
    const store = await signIn(server())
    const before = store.getSnapshot().refusals
    store.refused('course', 'c2')
    expect(store.getSnapshot().refusals).toBe(before + 1)
    store.refused('person', null)
    expect(store.getSnapshot().refusals).toBe(before + 2)
  })

  it('never leaves the courses waiting for a register', async () => {
    // As reproduced in review: Questions opened while the first register loads,
    // which then fails.
    const slow = slowServer()
    const store = createHomeStore({ request: slow.request, storage: () => null })
    store.start('mariam')
    store.reload('register')
    store.reload('list')
    await slow.answer('/home', reply(500))
    await slow.answer('/courses', reply(200, listOnly))
    expect(store.getSnapshot()).toMatchObject({ status: 'failed', listStatus: 'ready' })
    expect(store.getSnapshot().courses).toHaveLength(2)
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

  it('takes a refused course off the list at once, and no older list brings it back', async () => {
    const { store, answer } = await openBoth()
    store.reload('list')
    store.refused('course', 'c1')
    const ids = () => store.getSnapshot().courses?.map(({ id }) => id)
    expect(ids()).toEqual(['c2'])
    expect(store.getSnapshot().questions).toBeNull()
    await answer('/courses', reply(200, listOnly))
    expect(ids()).toEqual(['c2'])
    await answer('/courses', reply(500))
    expect(ids()).toEqual(['c2'])
  })

  it('drops the learners of a course that is no longer on the list', async () => {
    // As reproduced in review: the course is given to somebody else, the list
    // says so, and the register cannot be read after that.
    const deps = server()
    const storage = memory()
    const store = await signIn(deps, storage)
    store.choose('c2')
    await settle()
    store.choose('c1')
    await settle()
    deps.on.list = () => reply(200, { ...listOnly, courses: [course({ id: 'c2' })] })
    deps.on.register = () => reply(500)
    store.reload('list')
    await settle()
    expect(store.getSnapshot()).toMatchObject({ selected: null, status: 'failed' })
    expect([...storage.values.keys()]).toEqual([])
    store.choose('c1')
    expect(names(store)).toEqual([])
    store.choose('c2')
    expect(names(store)).toEqual(['Learner of c2'])
  })

  it('never lets an older answer overrule a newer list, in whatever order they come', async () => {
    // As reproduced in review: c1 is given to somebody else between the first
    // register being read and the list being read.
    for (const order of [['/courses', '/home'], ['/home', '/courses']]) {
      const slow = slowServer()
      const store = createHomeStore({ request: slow.request, storage: () => null })
      store.start('mariam')
      store.reload('register')
      store.reload('list')
      for (const path of order) {
        await slow.answer(path, reply(200, path === '/home' ? homeFor('c1') : { ...listOnly, courses: [course({ id: 'c2' })] }))
      }
      expect(names(store)).toEqual([])
      expect(store.getSnapshot().courses?.map(({ id }) => id)).toEqual(['c2'])
      // It asks for one of theirs instead, and a fault there brings nothing back.
      await slow.answer('/home', reply(500))
      await slow.answer('/courses', reply(200, { ...listOnly, courses: [course({ id: 'c2' })] }))
      expect(store.getSnapshot()).toMatchObject({ selected: null, status: 'failed' })
      expect(slow.waiting).toEqual([])
    }
  })

  it('tells the Questions page when a course has left the list', async () => {
    const deps = server()
    const store = await signIn(deps)
    const before = store.getSnapshot().refusals
    store.reload('list')
    await settle()
    expect(store.getSnapshot().refusals).toBe(before)
    deps.on.list = () => reply(200, { ...listOnly, courses: [] })
    deps.on.register = () => reply(200, { ...homeFor('c1'), courses: [], selected: null })
    store.reload('list')
    await settle()
    expect(store.getSnapshot().refusals).toBe(before + 1)
  })

  it('says it does not know, not "no course", when the last course is refused and nothing else loads', async () => {
    const deps = server()
    deps.on.register = () => reply(200, { ...homeFor('c1'), courses: [course({ id: 'c1' })] })
    const store = await signIn(deps)
    deps.on.register = (id) => (id ? notTheirCourse() : reply(500))
    deps.on.list = () => reply(500)
    store.reload('register')
    await settle()
    await settle()
    expect(store.getSnapshot()).toMatchObject({ courses: [], selected: null, status: 'failed', listStatus: 'failed' })
  })

  it('uses the list of an answer that is no longer wanted, when it is the newest', async () => {
    // As reproduced in review: c1 is given away, c2 chosen and c1 again at once.
    const { store, answer } = await openBoth()
    store.choose('c1')
    await answer('c1', reply(200, homeFor('c1')))
    store.choose('c2')
    store.choose('c1')
    await answer('c2', reply(200, { ...homeFor('c2'), courses: [course({ id: 'c2' })] }))
    expect(names(store)).toEqual([])
    await answer('c1', reply(500))
    expect(names(store)).toEqual([])
  })

  it('is never left waiting for a list that will not be used', async () => {
    // As reproduced in review: the only course is refused while an older list
    // is on its way, and the register asked for instead fails.
    const slow = slowServer()
    const store = createHomeStore({ request: slow.request, storage: () => null })
    store.start('mariam')
    store.reload('register')
    await slow.answer('/home', reply(200, { ...homeFor('c1'), courses: [course({ id: 'c1' })] }))
    store.reload('list')
    store.reload('register')
    await slow.answer('c1', notTheirCourse())
    await slow.answer('/home', reply(500))
    await slow.answer('/courses', reply(200, { ...listOnly, courses: [course({ id: 'c1' })] }))
    expect(store.getSnapshot()).toMatchObject({ courses: [], listStatus: 'loading' })
    await slow.answer('/courses', reply(200, { ...listOnly, courses: [] }))
    expect(store.getSnapshot()).toMatchObject({ courses: [], listStatus: 'ready' })
    expect(slow.waiting).toEqual([])
  })

  it('asks for the courses by themselves when a register fails, though it has a list', async () => {
    const deps = server()
    deps.on.register = () => reply(200, { courses: [], questions: 0, setup: [], selected: null })
    const store = await signIn(deps)
    deps.on.register = () => reply(500)
    store.reload('register')
    await settle()
    await settle()
    expect(store.getSnapshot()).toMatchObject({ status: 'failed', listStatus: 'ready' })
    expect(store.getSnapshot().courses).toHaveLength(2)
  })

  it('sends every request as the person it is for', async () => {
    const deps = server()
    const store = await signIn(deps)
    store.start('bola')
    store.reload('register')
    await settle()
    expect(deps.request.mock.calls.map((call) => (call as unknown[])[1])).toEqual(['mariam', 'bola'])
  })

  it('does nothing for the next person when a refusal comes after a sign-out', async () => {
    const { store, answer, waiting } = await openBoth()
    store.choose('c1')
    const before = store.visit()
    store.start(null)
    expect(store.visit()).not.toBe(before)
    await answer('c1', notTheirCourse())
    expect(waiting).toEqual([])
    expect(store.getSnapshot()).toMatchObject({ person: null, selected: null, courses: null })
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
    store.reload('list')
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
    store.reload('register')
    store.start(null)
    finish(reply(200, homeFor('c1')))
    await settle()
    expect(store.getSnapshot()).toMatchObject({ person: null, selected: null, courses: null })
  })

  it('shows a course opened before at once, and asks again behind it', async () => {
    const deps = server()
    const storage = memory()
    const store = await signIn(deps, storage)
    // Coming back to a page always asks: a course may have been published meanwhile.
    store.reload('register')
    expect(names(store)).toEqual(['Learner of c1'])
    expect(deps.request).toHaveBeenCalledTimes(2)
    await settle()
    store.choose('c2')
    expect(store.getSnapshot()).toMatchObject({ opening: 'c2', selected: null })
    await settle()
    store.choose('c1')
    expect(names(store)).toEqual(['Learner of c1'])
    // Only the ids are written down, never a learner's record.
    expect([...storage.values.values()]).toEqual(['mariam c1'])
  })

  it('counts an answer once, whether or not the figures had it already', async () => {
    // As reproduced in review: saved, Home opened and read, and only then word of the answer.
    const deps = server()
    const store = await signIn(deps)
    const two = { ...homeFor('c1'), questions: 2, selected: { ...registerOf('c1'), questions: 2 } }
    deps.on.register = () => reply(200, two)
    store.recount('q1', true)
    await settle()
    expect(store.getSnapshot()).toMatchObject({ questions: 2, selected: { questions: 2 } })
  })

  it('does not count somebody else’s answer a second time, but asks', async () => {
    const deps = server()
    const store = await signIn(deps)
    store.recount('q1', true)
    expect(store.getSnapshot()).toMatchObject({ questions: 2, selected: { questions: 2 } })
    // Home may be on screen by now: its register is read again, not only the list.
    deps.on.register = () => reply(200, { ...homeFor('c1'), questions: 0, selected: { ...registerOf('c1'), questions: 0 } })
    store.recount('q1', true)
    await settle()
    expect(store.getSnapshot()).toMatchObject({ questions: 0, selected: { questions: 0 } })
  })

  it('does not use figures from before an answer', async () => {
    const { store, answer } = await openBoth()
    store.reload('register')
    store.recount('q1', true)
    await answer('c2', reply(200, { ...homeFor('c2'), questions: 9 }))
    expect(store.getSnapshot().questions).toBe(2)
    await answer('c2', reply(200, { ...homeFor('c2'), questions: 1 }))
    expect(store.getSnapshot().questions).toBe(1)
  })
})

describe('the one thing to do next, in plain words', () => {
  /** Their courses are the one on screen and `others`; the questions are counted unless said otherwise. */
  const next = (
    one: HomeSelected,
    { others = [], ...over }: { others?: HomeCourse[]; waiting?: number | null; doubt?: 'old' | 'answer' } = {}
  ) => plainLead({ courses: [{ ...one.course, learners: one.learners.length, lessons: one.lessons.length }, ...others], selected: one, waiting: one.questions, ...over })!
  const stuck = selected(['ddr', 'ddr', 'rll', 'ddd', 'dol'])
  const quiet = selected(['ddo', 'oll'])
  const draft = course({ id: 'c2', title: 'Data Basics', status: 'draft' })
  const empty = course({ id: 'c3', title: 'Hand washing', learners: 0 })

  it('goes down the list: new, questions, help, draft, nobody yet, nothing waiting', () => {
    const others = [empty, draft]
    expect(plainLead({ courses: [], selected: null, waiting: 0 })).toMatchObject({ title: 'Create your first course.', button: 'Create a course', action: 'create' })
    expect(next({ ...stuck, questions: 3 }, { others })).toMatchObject({ title: '3 questions are waiting for your answer.', button: 'Answer questions', action: 'questions' })
    expect(next(stuck, { others })).toMatchObject({ title: '2 learners need help with lesson 3.', button: 'See who needs help', action: 'pupils' })
    expect(next(quiet, { others })).toMatchObject({ title: '“Data Basics” is still a draft.', button: 'Continue editing', action: 'course', course: { id: 'c2' } })
    expect(next(quiet, { others: [empty] })).toMatchObject({ title: '“Hand washing” is ready to share.', button: 'Copy course link', action: 'share', course: { id: 'c3' } })
    expect(next(quiet)).toMatchObject({ title: 'You’re up to date.', button: 'View learners', action: 'pupils' })
  })

  it('counts the questions over all of their courses, and names one only when they are all in it', () => {
    expect(next(quiet, { waiting: 1 })).toMatchObject({ title: '1 question is waiting for your answer.', button: 'Answer the question', course: null })
    expect(next({ ...quiet, questions: 2 }).support).toBe('Asked in “Basic science”.')
    const other = course({ id: 'c2', learners: 4 })
    expect(next({ ...quiet, questions: 2 }, { others: [other] }).support).toBe('Asked in “Basic science”.')
    expect(next({ ...quiet, questions: 2 }, { others: [other], waiting: 5 }).support).toBe('Your learners asked while doing their lessons.')
    // The register could not be read again, and the newer figure says there is none.
    expect(next({ ...quiet, questions: 1 }, { waiting: 0 }).action).toBe('pupils')
    // They come first while the learners are still on their way.
    expect(plainLead({ courses: [course()], selected: null, waiting: 2 })?.action).toBe('questions')
  })

  it('never says "up to date" about something that could not be read', () => {
    for (const over of [{ waiting: null }, { doubt: 'old' as const }, { doubt: 'answer' as const }]) {
      const lead = next(quiet, over)
      expect(lead.action).toBe('retry')
      expect(`${lead.title} ${lead.support}`).not.toMatch(/up to date\.|\b0\b|no questions/i)
    }
    // Nor anything about learners who have not been read.
    expect(plainLead({ courses: [course({ learners: 3 }), draft], selected: null, waiting: 0 })).toBeNull()
    // One course is known by then, and its own questions: the page opens on that one.
    expect(next({ ...quiet, questions: 2 }, { waiting: null })).toMatchObject({ title: '2 questions are waiting for your answer.', course: { id: 'c1' } })
  })

  it('speaks only for the course whose learners it has read', () => {
    for (const learners of [4, null]) {
      const lead = next(quiet, { others: [course({ id: 'c2', learners })] })
      expect(lead.title).toBe('You’re up to date with this course.')
      expect(lead.support).toContain('“Basic science”')
    }
    // A course whose learners could not be counted is not one that nobody has joined.
    expect(next(quiet, { others: [{ ...empty, learners: null }] }).action).not.toBe('share')
    // Nor is one whose lessons could not be counted one without lessons.
    expect(next(quiet, { others: [{ ...draft, lessons: null }] }).support).toBe('Publish it when you are ready.')
  })

  it('never sends learners to a lesson that is not there', () => {
    expect(next({ ...selected(['', '']), lessons: [] })).toMatchObject({ title: '“Basic science” has no lessons yet.', support: '2 learners have joined it.', action: 'course' })
    expect(next({ ...selected([]), lessons: [] })).toMatchObject({ button: 'Add a lesson', action: 'course' })
  })

  it('is about exactly the people the list calls "Need help", those of its lesson first', () => {
    const { learners, lessons } = stuck
    const lead = next(stuck)
    expect(new Set(lead.people.map((l) => l.id))).toEqual(
      new Set(learners.filter((l) => plainLearner(l, lessons.length).standing === 'help').map((l) => l.id))
    )
    expect(lead.people.map((l) => l.next)).toEqual([2, 2, 0])
    expect(lead.support).toBe('They have not passed the quiz in “Title 3” yet. 1 more needs help with another lesson of “Basic science”.')
  })

  it('speaks of one person as one person', () => {
    expect(next(selected(['ddr']))).toMatchObject({ title: '1 learner needs help with lesson 3.' })
    expect(next(selected(['ddd']))).toMatchObject({ support: 'Your learner has finished “Basic science”.', button: 'View learner' })
    expect(next(selected(['dol'])).support).toBe('Your learner on “Basic science” has finished at least one lesson.')
    // Finished, and then a quiz was added to it.
    const later = selected(['oll'])
    later.learners[0].quizOnly = true
    expect(next(later).support).toBe('Your learner on “Basic science” has finished at least one lesson.')
  })

  it('says how they are doing when nothing is waiting', () => {
    expect(next(quiet).support).toBe('1 of 2 learners on “Basic science” has finished at least one lesson.')
    expect(next(selected(['oll', 'oll'])).support).toBe('2 learners have joined “Basic science”. No lesson is finished yet.')
    expect(next(selected(['ddd', 'ddd'])).support).toBe('All 2 learners have finished “Basic science”.')
  })

  it('offers the link only for a published course that learners can join by it', () => {
    expect(next(selected([])).action).toBe('share')
    for (const status of ['draft', 'unpublished', 'archived'] as CourseStatus[]) {
      expect(next({ ...selected([]), course: course({ status }) }).action).toBe('course')
    }
    expect(next({ ...selected([]), course: course({ school: true }) })).toMatchObject({ title: '“Basic science” is ready.', action: 'course' })
  })

  it('takes the draft on screen before the newest one', () => {
    const newer = course({ id: 'c9', title: 'Newer', status: 'draft', createdAt: '2026-12-01' })
    expect(next({ ...selected([]), course: course({ status: 'draft' }) }, { others: [newer] }).course?.id).toBe('c1')
    expect(next(quiet, { others: [draft, newer] }).course?.id).toBe('c9')
  })

  it('uses the organisation’s own word', () => {
    expect(next(selected(['ddr', 'ddr'], { words: { one: 'pupil', many: 'pupils' } })).title).toBe('2 pupils need help with lesson 3.')
  })
})

describe('each learner, in plain words', () => {
  it('says how they are doing', () => {
    const words = (states: string) => plainLearner(learner(states), states.length)
    expect(words('ddd')).toEqual({ standing: 'finished', done: 3, words: 'Finished' })
    expect(words('drl')).toEqual({ standing: 'help', done: 1, words: 'Needs help with lesson 2' })
    expect(words('dol')).toEqual({ standing: 'learning', done: 1, words: 'On lesson 2' })
    expect(words('oll')).toEqual({ standing: 'waiting', done: 0, words: 'No lesson finished yet' })
    expect(plainLearner({ ...learner('oll'), quizOnly: true }, 3)).toMatchObject({ standing: 'learning', words: 'Quiz left in lesson 1' })
    expect(plainLearner(learner(''), 0)).toMatchObject({ standing: 'waiting', words: 'Joined' })
  })

  it('makes initials from any name', () => {
    expect(initials('Ọlámidé Adéyẹmí-Ọkáfọ̀r')).toBe('ỌA')
    expect(initials('  Aisha  ')).toBe('A')
  })
})

describe('the course list', () => {
  it('puts the courses in use first', () => {
    const list = [
      course({ id: 'draft', status: 'draft', createdAt: '2026-12-01' }),
      course({ id: 'small', learners: 3 }),
      course({ id: 'old', status: 'archived', learners: 90 }),
      course({ id: 'full', learners: 45 }),
    ]
    expect(inUseFirst(list).map((c) => c.id)).toEqual(['full', 'small', 'draft', 'old'])
  })

  it('greets by the time of day', () => {
    expect([8, 13, 19].map(greeting)).toEqual(['Good morning', 'Good afternoon', 'Good evening'])
  })
})
