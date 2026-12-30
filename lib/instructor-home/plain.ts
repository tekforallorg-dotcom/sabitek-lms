import { isRetrying, mostRetried } from './states'
import type { HomeCourse, HomeLearner, HomeSelected } from './types'

/**
 * The teacher's home page in everyday words: the one thing to do next, and how
 * each learner is doing. Written for somebody who seldom uses a computer: no
 * percentages, no terms of ours, one button.
 */

export type LeadAction = 'questions' | 'pupils' | 'share' | 'course' | 'create'
export type LeadPicture = 'class' | 'done' | 'invite' | 'write'

export interface Lead {
  /** The course it is about, when the words do not name it. */
  course: string | null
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
  const lead = (over: Partial<Lead> & Pick<Lead, 'title' | 'support' | 'button' | 'action' | 'picture'>): Lead => ({
    course: null,
    people: [],
    ...over,
  })
  if (!selected) {
    return lead({
      title: 'Create your first course.',
      support: 'Give it a name, then add your lessons one at a time. Nobody sees it until you publish it.',
      button: 'Create a course',
      action: 'create',
      picture: 'write',
    })
  }
  const { course, words, lessons, learners } = selected
  const named = `“${course.title}”`
  const everybody = count(learners.length, words.one, words.many)
  const alone = learners.length === 1
  // At least this course's own: they may not be in the list of all of them.
  const questions = Math.max(waiting ?? 0, selected.questions)

  if (questions > 0) {
    return lead({
      title:
        questions === 1 ? '1 question is waiting for your answer.' : `${questions} questions are waiting for your answer.`,
      support: `Your ${words.many} asked while doing their lessons.`,
      button: questions === 1 ? 'Answer it' : 'Answer them',
      action: 'questions',
      picture: 'class',
    })
  }

  if (course.status === 'archived') {
    return lead({
      title: 'This course is archived.',
      support: `New ${words.many} cannot join ${named} while it is archived.`,
      button: 'Open the course',
      action: 'course',
      picture: 'write',
    })
  }

  if (lessons.length === 0) {
    return lead({
      title: 'Add your first lesson.',
      support: learners.length > 0 ? `${everybody} joined ${named}, but it has no lessons yet.` : `${named} has no lessons yet.`,
      button: 'Add a lesson',
      action: 'course',
      picture: 'write',
    })
  }

  // The same people the list below calls "Need help", so the numbers agree.
  const people = learners.filter(isRetrying)
  const most = mostRetried(learners)
  if (most) {
    const quiz = `the quiz in lesson ${most.lesson + 1}, “${lessons[most.lesson].title}”`
    return lead({
      course: course.title,
      title: `${count(people.length, words.one, words.many)} ${people.length === 1 ? 'needs' : 'need'} your help.`,
      support:
        most.learners < people.length
          ? `${most.learners} of them ${most.learners === 1 ? 'has' : 'have'} not passed ${quiz}.`
          : `${people.length === 1 ? `This ${words.one} has` : 'They have'} not passed ${quiz}.`,
      button: 'See who needs help',
      action: 'pupils',
      picture: 'class',
      people,
    })
  }

  if (course.status !== 'published') {
    return lead({
      title: learners.length > 0 ? 'This course is not published.' : 'Finish your course.',
      support:
        learners.length > 0
          ? `${everybody} joined ${named}. Nobody else can join until you publish it.`
          : `${named} has ${count(lessons.length, 'lesson', 'lessons')}. Publish it when you are ready.`,
      button: learners.length > 0 ? 'Open the course' : 'Carry on',
      action: 'course',
      picture: 'write',
    })
  }

  if (learners.length === 0) {
    return course.school
      ? lead({
          title: 'Your course is ready.',
          support: `Your ${words.many} join ${named} with their class link. Ask your school for it.`,
          button: 'Open the course',
          action: 'course',
          picture: 'invite',
        })
      : lead({
          title: `Your course is ready. Invite your ${words.many}.`,
          support: `Copy the link to ${named} and send it to them. You will see how they are doing here.`,
          button: 'Copy the link',
          action: 'share',
          picture: 'invite',
        })
  }

  const see = { button: alone ? `See your ${words.one}` : `See your ${words.many}`, action: 'pupils' as const }
  if (learners.every((learner) => learner.next < 0)) {
    return lead({
      title: alone ? `Your ${words.one} has finished. Well done!` : 'Everyone has finished. Well done!',
      support: `${everybody} completed ${named}.`,
      ...see,
      picture: 'done',
    })
  }

  // A lesson whose quiz came later has still been finished once.
  const moving = learners.filter((learner) => learner.quizOnly || learner.states.includes('d')).length
  return lead({
    course: course.title,
    title: moving === 0 ? `${everybody} ${alone ? 'has' : 'have'} joined.` : 'Nobody needs help with a quiz right now.',
    support:
      moving === 0
        ? 'No lesson is finished yet.'
        : alone
          ? `Your ${words.one} has finished at least one lesson.`
          : `${moving} of ${learners.length} ${words.many} ${moving === 1 ? 'has' : 'have'} finished at least one lesson.`,
    ...see,
    picture: 'class',
  })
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
  if (lessons === 0) return { standing: 'waiting', done, words: 'Joined' }
  if (learner.next < 0) return { standing: 'finished', done, words: 'Finished' }
  if (isRetrying(learner)) return { standing: 'help', done, words: `Needs help with lesson ${learner.next + 1}` }
  if (learner.quizOnly) return { standing: 'learning', done, words: `Quiz left in lesson ${learner.next + 1}` }
  // Reading a lesson is not recorded, only finishing it.
  if (done === 0) return { standing: 'waiting', done, words: 'No lesson finished yet' }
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
