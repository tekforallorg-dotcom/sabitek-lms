/**
 * The one rule for how far somebody is through a course or a program, and
 * whether they have finished it. Reports, cohort pages, the learner's dashboard
 * and both certificates ask here. No database access, so it can be unit-tested.
 *
 *   A course is finished when every lesson in it is completed and every quiz it
 *   has NOW is passed. A lesson with a quiz can only be completed after passing
 *   it, but a teacher can add a quiz to a lesson people have completed.
 *   A program is finished when every REQUIRED course is finished. Optional
 *   courses, and courses with no lessons yet, are not waited for.
 *   With nothing to finish, nobody has finished.
 */

/** What is left of these lessons: those not completed, and those completed whose quiz is not passed. */
export function leftToDo(
  lessons: string[],
  completed: ReadonlySet<string>,
  withQuiz: { has(lessonId: string): boolean },
  passed: { has(lessonId: string): boolean }
): { lessons: string[]; quizzes: string[] } {
  return {
    lessons: lessons.filter((id) => !completed.has(id)),
    quizzes: lessons.filter((id) => completed.has(id) && withQuiz.has(id) && !passed.has(id)),
  }
}

export interface ProgramCourse {
  id: string
  required: boolean
  /** The ids of its lessons. */
  lessons: string[]
}

export interface ProgramProgress {
  /** 0 to 100, over the courses that are needed. 100 only when they are all finished. */
  progress: number
  finished: boolean
  /** How many courses have to be finished, and how many are. */
  needed: number
  done: number
}

/** The courses that have to be finished. None: the program cannot be finished. */
export const neededCourses = (courses: ProgramCourse[]) => courses.filter((c) => c.required && c.lessons.length > 0)

/** 0 to 100. 100 only when nothing is left, however long the course. `finished`: the lessons with nothing left to do. */
export function courseProgress(course: ProgramCourse, finished: ReadonlySet<string>): number {
  const done = course.lessons.filter((id) => finished.has(id)).length
  if (done === course.lessons.length) return done > 0 ? 100 : 0
  return Math.min(99, Math.round((done / course.lessons.length) * 100))
}

export function programProgress(courses: ProgramCourse[], finished: ReadonlySet<string>): ProgramProgress {
  const needed = neededCourses(courses)
  // With nothing required, progress is still shown, over what there is.
  const counted = needed.length > 0 ? needed : courses.filter((c) => c.lessons.length > 0)
  const each = counted.map((course) => courseProgress(course, finished))
  const done = each.filter((percent) => percent === 100).length
  const average = each.length > 0 ? each.reduce((sum, percent) => sum + percent, 0) / each.length : 0
  return {
    progress: done === each.length ? Math.round(average) : Math.min(99, Math.round(average)),
    finished: needed.length > 0 && done === needed.length,
    needed: needed.length,
    done: needed.length > 0 ? done : 0,
  }
}

export function memberKey(cohortId: string, userId: string | null): string {
  return `${cohortId}:${userId ?? ''}`
}
