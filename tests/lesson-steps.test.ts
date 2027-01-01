import { describe, expect, it } from 'vitest'
import { courseStep, lessonStep, neededToPass, quizFacts, resultSentence, type CourseNow, type LessonNow } from '@/components/viewer/steps'

const lesson = (change: Partial<LessonNow>) => {
  const { act, sentence, support, button } = lessonStep({
    type: 'text', unopened: false, finished: false, hasQuiz: false, quizPending: false, next: { title: 'Two', locked: true }, blocking: null, left: null, done: 1, total: 3, courseFinished: false, quizzesLeft: 0, ...change,
  })
  return [act, sentence, button, support].filter(Boolean)
}
const course = (change: Partial<CourseNow>) => {
  const { act, sentence, button, support } = courseStep({ done: 0, total: 13, next: { title: 'One', onlyQuiz: false }, inside: true, access: 'open', quizzesLeft: 0, behind: null, through: null, ...change })
  return [act, sentence, button, support].filter(Boolean)
}

describe('how many right answers pass', () => {
  it('is the smallest number the server would pass', () => {
    const passes = (right: number, total: number, mark: number) => Math.round((right / total) * 100) >= mark
    for (let total = 1; total <= 40; total++)
      for (let mark = 1; mark <= 100; mark++) {
        const needed = neededToPass(total, mark)
        expect(passes(needed, total, mark)).toBe(true)
        if (needed > 0) expect(passes(needed - 1, total, mark)).toBe(false)
      }
  })
  it('in a line, with the time limit and the tries when there are any', () => {
    expect(quizFacts({ questions: [1], pass_percentage: 70 })).toBe('1 question. You need 1 right to pass.')
    expect(quizFacts({ questions: [1, 2, 3, 4, 5], pass_percentage: 70, time_limit: 10 }, 2)).toBe('5 questions. You need 4 right to pass. About 10 minutes. You have tried twice.')
  })
})

describe('after a lesson', () => {
  it('files are opened first, unless it is finished already', () => {
    expect(lesson({ type: 'pdf', unopened: true })).toEqual(['open', 'Open the PDF to begin this lesson.', 'Open the PDF'])
    expect(lesson({ type: 'pdf', unopened: true, finished: true, next: { title: 'Two', locked: false } })[0]).toBe('next')
  })
  it('a quiz added to a finished lesson comes before going on', () => {
    expect(lesson({ finished: true, quizPending: true })[1]).toBe('Pass this quiz to open the next lesson.')
    expect(lesson({ finished: true, quizPending: true, next: null, courseFinished: true })[1]).toBe('Pass this quiz to finish the course.')
  })
  it('a quiz lesson without questions can be passed over', () => {
    expect(lesson({ type: 'quiz' }).slice(0, 3)).toEqual(['finish', 'This quiz has no questions yet.', 'Mark as finished'])
  })
  it('the last lesson: what is left, the certificate, or back', () => {
    const last = { finished: true, next: null, done: 2 }
    expect(lesson({ ...last, left: 'One' })).toEqual(['left', 'You’ve finished 2 of 3 lessons.', 'Continue learning', 'Next: One'])
    expect(lesson({ ...last, courseFinished: true })).toEqual(['certificate', 'You’ve finished all 3 lessons.', 'Get certificate'])
    expect(lesson(last)[0]).toBe('back')
    // A quiz added since comes before the certificate, whatever else is said.
    expect(lesson({ ...last, done: 3, left: 'One', quizzesLeft: 1, courseFinished: true })).toEqual(['left', 'All lessons completed. One quiz remains.', 'Continue learning', 'Next: the quiz in “One”'])
  })
  it('a pass mark that was changed meanwhile never contradicts the verdict', () => {
    const marked = { passed: false, correctAnswers: 4, totalQuestions: 5 }
    expect(resultSentence(marked, 100)).toBe('You got 4 of 5 right. You need 5 to pass.')
    expect(resultSentence(marked, 70)).toBe('You got 4 of 5 right. That is not enough to pass.')
  })
})

describe('on the course page', () => {
  it('starts, goes on, and ends', () => {
    expect(course({})).toEqual(['lesson', 'This course has 13 lessons.', 'Start learning', 'First: One'])
    expect(course({ done: 4 })).toEqual(['lesson', 'You’ve finished 4 of 13 lessons.', 'Continue learning', 'Next: One'])
    expect(course({ done: 13, next: null })).toEqual(['certificate', 'You’ve finished all 13 lessons.', 'Get certificate'])
    expect(course({ done: 13, next: { title: 'One', onlyQuiz: true }, quizzesLeft: 1 })).toEqual(['lesson', 'All lessons completed. One quiz remains.', 'Continue learning', 'Next: the quiz in “One”'])
    expect(course({ done: 13, next: { title: 'One', onlyQuiz: true }, quizzesLeft: 3 })[1]).toBe('All lessons completed. 3 quizzes remain.')
  })
  it('a course without lessons offers no lesson and no certificate', () => {
    expect(course({ total: 0, next: null })).toEqual(['home', 'This course has no lessons yet.', 'See your courses', 'They will be here when your instructor adds them.'])
  })
  it('a sponsored place says who it is through', () => {
    expect(course({ inside: false, through: 'Science, SS 1A' })).toEqual(['enroll', 'This course has 13 lessons.', 'Enroll', 'You have this course through Science, SS 1A. There is nothing to pay.'])
  })
  it('offers nothing the server will refuse', () => {
    for (const inside of [true, false])
      for (const done of [0, 4, 13]) {
        const step = courseStep({ done, total: 13, next: { title: 'One', onlyQuiz: false }, inside, access: 'closed', quizzesLeft: 0, behind: null, through: null })
        expect([step.act, step.button, step.help]).toEqual(['home', 'See your courses', true])
      }
    expect(course({ inside: false, access: 'unknown' }).slice(0, 3)).toEqual(['sign-in', 'This is a paid course.', 'Sign in'])
    expect(course({ inside: false, access: 'closed', own: true })[0]).toBe('own')
  })
  it('always has a way on', () => {
    const states: Partial<CourseNow>[] = [{}, { total: 0, next: null }, { behind: { title: null } }, { behind: { title: 'A' } }, { inside: false }, { inside: false, total: 0 }, { access: 'closed' }, { access: 'unknown', inside: false }, { done: 13, next: null }]
    for (const state of states) expect(course(state)[0] && course(state)[2], JSON.stringify(state)).toBeTruthy()
  })
})
