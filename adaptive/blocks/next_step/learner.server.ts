import type { LearnerCourse, LearnerFacts } from '@/adaptive/blocks/learner-facts.server'
import { isRunning, type Learner } from '@/adaptive/learner.server'
import { catalogueScope } from '@/lib/access/catalogue'
import type { PupilToday } from '@/lib/cohorts/today'

/** What a button does: open a page, or ask the server to begin and say where to go. */
export type Go =
  | { to: string }
  /** Today's lesson, as their facilitator chose it: /api/learner/today. */
  | { today: string }
  /** A course of their cohort they are not enrolled in yet: /api/learner/start. */
  | { start: string }

interface Lesson {
  lesson: string
  course: string
  /** Lessons finished in that course, of how many. */
  done: number
  lessons: number
  minutes: number | null
  cover: string | null
  /** The lesson itself is done; its quiz is what is left. */
  quiz: boolean
  go: Go
}

/** What a learner does next. The sentence is made where it is shown, in the organisation's words. */
export type LearnerStep =
  | ({ kind: 'today'; cohort: string; over: boolean; then: { lesson: string; go: Go } | null } & Lesson)
  /** An earlier lesson comes before today's. `last`: when that one is done, today's opens. */
  | ({ kind: 'before_today'; today: string; last: boolean } & Lesson)
  /**
   * Today's lesson is locked, and not by anything they could do. `behind`: the
   * course that comes first and is not ready. `go`: something else they can go
   * on with; null: there is nothing but to look again.
   */
  | { kind: 'today_waits'; lesson: string; course: string; cover: string | null; behind: string | null; go: Go | null }
  | ({ kind: 'continue' } & Lesson)
  | ({ kind: 'start' } & Lesson)
  /** `one`: the page of the only course they finished. */
  | { kind: 'finished'; one: string | null }
  /** Everything that is open is done; this course comes next and is not ready. */
  | { kind: 'up_to_date'; waits: string; one: string | null }
  | { kind: 'no_courses'; cohort: string }
  | { kind: 'no_lessons'; name: string; cohort: boolean }
  /** In no cohort that is running, and nothing of theirs left to go on with. `soon`: theirs has not begun. */
  | { kind: 'not_running'; cohort: string; soon: boolean }
  | { kind: 'browse' }
  | { kind: 'asked'; cohort: string }
  | { kind: 'join' }

export interface LearnerNext {
  for: 'learner'
  step: LearnerStep
  /** With more than one cohort: what the others have today. */
  also: PupilToday[]
  /** In a cohort: today's lesson is looked for again while the page is open. */
  today: PupilToday[] | null
  /** Today's lesson could not be read: said, and not taken for none. */
  unsure: boolean
}

/** What the lead may offer: never what the server would refuse to start. */
const mayLearn = (course: LearnerCourse) => course.open && course.startable && !course.behind && course.next !== null

/** As resumeFor: the course they worked in last, then others they are in the middle of, then new ones in the order they were given. */
const inOrder = (courses: LearnerCourse[]): LearnerCourse[] => {
  const rank = ({ latest, started }: LearnerCourse) => (latest ? 0 : started ? 1 : 2)
  return [...courses].sort((a, b) => rank(a) - rank(b))
}

const goTo = (course: LearnerCourse): Go => (course.enrolled ? { to: course.next!.href } : { start: course.id })

const lessonOf = (course: LearnerCourse): Lesson => ({
  lesson: course.next!.title,
  course: course.title,
  done: course.done,
  lessons: course.lessons,
  minutes: course.next!.quiz ? null : course.next!.minutes,
  cover: course.cover,
  quiz: course.next!.quiz,
  go: goTo(course),
})

/** Started and not finished before done before locked: what they can do something about comes first. */
const WORTH = { open: 0, locked: 1, done: 2 } as const

export async function load(facts: LearnerFacts, learner: Learner): Promise<LearnerNext> {
  const [courses, todays] = await Promise.all([
    facts.courses(),
    facts.today().catch((error) => {
      console.error("[adaptive] today's lesson could not be read:", error)
      return null
    }),
  ])
  const sorted = [...(todays ?? [])].sort((a, b) => WORTH[a.state] - WORTH[b.state])
  const [first, ...also] = sorted
  return {
    for: 'learner',
    step: (first && (await stepToday(facts, courses, first))) ?? stepOtherwise(courses, learner),
    also,
    today: learner.places.length > 0 ? sorted : null,
    unsure: todays === null,
  }
}

async function stepToday(facts: LearnerFacts, courses: LearnerCourse[], today: PupilToday): Promise<LearnerStep> {
  const course = courses.find((one) => one.id === today.course_id)
  const lesson = {
    lesson: today.lesson_title,
    course: today.course_title,
    done: course?.done ?? 0,
    lessons: course?.lessons ?? 0,
    minutes: (await facts.lessonOf(today.course_id, today.lesson_id))?.duration_minutes || null,
    cover: course?.cover ?? null,
    quiz: false,
    go: { today: today.cohort_id },
  }
  const next = inOrder(courses).find((one) => mayLearn(one) && one.next!.href !== today.href)
  if (today.state === 'open') return { kind: 'today', cohort: today.cohort_name, over: false, then: null, ...lesson }
  if (today.state === 'done') {
    return { kind: 'today', cohort: today.cohort_name, over: true, then: next ? { lesson: next.next!.title, go: goTo(next) } : null, ...lesson }
  }
  // Locked. In its own course an earlier lesson or its quiz comes first; or a whole course does.
  if (course && mayLearn(course)) {
    return { kind: 'before_today', today: today.lesson_title, last: (await facts.before(course.id, today.lesson_id)) === 1, ...lessonOf(course) }
  }
  const earlier = course?.behind && courses.find((one) => one.id === course.behind!.id && mayLearn(one))
  if (earlier) return { kind: 'before_today', today: today.lesson_title, last: false, ...lessonOf(earlier) }
  return { kind: 'today_waits', lesson: today.lesson_title, course: today.course_title, cover: course?.cover ?? null, behind: course?.behind && !course.behind.ready ? course.behind.title : null, go: next ? goTo(next) : null }
}

function stepOtherwise(courses: LearnerCourse[], learner: Learner): LearnerStep {
  const next = inOrder(courses).find(mayLearn)
  if (next) return { kind: next.started ? 'continue' : 'start', ...lessonOf(next) }

  const theirs = courses.filter((one) => one.open)
  const finished = theirs.filter((one) => one.lessons > 0 && one.done === one.lessons)
  const waits = theirs.find((one) => one.behind && one.done < one.lessons)
  const one = finished.length === 1 ? finished[0].href : null
  if (finished.length > 0) return waits ? { kind: 'up_to_date', waits: waits.title, one } : { kind: 'finished', one }

  const place = learner.places[0]
  if (place) {
    if (!isRunning(place)) return { kind: 'not_running', cohort: place.cohort, soon: place.status === 'active' && place.cohortStatus === 'draft' }
    return theirs.length > 0 ? { kind: 'no_lessons', name: place.cohort, cohort: true } : { kind: 'no_courses', cohort: place.cohort }
  }
  if (learner.asked) return { kind: 'asked', cohort: learner.asked }
  if (theirs.length > 0) return { kind: 'no_lessons', name: theirs[0].title, cohort: false }
  // The library is empty for somebody who waits for a cohort (lib/access/catalogue.ts): they are not sent there.
  return catalogueScope({ isAdmin: false, role: learner.role, createdAt: learner.createdAt, staff: [], cohorts: 0 }).public ? { kind: 'browse' } : { kind: 'join' }
}
