import { isRetrying, surveyCourse } from './states'
import type { HomeCourse, HomeLearner, HomeSelected } from './types'

/**
 * The teacher's home page in everyday words: the one thing to do next, and how
 * each learner is doing. Written for somebody who seldom uses a computer: no
 * percentages, no terms of ours, one button.
 */

export type LeadAction = 'questions' | 'pupils' | 'share' | 'course' | 'create'
export type LeadPicture = 'class' | 'done' | 'invite' | 'write'

export interface Lead {
  title: string
  support: string
  button: string
  action: LeadAction
  picture: LeadPicture
  /** The learners it is about. */
  people: HomeLearner[]
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** `waiting`: unanswered questions in all their courses, or null when that is not known. */
export function plainLead(selected: HomeSelected | null, waiting: number | null = null): Lead {
  if (!selected) {
    return {
      title: 'Create your first course.',
      support: 'Give it a name, then add your lessons one at a time. Nobody sees it until you publish it.',
      button: 'Create a course',
      action: 'create',
      picture: 'write',
      people: [],
    }
  }
  const { course, words, lessons, learners } = selected
  // At least this course's own: they may not be in the list of all of them.
  const questions = Math.max(waiting ?? 0, selected.questions)

  if (questions > 0) {
    return {
      title:
        questions === 1
          ? `1 question is waiting for your answer.`
          : `${questions} questions are waiting for your answer.`,
      support: `Your ${words.many} asked while doing their lessons.`,
      button: questions === 1 ? 'Answer it' : 'Answer them',
      action: 'questions',
      picture: 'class',
      people: [],
    }
  }

  if (course.status !== 'published' && learners.length === 0) {
    const none = lessons.length === 0
    if (course.status === 'draft') {
      return {
        title: none ? 'Add your first lesson.' : 'Finish your course.',
        support: none
          ? `“${course.title}” has a name, but no lessons yet.`
          : `“${course.title}” has ${count(lessons.length, 'lesson', 'lessons')}. Publish it when you are ready.`,
        button: none ? 'Add a lesson' : 'Carry on',
        action: 'course',
        picture: 'write',
        people: [],
      }
    }
    return {
      title: 'This course is closed.',
      support: `New ${words.many} cannot join “${course.title}” until you publish it again.`,
      button: 'Open the course',
      action: 'course',
      picture: 'write',
      people: [],
    }
  }

  if (learners.length === 0) {
    return {
      title: `Your course is ready. Invite your ${words.many}.`,
      support: `Copy the link and send it to them. You will see how they are doing here.`,
      button: 'Copy the link',
      action: 'share',
      picture: 'invite',
      people: [],
    }
  }

  if (lessons.length === 0) {
    return {
      title: 'Add your first lesson.',
      support: `${count(learners.length, words.one, words.many)} joined “${course.title}”, but it has no lessons yet.`,
      button: 'Add a lesson',
      action: 'course',
      picture: 'write',
      people: [],
    }
  }

  const survey = surveyCourse(learners, lessons.length)
  let stuckAt = -1
  survey.retry.forEach((n, i) => {
    if (n > 0 && (stuckAt < 0 || n > survey.retry[stuckAt])) stuckAt = i
  })
  if (stuckAt >= 0) {
    // The same people the list below calls "Need help", so the numbers agree.
    const people = learners.filter(isRetrying)
    const here = survey.retry[stuckAt]
    const quiz = `the quiz in lesson ${stuckAt + 1}, “${lessons[stuckAt].title}”`
    return {
      title: `${count(people.length, words.one, words.many)} ${people.length === 1 ? 'needs' : 'need'} your help.`,
      support:
        here < people.length
          ? `${here} of them ${here === 1 ? 'has' : 'have'} not passed ${quiz}.`
          : `${people.length === 1 ? `This ${words.one} has` : 'They have'} not passed ${quiz}.`,
      button: 'See who needs help',
      action: 'pupils',
      picture: 'class',
      people,
    }
  }

  if (survey.finished === learners.length) {
    return {
      title: learners.length === 1 ? `Your ${words.one} has finished. Well done!` : 'Everyone has finished. Well done!',
      support: `${count(learners.length, words.one, words.many)} completed “${course.title}”.`,
      button: `See your ${words.many}`,
      action: 'pupils',
      picture: 'done',
      people: [],
    }
  }

  const started = learners.filter((learner) => learner.states.includes('d')).length
  return {
    title: started === 0 ? `Your ${words.many} have joined.` : 'Nobody is stuck. Your class is moving.',
    support:
      started === 0
        ? 'They have not finished a lesson yet. Remind them to open lesson 1.'
        : `${started} of ${learners.length} ${learners.length === 1 ? words.one : words.many} have finished at least one lesson.`,
    button: `See your ${words.many}`,
    action: 'pupils',
    picture: 'class',
    people: [],
  }
}

export type Standing = 'help' | 'finished' | 'learning' | 'waiting'

export interface PlainLearner {
  standing: Standing
  /** Lessons done. */
  done: number
  /** How they are doing, in a few words. */
  words: string
}

export function plainLearner(learner: HomeLearner, lessons: number): PlainLearner {
  const done = [...learner.states].filter((state) => state === 'd').length
  if (lessons > 0 && learner.next < 0) return { standing: 'finished', done, words: 'Finished' }
  if (isRetrying(learner)) return { standing: 'help', done, words: `Needs help with lesson ${learner.next + 1}` }
  if (done === 0 && !learner.quizOnly) return { standing: 'waiting', done, words: 'Not started yet' }
  return { standing: 'learning', done, words: `On lesson ${learner.next + 1}` }
}

/** Two letters for the round picture. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/)
  const letters = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts
  return letters.map((part) => Array.from(part.normalize('NFC'))[0] ?? '').join('').toUpperCase()
}

/** Good morning, afternoon or evening. */
export const greeting = (hour: number) => (hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening')

const PLACE: Record<HomeCourse['status'], number> = { published: 0, draft: 1, unpublished: 2, archived: 3 }

/** Live courses first, the fullest first; then drafts, newest first; then the rest. */
export const inUseFirst = (courses: HomeCourse[]): HomeCourse[] =>
  [...courses].sort(
    (a, b) =>
      PLACE[a.status] - PLACE[b.status] ||
      (a.status === 'published' ? (b.learners ?? 0) - (a.learners ?? 0) : 0) ||
      (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
  )
