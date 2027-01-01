/**
 * The one thing to do next, in a sentence and a button: on a lesson, and on its
 * course. Words only. What is open, finished or locked is worked out by the
 * pages (lib/lesson-gating.ts) and by the server.
 */

export interface Step {
  act: 'play' | 'open' | 'quiz' | 'finish' | 'next' | 'blocking' | 'left' | 'certificate' | 'back'
  sentence: string
  support?: string
  button: string
}

export interface LessonNow {
  type: string | null | undefined
  /** It has a video or file that opens in the page, and nobody has opened it yet. */
  unopened: boolean
  finished: boolean
  hasQuiz: boolean
  /** Its quiz still has to be passed. */
  quizPending: boolean
  next: { title: string; locked: boolean } | null
  /** What keeps the next lesson closed, when it is not this one. */
  blocking: { title: string; quiz: boolean } | null
  /** The first lesson with something left to do, when this is the last one. */
  left: string | null
  /** Lessons that are done and whose quiz is not passed: added later, by an instructor. */
  quizzesLeft: number
  /** A text lesson nobody has written yet. */
  empty?: boolean
  done: number
  total: number
  courseFinished: boolean
}

const isVideo = (type: LessonNow['type']) => type === 'youtube' || type === 'video'

export function lessonStep(now: LessonNow): Step {
  if (!now.finished && now.unopened) {
    if (isVideo(now.type)) return { act: 'play', sentence: 'Watch the video to begin this lesson.', button: 'Play video' }
    const what = now.type === 'pdf' ? 'the PDF' : 'the slides'
    return { act: 'open', sentence: `Open ${what} to begin this lesson.`, button: `Open ${what}` }
  }
  if (now.quizPending) {
    const why = !now.finished ? 'finish the lesson' : now.next ? 'open the next lesson' : 'finish the course'
    return { act: 'quiz', sentence: `Pass this quiz to ${why}.`, button: 'Take the quiz' }
  }
  if (!now.finished) {
    const button = 'Mark as finished'
    if (now.empty) return { act: 'finish', sentence: 'You can go on for now.', button }
    if (now.type !== 'quiz') return { act: 'finish', sentence: `Finished ${isVideo(now.type) ? 'watching' : 'reading'} this lesson?`, button }
    return now.hasQuiz
      ? { act: 'finish', sentence: 'You passed this quiz.', support: 'It is not marked as finished yet.', button }
      : { act: 'finish', sentence: 'This quiz has no questions yet.', support: 'Your instructor is still preparing it. You can mark it as finished and carry on.', button }
  }
  if (now.next && !now.next.locked) return { act: 'next', sentence: 'You’ve finished this lesson.', support: `Next: ${now.next.title}`, button: 'Next lesson' }
  if (now.next && now.blocking) return { act: 'blocking', sentence: lockedSentence(now.blocking, 'the next lesson'), button: 'Go to that lesson' }
  // Before the certificate: a quiz added since is asked for there as well.
  if (now.left && now.done >= now.total) return { act: 'left', sentence: quizzesRemain(now.quizzesLeft), support: `Next: the quiz in “${now.left}”`, button: 'Continue learning' }
  if (now.courseFinished) return { act: 'certificate', sentence: `You’ve finished ${all(now.total)}.`, button: 'Get certificate' }
  if (now.left) return { act: 'left', sentence: `You’ve finished ${now.done} of ${now.total} lessons.`, support: `Next: ${now.left}`, button: 'Continue learning' }
  return { act: 'back', sentence: 'This is the last lesson.', button: 'Back to course' }
}

/** "Finish “Understanding data” to open this lesson." */
export function lockedSentence(blocking: { title: string; quiz: boolean } | null, opens = 'this lesson'): string {
  if (!blocking) return `Finish the lesson before it to open ${opens}.`
  return blocking.quiz ? `Pass the quiz in “${blocking.title}” to open ${opens}.` : `Finish “${blocking.title}” to open ${opens}.`
}

const all = (total: number) => (total === 1 ? 'the only lesson' : `all ${total} lessons`)
const quizzesRemain = (n: number) => `All lessons completed. ${n === 1 ? 'One quiz remains' : `${n} quizzes remain`}.`
const lessons = (n: number) => `${n} ${n === 1 ? 'lesson' : 'lessons'}`

export interface CourseNow {
  done: number
  total: number
  /** The lesson they go on with. */
  next: { title: string; onlyQuiz: boolean } | null
  /** Enrolled, or looking at a preview. */
  inside: boolean
  /**
   * What the server lets them do: `open`; `closed`, where it refuses; `unknown`,
   * for a stranger whose course may be theirs once they sign in.
   */
  access: 'open' | 'closed' | 'unknown'
  /** It is their own course, which they teach. */
  own?: boolean
  quizzesLeft: number
  /** Behind another course of the programme: its title, when it is known. */
  behind: { title: string | null } | null
  /** Through which programme and cohort it is paid for. */
  through: string | null
}

