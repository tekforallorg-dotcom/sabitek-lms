import { surveyClass, type RegisterFilter } from './states'
import type { HomeSelected, InstructorHome } from './types'

/**
 * The one sentence at the top of the instructor's home page, and what the red
 * button beside it does.
 *
 * The first of these that is true wins:
 *   1. learners have asked questions nobody has answered
 *   2. learners have tried a quiz and not passed it yet
 *   3. learners are waiting at a lesson (the one with the most of them)
 *   4. everyone has finished
 *   5. the course is published and nobody has joined
 *   6. the course is still being written
 *   7. there is no course at all
 */

export type HomeAction =
  | { kind: 'filter'; filter: RegisterFilter; lesson: number }
  | { kind: 'questions' }
  | { kind: 'write' }
  | { kind: 'share' }
  | { kind: 'create' }

export interface HomeSentence {
  sentence: string
  support: string
  button: string
  action: HomeAction
  /** The lesson the red opening sits on, or -1 when no lesson is waiting. */
  lesson: number
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Index of the largest value; the earliest on a tie; -1 when all are zero. */
function largest(values: number[]): number {
  let best = -1
  values.forEach((value, i) => {
    if (value > 0 && (best < 0 || value > values[best])) best = i
  })
  return best
}

export function homeSentence(home: Pick<InstructorHome, 'courses' | 'selected'>): HomeSentence {
  const { selected } = home
  if (!selected) {
    return {
      sentence: 'Create your first course.',
      support: 'Give it a name, then add lessons one at a time. Nobody sees it until you publish.',
      button: 'Create a course',
      action: { kind: 'create' },
      lesson: -1,
    }
  }
  return courseSentence(selected)
}

function courseSentence({ course, words, lessons, learners, questions }: HomeSelected): HomeSentence {
  const people = (n: number) => plural(n, words.one, words.many)
  const survey = surveyClass(learners, lessons.length)
  const waiting = survey.retry.map((n, i) => n + survey.ready[i])
  const crowded = largest(waiting)
  // The opening belongs where most learners wait. If somebody there needs
  // another try, the sentence is about that lesson too, so the two agree.
  const retryAt = crowded >= 0 && survey.retry[crowded] > 0 ? crowded : largest(survey.retry)
  const about = (i: number) => {
    const { title, passMark } = lessons[i]
    return passMark === null ? title : `${title} · Pass mark ${passMark}%`
  }

  if (questions > 0) {
    return {
      sentence:
        questions === 1
          ? `1 question from a ${words.one} is waiting for an answer.`
          : `${questions} questions from ${words.many} are waiting for an answer.`,
      support: `Your answer is shown to every ${words.one} in the lesson.`,
      button: questions === 1 ? 'Answer the question' : 'Answer questions',
      action: { kind: 'questions' },
      lesson: retryAt >= 0 ? retryAt : crowded,
    }
  }

  if (retryAt >= 0) {
    const n = survey.retry[retryAt]
    return {
      sentence: `${people(n)} ${n === 1 ? 'needs' : 'need'} another try at lesson ${retryAt + 1}.`,
      support: about(retryAt),
      button: `See ${people(n)}`,
      action: { kind: 'filter', filter: 'retry', lesson: retryAt },
      lesson: retryAt,
    }
  }

  if (crowded >= 0) {
    // No start is recorded, only completions, so the sentence does not claim
    // that somebody has or has not opened the lesson.
    const n = waiting[crowded]
    return {
      sentence:
        crowded === 0
          ? `${people(n)} ${n === 1 ? 'has' : 'have'} not finished lesson 1 yet.`
          : `${people(n)} ${n === 1 ? 'is' : 'are'} on lesson ${crowded + 1}.`,
      support: about(crowded),
      button: `See ${people(n)}`,
      action: { kind: 'filter', filter: 'waiting', lesson: crowded },
      lesson: crowded,
    }
  }

  if (learners.length > 0 && lessons.length > 0) {
    return {
      sentence:
        learners.length === 1
          ? `Your only ${words.one} has finished this course.`
          : `All ${learners.length} ${words.many} have finished this course.`,
      support: `Share the link to bring in more ${words.many}.`,
      button: 'Copy the course link',
      action: { kind: 'share' },
      lesson: -1,
    }
  }

  if (course.status === 'published' && lessons.length > 0) {
    return {
      sentence: 'No one has joined yet.',
      support: `Send the course link to your ${words.many}. Their progress is drawn here lesson by lesson.`,
      button: 'Copy the course link',
      action: { kind: 'share' },
      lesson: -1,
    }
  }

  if (course.status === 'archived') {
    return {
      sentence: `${course.title} is archived.`,
      support: `New ${words.many} cannot find it while it is archived.`,
      button: 'Open the course',
      action: { kind: 'write' },
      lesson: -1,
    }
  }

  return {
    sentence: `Finish writing ${course.title}.`,
    support:
      lessons.length === 0
        ? 'It has no lessons yet.'
        : `It has ${plural(lessons.length, 'lesson', 'lessons')} and is still a draft.`,
    button: lessons.length === 0 ? 'Add the first lesson' : 'Continue writing',
    action: { kind: 'write' },
    lesson: -1,
  }
}
