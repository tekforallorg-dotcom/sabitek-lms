import { isRetrying, mostRetried } from './states'
import type { HomeCourse, HomeLearner, HomeSelected } from './types'

/**
 * The teacher's home page in everyday words: the one thing to do next, and how
 * each learner is doing. Written for somebody who seldom uses a computer: no
 * percentages, no terms of ours, one button.
 */

/** What the button does. `retry`: what is known is not enough to say anything. */
export type LeadAction = 'create' | 'questions' | 'pupils' | 'course' | 'share' | 'retry'

export interface Lead {
  title: string
  support: string
  button: string
  action: LeadAction
  /** The course it is about, where the button opens or shares one. */
  course: HomeCourse | null
  /** The learners it is about. */
  people: HomeLearner[]
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const named = (course: HomeCourse) => `“${course.title}”`
const LEARNERS = { one: 'learner', many: 'learners' }

/**
 * The first of these that is true: no course, questions waiting, learners who
 * need help, a draft, a course nobody has joined, nothing waiting.
 *
 * Questions, drafts and courses without learners are looked for in all of their
 * courses; who needs help is known for the course on screen only, and the words
 * say which one that is. "Up to date" is said only when everything it rests on
 * has been read: `waiting` is null when the questions could not be counted, and
 * `doubt` says that the figures may be old, or that an answer may not be saved.
 *
 * Null when the learners are not there yet and nothing comes before them.
 */
export function plainLead({
  courses,
  selected,
  waiting,
  doubt = null,
}: {
  courses: HomeCourse[]
  selected: HomeSelected | null
  waiting: number | null
  doubt?: 'old' | 'answer' | null
}): Lead | null {
  const lead = (over: Omit<Lead, 'course' | 'people'> & Partial<Lead>): Lead => ({ course: null, people: [], ...over })
  if (courses.length === 0) {
    return lead({
      title: 'Create your first course.',
      support: 'Give it a name, then add your lessons one at a time. Nobody sees it until you publish it.',
      button: 'Create a course',
      action: 'create',
    })
  }
  const words = selected?.words ?? LEARNERS

  // The figure over all courses has this one in it, and can be the newer of the two.
  const questions = waiting ?? selected?.questions ?? 0
  if (questions > 0) {
    const from = courses.length === 1 ? courses[0] : selected?.questions === questions ? selected.course : null
    return lead({
      title: questions === 1 ? '1 question is waiting for your answer.' : `${questions} questions are waiting for your answer.`,
      support: from ? `Asked in ${named(from)}.` : `Your ${words.many} asked while doing their lessons.`,
      button: questions === 1 ? 'Answer the question' : 'Answer questions',
      action: 'questions',
      // Without the figure over all courses, the page opens on the one that is known.
      course: waiting === null ? (selected?.course ?? null) : null,
    })
  }

  if (!selected) return null
  const { lessons, learners } = selected
  // Counted from what was read, whatever the list says.
  const course = { ...selected.course, lessons: lessons.length, learners: learners.length }
  const everybody = count(learners.length, words.one, words.many)

  if (lessons.length === 0 && learners.length > 0) {
    return lead({
      title: `${named(course)} has no lessons yet.`,
      support: `${everybody} ${learners.length === 1 ? 'has' : 'have'} joined it.`,
      button: 'Add a lesson',
      action: 'course',
      course,
    })
  }

  const most = mostRetried(learners)
  if (most) {
    // The same people the list below calls "Need help", so the numbers agree. Those of this lesson first.
    const here = (learner: HomeLearner) => learner.next === most.lesson
    const stuck = learners.filter(isRetrying)
    const people = [...stuck.filter(here), ...stuck.filter((learner) => !here(learner))]
    const more = people.length - most.learners
    return lead({
      title: `${count(most.learners, words.one, words.many)} ${most.learners === 1 ? 'needs' : 'need'} help with lesson ${most.lesson + 1}.`,
      support: `They have not passed the quiz in “${lessons[most.lesson].title}” yet. ${
        more > 0 ? `${more} more ${more === 1 ? 'needs' : 'need'} help with another lesson of ${named(course)}.` : `It is part of ${named(course)}.`
      }`,
      button: 'See who needs help',
      action: 'pupils',
      people,
    })
  }

  // The one on screen before the others, then the newest.
  const first = (wanted: (one: HomeCourse) => boolean) =>
    [course, ...courses.filter((one) => one.id !== course.id).sort(newestFirst)].find(wanted)

  const draft = first((one) => one.status === 'draft')
  if (draft) {
    return lead({
      title: `${named(draft)} is still a draft.`,
      support:
        draft.lessons === 0
          ? 'It has no lessons yet.'
          : `${draft.lessons === null ? '' : `It has ${count(draft.lessons, 'lesson', 'lessons')}. `}Publish it when you are ready.`,
      button: 'Continue editing',
      action: 'course',
      course: draft,
    })
  }

  const ready = first((one) => one.status === 'published' && one.learners === 0)
  if (ready) {
    if (ready.lessons === 0) {
      return lead({ title: `${named(ready)} has no lessons yet.`, support: 'Nobody has joined it.', button: 'Add a lesson', action: 'course', course: ready })
    }
    return ready.school
      ? lead({
          title: `${named(ready)} is ready.`,
          support: `Nobody has joined yet. Ask your organisation how your ${words.many} will join it.`,
          button: 'Open the course',
          action: 'course',
          course: ready,
        })
      : lead({
          title: `${named(ready)} is ready to share.`,
          support: `Nobody has joined yet. Send the link to your ${words.many}, and you will see here how they are doing.`,
          button: 'Copy course link',
          action: 'share',
          course: ready,
        })
  }

  if (doubt === 'answer') {
    return lead({
      title: 'We are still checking an answer you sent.',
      support: 'It may not have been saved. We will look again in a moment.',
      button: 'Check again',
      action: 'retry',
    })
  }
  if (doubt || waiting === null) {
    return lead({
      title: 'We could not check everything just now.',
      support: doubt
        ? 'What you see here may be out of date. Check your internet connection, then try again.'
        : 'We could not count the questions waiting for you.',
      button: 'Try again',
      action: 'retry',
    })
  }

  // Who needs help on another course is not known here, so it is not spoken for.
  const others = courses.some((one) => one.id !== course.id && one.learners !== 0)
  const title = others ? 'You’re up to date with this course.' : 'You’re up to date.'
  const elsewhere = others ? ' Choose another course below to check it.' : ''
  if (learners.length === 0) {
    return lead({ title, support: `Nobody has joined ${named(course)}.${elsewhere}`, button: 'Open the course', action: 'course', course })
  }
  const alone = learners.length === 1
  // A lesson whose quiz came later has still been finished once.
  const moving = learners.filter((learner) => learner.quizOnly || learner.states.includes('d')).length
  return lead({
    title,
    support:
      (learners.every((learner) => learner.next < 0)
        ? `${alone ? `Your ${words.one} has` : `All ${everybody} have`} finished ${named(course)}.`
        : moving === 0
          ? `${everybody} ${alone ? 'has' : 'have'} joined ${named(course)}. No lesson is finished yet.`
          : alone
            ? `Your ${words.one} on ${named(course)} has finished at least one lesson.`
            : `${moving === learners.length ? 'All' : `${moving} of`} ${everybody} on ${named(course)} ${moving === 1 ? 'has' : 'have'} finished at least one lesson.`) + elsewhere,
    button: `View ${alone ? words.one : words.many}`,
    action: 'pupils',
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

const newestFirst = (a: HomeCourse, b: HomeCourse) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')

/** Live courses first, the fullest first; then drafts, newest first; then the rest. */
export const inUseFirst = (courses: HomeCourse[]): HomeCourse[] =>
  [...courses].sort(
    (a, b) =>
      PLACE[a.status] - PLACE[b.status] ||
      (a.status === 'published' ? (b.learners ?? 0) - (a.learners ?? 0) : 0) ||
      newestFirst(a, b)
  )