export interface CourseStep {
  act: 'course' | 'lesson' | 'certificate' | 'enroll' | 'sign-in' | 'own' | 'home'
  sentence: string
  support?: string
  button: string
  /** Where to ask is offered beside it. */
  help?: boolean
}

const HOME = { act: 'home', button: 'See your courses' } as const

export function courseStep(now: CourseNow): CourseStep {
  if (now.behind) {
    return now.behind.title
      ? { act: 'course', sentence: `Finish “${now.behind.title}” to open this course.`, button: 'Go to that course' }
      : { ...HOME, sentence: 'Finish the course before this one to open it.' }
  }
  if (now.access === 'unknown') return { act: 'sign-in', sentence: 'This is a paid course.', support: 'Sign in to see if it is open to you.', button: 'Sign in' }
  if (now.access === 'closed') {
    if (now.own) return { act: 'own', sentence: 'This is your own course.', button: 'See it as your learners do' }
    return now.inside
      ? { ...HOME, sentence: NOT_OPEN, support: WHOM_TO_ASK, help: true }
      : { ...HOME, sentence: 'This is a paid course.', support: 'You cannot pay for it here at the moment. If an organisation gives you this course, ask them to add you to their cohort.', help: true }
  }
  if (!now.inside) {
    return {
      act: 'enroll',
      sentence: now.total > 0 ? `This course has ${lessons(now.total)}.` : 'This course has no lessons yet.',
      support: now.through ? `You have this course through ${now.through}. There is nothing to pay.` : undefined,
      button: 'Enroll',
    }
  }
  if (now.total === 0) return { ...HOME, sentence: 'This course has no lessons yet.', support: 'They will be here when your instructor adds them.' }
  const title = now.next?.title
  if (now.next && now.done >= now.total) return { act: 'lesson', sentence: quizzesRemain(now.quizzesLeft), support: `Next: the quiz in “${title}”`, button: 'Continue learning' }
  if (now.done === 0) return { act: 'lesson', sentence: `This course has ${lessons(now.total)}.`, support: title && `First: ${title}`, button: 'Start learning' }
  if (now.next) {
    return {
      act: 'lesson',
      sentence: `You’ve finished ${now.done} of ${now.total} lessons.`,
      support: now.next.onlyQuiz ? `Next: the quiz in “${title}”` : `Next: ${title}`,
      button: 'Continue learning',
    }
  }
  return { act: 'certificate', sentence: `You’ve finished ${all(now.total)}.`, button: 'Get certificate' }
}

/** Enrolled once, and the server does not let them go on: why, it does not say. */
export const NOT_OPEN = 'This course is not open to you at the moment.'
export const WHOM_TO_ASK = 'What you have finished is kept. Ask the organisation that gave you the course, or get help from us.'

/** How many right answers pass, by the server's own sum (app/api/quizzes/grade). */
export function neededToPass(total: number, passPercentage: number): number {
  for (let right = 0; right < total; right++) if (Math.round((right / total) * 100) >= passPercentage) return right
  return total
}

/** "5 questions. You need 4 right to pass. About 10 minutes. You have tried once." */
export function quizFacts({ questions, pass_percentage, time_limit }: { questions: unknown[]; pass_percentage: number; time_limit?: number | null }, attempts = 0): string {
  const total = questions.length
  return [
    `${total} ${total === 1 ? 'question' : 'questions'}.`,
    `You need ${neededToPass(total, pass_percentage)} right to pass.`,
    // Nothing ends the quiz when the time is up, so it is not called a limit.
    time_limit ? `About ${time_limit} ${time_limit === 1 ? 'minute' : 'minutes'}.` : '',
    attempts > 0 ? `You have tried ${attempts === 1 ? 'once' : attempts === 2 ? 'twice' : `${attempts} times`}.` : '',
  ].filter(Boolean).join(' ')
}

/** "You got 3 of 5 right. You need 4 to pass." */
export function resultSentence({ passed, correctAnswers, totalQuestions }: { passed: boolean; correctAnswers: number; totalQuestions: number }, passPercentage: number): string {
  if (passed) return `You passed with ${correctAnswers} of ${totalQuestions} right.`
  const needed = neededToPass(totalQuestions, passPercentage)
  // The instructor changed the pass mark since this page was opened: the server's word counts.
  return `You got ${correctAnswers} of ${totalQuestions} right. ${correctAnswers < needed ? `You need ${needed} to pass.` : 'That is not enough to pass.'}`
}

export const missingAnswer = (index: number) => `Question ${index + 1} still needs an answer.`
