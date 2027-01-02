import { describe, expect, it } from 'vitest'
import { chancesFinding, finishers, joining, lessonFinding, questionFinding, quizToOpen, standing } from '@/lib/instructor-home/results'
import type { QuizResult, ResultsLearner } from '@/lib/instructor-home/types'

/** What the course results page says about its figures. */
const words = { one: 'learner', many: 'learners' }
const NOW = Date.parse('2026-12-31T12:00:00Z')
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString()
const learners = (...groups: [number, string][]): ResultsLearner[] =>
  groups.flatMap(([n, states], g) =>
    Array.from({ length: n }, (_, i) => ({ id: `${g}-${i}`, name: `P${g}${i}`, states, next: states.search(/[^d]/), quizOnly: false, joinedAt: daysAgo(40), lastFinished: states.includes('d') ? daysAgo(20) : null }))
  )
const course = (people: ResultsLearner[]) => ({
  words,
  learners: people,
  lessons: Array.from({ length: people[0]?.states.length ?? 3 }, (_, i) => ({ id: `l${i}`, title: `T${i}` })),
})
const quiz = (over: Partial<QuizResult> = {}): QuizResult => ({
  lesson: { id: 'l1', title: 'Halves', number: 1 }, tried: 32, passedFirst: 20, passed: 27, changedAt: '2026-01-01T00:00:00Z', before: 0, usable: 32, questions: [], ...over,
})
const question = (number: number, missed: number, answered = 32) => ({ number, text: `Q${number}`, answered, missed: Array.from({ length: missed }, (_, i) => `p${i}`) })

describe('lesson by lesson', () => {
  it('names the lesson that fewest went on to finish', () => {
    const people = learners([24, 'dddd'], [12, 'dddo'], [2, 'ddol'], [2, 'doll'])
    expect(finishers(4, people)).toEqual([40, 38, 36, 24])
    expect(lessonFinding(course(people))).toEqual({ says: '12 fewer learners finished lesson 4 than lesson 3.', lesson: 3 })
  })
  it('begins with those who joined', () =>
    expect(lessonFinding(course(learners([5, 'dd'], [4, 'ol'], [1, 'do'])))).toEqual({ says: '4 of 10 learners have not finished lesson 1 yet.', lesson: 0 }))
  it('says there is nothing yet, or that all is done, in words', () => {
    expect(lessonFinding(course([])).says).toBe('No learners have joined yet.')
    expect(lessonFinding(course(learners([6, 'oll']))).says).toBe('No lessons finished yet.')
    expect(lessonFinding(course(learners([6, 'ddd']))).says).toBe('All 6 learners have finished every lesson.')
  })
  it('concludes nothing about fewer than five people', () => {
    expect(lessonFinding(course(learners([1, 'dd'], [3, 'do'])))).toEqual({ says: '1 of 4 learners has finished every lesson.', lesson: null })
    expect(lessonFinding(course(learners([4, 'do'])))).toEqual({ says: 'Nobody has finished every lesson yet.', lesson: null })
  })
})

describe('the lines under the title', () => {
  it('count who finished, who has been about and who has been quiet', () => {
    const people = learners([2, 'dd'], [3, 'do'], [2, 'ol'])
    people[2].lastFinished = daysAgo(3)
    // Joined last week: not quiet yet.
    people[6].joinedAt = daysAgo(6)
    expect(standing(course(people), NOW)).toEqual([
      '7 learners have joined. 2 have finished the course.',
      '1 finished a lesson in the last seven days. 3 have not finished one for two weeks or more.',
    ])
  })
})

describe('when they joined', () => {
  it('counts each of twelve weeks, the one that ends today last', () => {
    const people = learners([10, 'do'])
    ;[0, 1, 6.9, 7.1, 20, 30, 40, 70, 83.9, 84.1].forEach((days, i) => (people[i].joinedAt = daysAgo(days)))
    const found = joining({ learners: people, words }, NOW)!
    expect(found.weeks.map((week) => week.n)).toEqual([1, 1, 0, 0, 0, 0, 1, 1, 0, 1, 1, 3])
    expect(found.weeks.at(-1)!.from.slice(0, 10)).toBe('2026-12-25')
    expect(found.says).toBe('5 learners joined in the last four weeks, and 2 in the four weeks before.')
  })
  it('says nothing about fewer than five, or when a date is missing', () => {
    expect(joining({ learners: learners([4, 'do']), words }, NOW)).toBeNull()
    const people = learners([6, 'do'])
    people[3].joinedAt = null
    expect(joining({ learners: people, words }, NOW)).toBeNull()
  })
})

describe('second chances', () => {
  it('says how many passed after trying again', () => {
    expect(chancesFinding(quiz(), words)).toEqual({ says: '7 more learners passed after trying again.', support: '32 learners have tried this quiz. 5 have not passed yet.' })
    expect(chancesFinding(quiz({ passed: 20 }), words).says).toBe('Nobody has passed by trying again yet.')
    expect(chancesFinding(quiz({ passed: 32, passedFirst: 32 }), words).says).toBe('Everybody passed the first time.')
    expect(chancesFinding(quiz({ tried: 0, passed: 0, passedFirst: 0 }), words)).toEqual({ says: 'Nobody has tried this quiz yet.', support: '' })
  })
})

describe('question check', () => {
  it('puts the question most missed first, each with its own number of answers', () => {
    const found = questionFinding(quiz({ questions: [question(1, 8), question(2, 0), question(3, 12), question(4, 8, 30)] }), words)
    expect(found.says).toBe('12 of 32 learners missed question 3.')
    expect(found.rows.map(({ number, answered }) => [number, answered])).toEqual([[3, 32], [1, 32], [4, 30]])
  })
  it('does not guess from too few, and says why there are few', () => {
    const few = questionFinding(quiz({ tried: 3, usable: 3, questions: [question(1, 3, 3)] }), words)
    expect(few).toEqual({ says: 'Not enough answers yet.', support: 'It needs first tries from 5 learners that we can read, and has 3.', rows: [] })
    const changed = questionFinding(quiz({ before: 32, usable: 0, questions: [question(1, 0, 0)] }), words)
    expect(changed.says).toBe('Not enough answers yet.')
    expect(changed.support).toContain('last changed')
    expect(changed.rows).toEqual([])
  })
  it('says so when nobody missed anything, and only with enough answers to go by', () => {
    expect(questionFinding(quiz({ questions: [question(1, 0)] }), words).says).toBe('Nobody missed a question on their first try.')
    // Thirty-two tried, and four of their answers can be read.
    expect(questionFinding(quiz({ usable: 4, questions: [question(1, 0, 4)] }), words)).toMatchObject({ says: 'Not enough answers yet.', rows: [] })
  })
})

describe('the quiz it opens on', () => {
  it('is where most have tried and not passed', () => {
    const [easy, hard, idle] = [quiz({ tried: 40, passed: 40 }), quiz({ tried: 30, passed: 20 }), quiz({ tried: 0, passed: 0 })]
    expect(quizToOpen([idle, easy, hard])).toBe(hard)
    expect(quizToOpen([idle, easy])).toBe(easy)
    expect(quizToOpen([])).toBeNull()
  })
})
