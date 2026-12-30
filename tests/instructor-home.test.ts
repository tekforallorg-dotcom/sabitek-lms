import { describe, expect, it, vi } from 'vitest'
import { ACCOUNT_CLOSED, COURSE_REFUSED } from '@/lib/api-refusals'
import { notificationsFor, type Notification } from '@/hooks/useNotifications'
import { recentChanges } from '@/lib/instructor-home/changes'
import { createHomeStore } from '@/lib/instructor-home/client'
import { readAll } from '@/lib/instructor-home/paging'
import { addAnswer, addPage, answersOnTheWay, draftIsSpent, recounted } from '@/lib/instructor-home/inbox'
import { drawClass, openingAt, rowHeight } from '@/lib/instructor-home/picture'
import { measure } from '@/components/instructor-home/measure'
import { summariseQuiz } from '@/lib/instructor-home/quiz-summary'
import { courseNote, matches, searchHome } from '@/lib/instructor-home/search'
import { homeSentence } from '@/lib/instructor-home/sentence'
import {
  buildLessonSequence,
  groupName,
  lessonStates,
  lessonWindows,
  nextStep,
  sortByProgress,
  stateInWords,
  surveyCourse,
} from '@/lib/instructor-home/states'
import type { CourseStatus, HomeCourse, HomeLearner, HomeSelected, Inbox, InstructorHome } from '@/lib/instructor-home/types'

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
  it('says what comes next, and never that a lesson is open to somebody', () => {
    const words = ['d', 'r', 'o', 'l'].map((mark) => stateInWords(learner(mark), 0))
    expect(words).toEqual(['Completed', 'Needs another try at the quiz', 'Next lesson, not completed yet', 'Not open yet'])
  })

  it('counts people past a lesson apart from marks for completing it', () => {
    // Two have completed lesson 4; one of them still has a gap before it.
    const survey = surveyCourse(['ooodd', 'ddddd', 'ollll'].map((s) => learner(s)), 5)
    expect(survey.past[3]).toBe(1)
    expect(survey.earlier[3]).toBe(2)
    expect(groupName('past', 3)).toBe('Past lesson 4')
    expect(groupName('past', 3, true)).toBe('Past 4')
    expect(groupName('next', 3)).toBe('Next')
  })

  it('puts every learner in exactly one group at every lesson', () => {
    const learners = ['ddd', 'dod', 'drl', 'oll', 'dol'].map((s) => learner(s))
    const survey = surveyCourse(learners, 3)
    for (let i = 0; i < 3; i++) {
      expect(survey.past[i] + survey.retry[i] + survey.next[i] + survey.earlier[i]).toBe(5)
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
    const waiting = survey.retry.map((n, i) => n + survey.next[i])
    expect(waiting).toEqual([1, 0, 0, 0])
    expect(survey.earlier).toEqual([0, 1, 1, 1])
    expect(nextStep(one)).toBe('Quiz 1')
    // The older gap keeps its own mark and words in the learner's row...
    expect(stateInWords(one, 1)).toBe('Needs another try at the quiz')
    expect(stateInWords(one, 2)).toBe('Lesson completed, quiz still to do')
    // ...and is not a tick in the shape, which shows places.
    expect(drawClass([one], { from: 0, to: 4 }, { pitch: 40, row: 5 }, () => true).retry.kept).toBe('')
  })

  it('sorts by how far each has got, so the ends make one edge', () => {
    const rows = sortByProgress(['oll', 'ddd', 'dol', 'drl', 'dod'].map((s) => learner(s)))
    expect(rows.map((r) => r.states)).toEqual(['ddd', 'drl', 'dod', 'dol', 'oll'])
  })

  it('draws a stroke for every completed lesson and joins rows only when they touch', () => {
    const rows = ['ddd', 'ddo', 'dol'].map((s) => learner(s))
    const count = (path: string) => path.split('z').length - 1
    expect(count(drawClass(rows, { from: 0, to: 3 }, { pitch: 40, row: 5 }, () => true).done.kept)).toBe(6)
    expect(count(drawClass(rows, { from: 0, to: 3 }, { pitch: 40, row: 1 }, () => true).done.kept)).toBe(3)
    const split = drawClass(rows, { from: 0, to: 3 }, { pitch: 40, row: 1 }, (l) => l.states === 'ddd').done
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

describe('what is held on the Questions page', () => {
  const page = (ids: number[], after: string | null, over: Partial<Inbox> = {}): Inbox => ({
    questions: ids.map((n) => ({
      id: `q${n}`,
      question: `Question ${n}`,
      askedAt: '2026-10-01T09:00:00Z',
      name: 'Ada',
      course: { id: 'c1', title: 'Basic science' },
      lesson: 'Living things',
      answer: null,
      answeredAt: null,
    })),
    waiting: 4,
    answered: 0,
    after,
    ...over,
  })
  const sent = (text: string) => ({ text, at: '2026-10-02T09:00:00Z', outcome: 'sent' as const })
  const answers = (held: ReturnType<typeof addAnswer>) => held?.questions.map((question) => question.answer)

  it('keeps both of two answers that were on their way together', () => {
    const held = addAnswer(addAnswer(addPage(null, page([1, 2], null)), 'q1', sent('One')), 'q2', sent('Two'))
    expect(answers(held)).toEqual(['One', 'Two'])
    expect(held).toMatchObject({ waiting: 2, answered: 2 })
  })

  it('keeps an answer when a page read before it arrives after it', () => {
    const first = addAnswer(addPage(null, page([1, 2], 'two')), 'q1', sent('One'))
    // Read before the answer was saved: it lists q1 as waiting, and counts it.
    const held = addPage(first, page([1, 2, 3, 4], null), false)
    expect(answers(held)).toEqual(['One', null, null, null])
    expect(held).toMatchObject({ waiting: 3, answered: 1, after: null })
  })

  it('keeps the page and the place in the list when an answer arrives after them', () => {
    const both = addPage(addPage(null, page([1, 2], 'two')), page([3, 4], 'four'))
    const held = addAnswer(both, 'q1', sent('One'))
    expect(held?.questions).toHaveLength(4)
    expect(held?.after).toBe('four')
  })

  it('counts an answer once, and shows the one that stands', () => {
    const once = addAnswer(addPage(null, page([1], null)), 'q1', { ...sent('Theirs'), outcome: 'too-late' })
    expect(addAnswer(once, 'q1', sent('Mine'))).toBe(once)
    expect(once?.questions[0]).toMatchObject({ answer: 'Theirs', outcome: 'too-late' })
  })

  it('takes in questions asked since the first page was read', () => {
    // As reproduced in review: one more is asked, and the page after it says so.
    const held = addPage(addPage(null, page([1, 2], 'two', { waiting: 3 })), page([3, 4], null, { waiting: 4 }))
    expect(held).toMatchObject({ waiting: 4, answered: 0 })
    const three = ['q1', 'q2', 'q3'].reduce<ReturnType<typeof addAnswer>>((now, id) => addAnswer(now, id, sent('Yes')), held)
    expect(three).toMatchObject({ waiting: 1, answered: 3 })
  })

  it('never says fewer are waiting than it shows', () => {
    const held = addPage(null, page([1, 2], null, { waiting: 2 }))
    expect(recounted(held, page([2], null, { waiting: 1, answered: 1 }))).toMatchObject({ waiting: 2, answered: 1 })
  })

  it('counts somebody else’s answer once, whether or not the counts had it already', () => {
    const theirs = { ...sent('Theirs'), outcome: 'too-late' as const }
    for (const known of [page([1, 2], null, { waiting: 2 }), page([1, 2], null, { waiting: 2, answered: 1 })]) {
      const held = recounted(addAnswer(addPage(null, known), 'q1', theirs), page([2], null, { waiting: 1, answered: 1 }))
      expect(held).toMatchObject({ waiting: 1, answered: 1 })
    }
  })

  it('counts an answer once when a page has seen it before its sender hears back', () => {
    // As reproduced in review: 45 waiting and 30 answered, one sent, saved, and
    // the next page read, all before the browser is told that it was saved.
    const way = answersOnTheWay()
    let held = addPage(null, page([1, 2], 'two', { waiting: 45, answered: 30 }))
    way.sending()
    const countsHold = way.mark()
    held = addPage(held, page([3, 4], 'four', { waiting: 44, answered: 31 }), countsHold())
    expect(held).toMatchObject({ waiting: 45, answered: 30 })
    way.settled()
    held = addAnswer(held, 'q1', sent('Yes'))!
    expect(held).toMatchObject({ waiting: 44, answered: 31 })
    const again = way.mark()
    expect(again()).toBe(true)
    expect(recounted(held, page([2, 3], 'three', { waiting: 44, answered: 31 }))).toMatchObject({ waiting: 44, answered: 31, after: 'four' })
  })

  it('uses no figures from a request that an answer overlapped at either end', () => {
    const way = answersOnTheWay()
    const before = way.mark()
    way.sending()
    const during = way.mark()
    way.settled()
    expect([before(), during()]).toEqual([false, false])
    expect(way.mark()()).toBe(true)
  })

  it('lets a wrong figure go down as well as up when it asks again', () => {
    const held = addPage(null, page([1], null, { waiting: 1, answered: 9 }))
    expect(recounted(held, page([1], null, { waiting: 1, answered: 2 }))).toMatchObject({ answered: 2 })
  })

  it('shows a question that a recount has found, or the way to it', () => {
    const held = addAnswer(addPage(null, page([1], null, { waiting: 1 })), 'q1', sent('Yes'))
    expect(recounted(held, page([5], null, { waiting: 1, answered: 1 }))?.questions.map(({ id }) => id)).toEqual(['q1', 'q5'])
    expect(recounted(held, page([5], 'five', { waiting: 30, answered: 1 }))?.after).toBe('five')
    // Nothing new: no button that leads nowhere, however long the first page was.
    const all = addAnswer(addPage(null, page([1, 2, 3], null, { waiting: 3 })), 'q1', sent('Yes'))
    expect(recounted(all, page([2], 'two', { waiting: 2, answered: 1 }))?.after).toBeNull()
  })

  it('keeps what was written until there is an answer', () => {
    expect((['sent', 'too-late', 'refused', 'failed'] as const).filter(draftIsSpent)).toEqual(['sent', 'too-late'])
  })
})

describe('the opening', () => {
  const at = (lesson: number, count: number) =>
    Array.from({ length: count }, (_, i) => learner('d'.repeat(lesson) + 'o' + 'l'.repeat(4 - lesson), `P${lesson}-${i}`))
  const box = (groups: number[], lesson: number, pitch = 60) => {
    const rows = sortByProgress(groups.flatMap((n, i) => at(i, n)))
    const row = rowHeight(rows.length)
    return { row, box: openingAt(rows, lesson, { pitch, row }) }
  }

  it('is exactly as high as the people waiting there', () => {
    // 6, 10 and 29 people: 45 rows of 5px.
    const { row, box: opening } = box([6, 0, 10, 29], 2)
    expect(opening).toEqual({ y: 29 * row, height: 10 * row, label: 'inside' })
  })

  it('stays about one person when it is one person among 400', () => {
    const { box: opening } = box([199, 0, 1, 200], 2)
    expect(opening).toEqual({ y: 200, height: 6, label: 'below' })
    // In a narrow column the number goes on top.
    expect(box([199, 0, 1, 200], 2, 12).box?.label).toBe('above')
  })

  it('is not drawn where nobody is waiting', () => {
    expect(box([6, 0, 10, 29], 1).box).toBeNull()
    expect(box([6, 0, 10, 29], -1).box).toBeNull()
  })
})

describe('a long course on a phone', () => {
  const modules = (lessons: number) => Array.from({ length: lessons }, (_, i) => `Module ${Math.floor(i / 7)}`)

  it('comes to an answer before the page has a width', () => {
    expect(measure(0, modules(55)).windows.length).toBeGreaterThan(0)
  })

  it('shows a window of lessons only when a column would be too thin for the opening', () => {
    const phone = measure(350, modules(55))
    expect(phone.shapeInWindows).toBe(true)
    expect(phone.windows[0]).toEqual({ from: 0, to: 7 })
    expect(phone.pitch).toBeGreaterThanOrEqual(25)
    expect(phone.windows[phone.windows.length - 1].to).toBe(55)

    for (const [width, lessons] of [[350, 8], [350, 13], [350, 24], [792, 55], [1152, 55]]) {
      const size = measure(width, modules(lessons))
      expect([width, lessons, size.shapeInWindows]).toEqual([width, lessons, false])
      expect(size.pitch * lessons).toBeLessThanOrEqual(width)
    }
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
    store.need('register')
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
      store.need('register')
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
    store.need('register')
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

  it('never leaves the Courses page waiting for a register', async () => {
    // As reproduced in review: Courses opened while the first register loads,
    // which then fails.
    const slow = slowServer()
    const store = createHomeStore({ request: slow.request, storage: () => null })
    store.start('mariam')
    store.need('register')
    store.need('list')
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

  it('does not count somebody else’s answer a second time, but asks', async () => {
    const deps = server()
    const store = await signIn(deps)
    store.recount()
    expect(store.getSnapshot()).toMatchObject({ questions: 2, selected: { questions: 2 } })
    // Home may be on screen by now: its register is read again, not only the list.
    deps.on.register = () => reply(200, { ...homeFor('c1'), questions: 0, selected: { ...registerOf('c1'), questions: 0 } })
    store.recount()
    await settle()
    expect(store.getSnapshot()).toMatchObject({ questions: 0, selected: { questions: 0 } })
  })

  it('does not let counts from before an answer undo it', async () => {
    const { store, answer } = await openBoth()
    store.reload('register')
    store.answered('c2')
    await answer('c2', reply(200, homeFor('c2')))
    expect(store.getSnapshot().questions).toBe(1)
    await answer('c2', reply(200, { ...homeFor('c2'), questions: 1 }))
    expect(store.getSnapshot().questions).toBe(1)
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
