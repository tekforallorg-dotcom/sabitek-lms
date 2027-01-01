/** The school day, in Nigeria, whatever clock the server or the computer keeps. As `day` in cohort_today. */
export const schoolDay = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(now)

export interface LessonChoice {
  id: string
  title: string
}
export interface CourseChoice {
  id: string
  title: string
  lessons: LessonChoice[]
}
/** What the class page shows: what can be chosen, what was, and how far the class is with it. */
export interface ClassToday {
  courses: CourseChoice[]
  today: { lesson_id: string; lesson_title: string; course_title: string } | null
  pupils: number
  opened: number
  finished: number
}
/** What a pupil sees. `locked`: an earlier lesson comes first, so the card leads to the course. */
export interface PupilToday {
  cohort_id: string
  cohort_name: string
  course_id: string
  lesson_id: string
  lesson_title: string
  course_title: string
  state: 'open' | 'done' | 'locked'
  href: string
}
