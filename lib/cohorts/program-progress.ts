/**
 * The one rule for how far somebody is through a program, and whether they have
 * finished it. Reports, cohort pages, the learner's dashboard and the program
 * certificate all ask here. No database access, so it can be unit-tested.
 *
 *   A course is finished when every lesson in it is completed. (A lesson with a
 *   quiz can only be completed after passing it.)
 *   A program is finished when every REQUIRED course is finished. Optional
 *   courses, and courses with no lessons yet, are not waited for.
 *   With nothing to finish, nobody has finished.
 */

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

/** 0 to 100. 100 only when every lesson is completed, however long the course. */
export function courseProgress(course: ProgramCourse, completed: ReadonlySet<string>): number {
  const done = course.lessons.filter((id) => completed.has(id)).length
  if (done === course.lessons.length) return done > 0 ? 100 : 0
  return Math.min(99, Math.round((done / course.lessons.length) * 100))
}

export function programProgress(courses: ProgramCourse[], completed: ReadonlySet<string>): ProgramProgress {
  const needed = neededCourses(courses)
  // With nothing required, progress is still shown, over what there is.
  const counted = needed.length > 0 ? needed : courses.filter((c) => c.lessons.length > 0)
  const each = counted.map((course) => courseProgress(course, completed))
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
