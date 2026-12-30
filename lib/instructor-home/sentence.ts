import { surveyCourse, type RegisterFilter } from './states'
import type { HomeSelected, InstructorHome } from './types'

/**
 * The one sentence at the top of the instructor's home page, and what the red
 * button beside it does.
 *
 * The first of these that is true wins:
 *   1. learners have asked questions nobody has answered
 *   2. learners are waiting at a lesson. The sentence is about the lesson with
 *      the most of them, always: if some there need another try at the quiz it
 *      says so, and if not it says how many are there. Somebody retrying
 *      elsewhere is amber in the register and is not the headline.
 *   3. everyone has finished
 *   4. nobody has joined
 *   5. there is no course at all
 *
 * The course link is offered only while the course is published: to anybody
 * new it is a page that does not exist otherwise.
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

export function homeSentence(selected: InstructorHome['selected']): HomeSentence {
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

/** Sharing for a published course; the true reason and the builder for any other. */
function unshared(course: HomeSelected['course'], many: string): Pick<HomeSentence, 'support' | 'button' | 'action'> {
  const open = { button: 'Open the course', action: { kind: 'write' } as const }
  switch (course.status) {
    case 'published':
      return {
        support: `Send the link to bring in ${many}. Their progress is drawn here lesson by lesson.`,
        button: 'Copy the course link',
        action: { kind: 'share' },
      }
    case 'draft':
      return { support: `It is still a draft, so new ${many} cannot find it.`, ...open }
    case 'unpublished':
      return { support: `New ${many} cannot find it until you publish it again.`, ...open }
    case 'archived':
      return { support: `New ${many} cannot find it while it is archived.`, ...open }
  }
}

function courseSentence({ course, words, lessons, learners, questions }: HomeSelected): HomeSentence {
  const people = (n: number) => plural(n, words.one, words.many)
  const survey = surveyCourse(learners, lessons.length)
  const waiting = survey.retry.map((n, i) => n + survey.ready[i])
  const lesson = largest(waiting)

  if (questions > 0) {
    return {
      sentence:
        questions === 1
          ? `1 question from a ${words.one} is waiting for an answer.`
          : `${questions} questions from ${words.many} are waiting for an answer.`,
      support: `Your answer is shown to every ${words.one} in the lesson.`,
      button: questions === 1 ? 'Answer the question' : 'Answer questions',
      action: { kind: 'questions' },
      lesson,
    }
  }

  if (lesson >= 0) {
    const { title, passMark } = lessons[lesson]
    const retry = survey.retry[lesson]
    const n = retry || waiting[lesson]
    return {
      sentence: retry
        ? `${people(n)} ${n === 1 ? 'needs' : 'need'} another try at lesson ${lesson + 1}.`
        : `${people(n)} ${n === 1 ? 'is' : 'are'} on lesson ${lesson + 1}.`,
      support: passMark === null ? title : `${title} · Pass mark ${passMark}%`,
      button: `See ${people(n)}`,
      action: { kind: 'filter', filter: retry ? 'retry' : 'waiting', lesson },
      lesson,
    }
  }

  if (learners.length > 0 && lessons.length > 0) {
    return {
      sentence:
        learners.length === 1
          ? `Your only ${words.one} has finished this course.`
          : `All ${learners.length} ${words.many} have finished this course.`,
      ...unshared(course, words.many),
      lesson: -1,
    }
  }

  if (lessons.length > 0 && course.status !== 'draft') {
    const sentence = {
      published: 'No one has joined yet.',
      unpublished: `${course.title} is not published.`,
      archived: `${course.title} is archived.`,
    }[course.status]
    return { sentence, ...unshared(course, words.many), lesson: -1 }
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
