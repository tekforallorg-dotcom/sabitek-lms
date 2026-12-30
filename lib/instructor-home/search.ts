import type { HomeCourse, HomeSelected } from './types'

/**
 * Search over what the page has already loaded: this instructor's courses, and
 * the learners and lessons of the course that is open. Nothing is sent anywhere.
 */

export interface SearchResult {
  id: string
  label: string
  /** A quieter word after the label: a status, a module, a date. */
  note?: string
  href: string
  /** Open this course first. */
  course?: string
}

export interface SearchGroup {
  title: string
  results: SearchResult[]
}

const PER_GROUP = 6

/** Lower case without tone marks or dots, so "Ola" finds "Ọlá". */
export const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ɓ/g, 'b')
    .replace(/ɗ/g, 'd')
    .replace(/ƙ/g, 'k')

/** Every word typed must start a word in the text, in any order. */
export function matches(text: string, query: string): boolean {
  const hay = ` ${fold(text).replace(/[^\p{L}\p{N}]+/gu, ' ')}`
  return fold(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .every((word) => hay.includes(` ${word}`))
}

export const STATUS_WORDS: Record<HomeCourse['status'], string> = {
  draft: 'Draft',
  published: 'Published',
  unpublished: 'Not published',
  archived: 'Archived',
}

const created = (iso: string | null) =>
  iso
    ? `created ${new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
    : 'no date'

/** What tells two courses with the same name apart. Empty when the name is enough. */
export function courseNote(course: HomeCourse, all: HomeCourse[]): string {
  const sameName = all.filter((c) => c.title.trim() === course.title.trim())
  const parts: string[] = []
  if (course.status !== 'published') parts.push(STATUS_WORDS[course.status].toLowerCase())
  if (sameName.length > 1) parts.push(created(course.createdAt))
  return parts.join(', ')
}

/** A course as a list of courses writes it: its title, and what sets it apart if anything does. */
export function courseName(course: HomeCourse, all: HomeCourse[]): string {
  const note = courseNote(course, all)
  return note ? `${course.title} (${note})` : course.title
}

const ACTIONS: SearchResult[] = [
  { id: 'action-create', label: 'Create a course', href: '/instructor/courses/create' },
  { id: 'action-questions', label: 'Answer questions', href: '/instructor/questions' },
]

export function searchHome(courses: HomeCourse[] | null, selected: HomeSelected | null, query: string): SearchGroup[] {
  const typed = query.trim()
  const hit = (text: string) => typed === '' || matches(text, typed)
  const groups: SearchGroup[] = [{ title: 'Actions', results: ACTIONS.filter((action) => hit(action.label)) }]

  if (courses) {
    groups.unshift({
      title: 'Courses',
      results: courses
        .filter((c) => hit(c.title))
        .map((c) => ({
          id: `course-${c.id}`,
          label: c.title,
          note: courseNote(c, courses) || undefined,
          href: '/instructor',
          course: c.id,
        })),
    })
    // With nothing typed, 400 names help nobody.
    if (selected && typed) {
      const { course, learners, lessons, words } = selected
      groups.splice(
        1,
        0,
        {
          title: `${words.many[0].toUpperCase()}${words.many.slice(1)} on ${course.title}`,
          results: learners
            .filter((learner) => hit(learner.name))
            .map((learner) => ({
              id: `learner-${learner.id}`,
              label: learner.name,
              href: `/instructor?learner=${learner.id}`,
              course: course.id,
            })),
        },
        {
          title: `Lessons in ${course.title}`,
          results: lessons.flatMap((lesson, i) =>
            hit(lesson.title) || hit(`lesson ${i + 1}`)
              ? [
                  {
                    id: `lesson-${lesson.id}`,
                    label: lesson.title,
                    note: `Lesson ${i + 1}`,
                    href: `/instructor?lesson=${lesson.id}`,
                    course: course.id,
                  },
                ]
              : []
          ),
        }
      )
    }
  }

  return groups
    .map((group) => ({ ...group, results: group.results.slice(0, PER_GROUP) }))
    .filter((group) => group.results.length > 0)
}
