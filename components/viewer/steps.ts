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
  /** The first lesson that is not done, when this is the last one. */
  left: string | null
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
    if (now.type !== 'quiz') return { act: 'finish', sentence: `Finished ${isVideo(now.type) ? 'watching' : 'reading'} this lesson?`, button }
    return now.hasQuiz
      ? { act: 'finish', sentence: 'You passed this quiz.', support: 'It is not marked as finished yet.', button }
      : { act: 'finish', sentence: 'This quiz has no questions yet.', support: 'Your instructor is still preparing it. You can mark it as finished and carry on.', button }
  }
  if (now.next && !now.next.locked) return { act: 'next', sentence: 'You’ve finished this lesson.', support: `Next: ${now.next.title}`, button: 'Next lesson' }
  if (now.next && now.blocking) return { act: 'blocking', sentence: lockedSentence(now.blocking, 'the next lesson'), button: 'Go to that lesson' }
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
const lessons = (n: number) => `${n} ${n === 1 ? 'lesson' : 'lessons'}`

export interface CourseNow {
  done: number
  total: number
  /** The lesson they go on with. */
  next: { title: string; onlyQuiz: boolean } | null
  /** Enrolled, or looking at a preview. */
  inside: boolean
  /** Behind another course of the programme: its title, when it is known. */
  behind: { title: string | null } | null
  /** Through which programme and cohort it is paid for. */
  through: string | null
}

export function courseStep(now: CourseNow): Omit<Step, 'act' | 'button'> & { act: 'course' | 'lesson' | 'certificate' | 'enroll' | null; button: string | null } {
  if (now.behind) {
    return now.behind.title
      ? { act: 'course', sentence: `Finish “${now.behind.title}” to open this course.`, button: 'Go to that course' }
      : { act: null, sentence: 'Finish the course before this one to open it.', button: null }
  }
  if (!now.inside) {
    return {
      act: 'enroll',
      sentence: now.total > 0 ? `This course has ${lessons(now.total)}.` : 'This course has no lessons yet.',
      support: now.through ? `You have this course through ${now.through}. There is nothing to pay.` : undefined,
      button: 'Enroll',
    }
  }
  if (now.total === 0) return { act: null, sentence: 'This course has no lessons yet.', support: 'They will be here when your instructor adds them.', button: null }
  const title = now.next?.title
  if (now.done === 0) return { act: 'lesson', sentence: `This course has ${lessons(now.total)}.`, support: title && `First: ${title}`, button: 'Start learning' }
  if (now.next) {
    return {
      act: 'lesson',
      sentence: now.done < now.total ? `You’ve finished ${now.done} of ${now.total} lessons.` : `You’ve finished ${all(now.total)}.`,
      support: !now.next.onlyQuiz ? `Next: ${title}` : now.done < now.total ? `Next: the quiz in ${title}` : `Pass the quiz in “${title}” to get your certificate.`,
      button: 'Continue learning',
    }
  }
  return { act: 'certificate', sentence: `You’ve finished ${all(now.total)}.`, button: 'Get certificate' }
}

/** How many right answers pass, by the server's own sum (app/api/quizzes/grade). */
export function neededToPass(total: number, passPercentage: number): number {
  for (let right = 0; right < total; right++) if (Math.round((right / total) * 100) >= passPercentage) return right
  return total
}

/** "5 questions. You need 4 right to pass. Time limit: 10 minutes. You have tried once." */
export function quizFacts({ questions, pass_percentage, time_limit }: { questions: unknown[]; pass_percentage: number; time_limit?: number | null }, attempts = 0): string {
  const total = questions.length
  return [
    `${total} ${total === 1 ? 'question' : 'questions'}.`,
    `You need ${neededToPass(total, pass_percentage)} right to pass.`,
    time_limit ? `Time limit: ${time_limit} ${time_limit === 1 ? 'minute' : 'minutes'}.` : '',
    attempts > 0 ? `You have tried ${attempts === 1 ? 'once' : attempts === 2 ? 'twice' : `${attempts} times`}.` : '',
  ].filter(Boolean).join(' ')
}

/** "You got 3 of 5 right. You need 4 to pass." */
export function resultSentence({ passed, correctAnswers, totalQuestions }: { passed: boolean; correctAnswers: number; totalQuestions: number }, passPercentage: number): string {
  return passed
    ? `You passed with ${correctAnswers} of ${totalQuestions} right.`
    : `You got ${correctAnswers} of ${totalQuestions} right. You need ${neededToPass(totalQuestions, passPercentage)} to pass.`
}

export const missingAnswer = (index: number) => `Question ${index + 1} still needs an answer.`
