import type { LearnerFacts, LearnerProgram } from '@/adaptive/blocks/learner-facts.server'

export interface CourseRow {
  id: string
  title: string
  href: string
  lessons: number
  done: number
  started: boolean
  /** The course to finish first. `ready`: it is there to be finished. */
  behind: { title: string; ready: boolean } | null
  /** Taken down, or left behind with the cohort it came with. */
  closed: boolean
}
/** As they were given: each programme's courses in its order, then what they found themselves. */
export interface MyCourses {
  groups: { program: Omit<LearnerProgram, 'id'> | null; rows: CourseRow[] }[]
}

export async function load(facts: LearnerFacts): Promise<MyCourses> {
  const [courses, todays] = await Promise.all([facts.courses(), facts.today().catch(() => [])])
  // What a facilitator chose for today and is open is not called locked beside it.
  const open = new Set(todays.filter((one) => one.state !== 'locked').map((one) => one.course_id))
  const groups = new Map<string, MyCourses['groups'][number]>()
  for (const course of courses) {
    const row: CourseRow = {
      id: course.id, title: course.title, href: course.href, lessons: course.lessons, done: course.done, started: course.started,
      behind: course.behind && !open.has(course.id) ? { title: course.behind.title, ready: course.behind.ready } : null,
      closed: !course.open,
    }
    const { id = '', ...program } = course.program ?? {}
    const group = groups.get(id) ?? { program: course.program && (program as Omit<LearnerProgram, 'id'>), rows: [] }
    groups.set(id, { ...group, rows: [...group.rows, row] })
  }
  return { groups: [...groups.values()] }
}
