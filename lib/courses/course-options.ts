/**
 * The categories and levels a course can have. Creating a course, editing one
 * and filtering the catalogue all read them from here.
 */

export const COURSE_CATEGORIES = [
  'Technology & IT',
  'Web Development',
  'Mobile Development',
  'Data Science & Analytics',
  'Artificial Intelligence',
  'Cybersecurity',
  'Cloud Computing',
  'Business & Entrepreneurship',
  'Digital Marketing',
  'Finance & Accounting',
  'Project Management',
  'Design & Creative',
  'UI/UX Design',
  'Graphic Design',
  'Video & Animation',
  'Photography',
  'Music & Audio',
  'Writing & Content',
  'Personal Development',
  'Leadership & Management',
  'Communication Skills',
  'Health & Wellness',
  'Fitness & Nutrition',
  'Languages',
  'Education & Teaching',
  'Engineering',
  'Science & Research',
  'Agriculture & Farming',
  'Law & Legal',
  'Real Estate',
  'Hospitality & Tourism',
  'Fashion & Beauty',
  'Arts & Crafts',
  'Religion & Spirituality',
  'Parenting & Family',
  'Career Development',
  'Other',
]

/** The database's `difficulty_level` values. */
export const DIFFICULTY_VALUES = ['beginner', 'intermediate', 'advanced', 'expert', 'all-levels'] as const

export const DIFFICULTY_LEVELS: {
  value: (typeof DIFFICULTY_VALUES)[number]
  label: string
  description: string
}[] = [
  { value: 'beginner', label: 'Beginner', description: 'No prior knowledge needed' },
  { value: 'intermediate', label: 'Intermediate', description: 'Comfortable with the basics' },
  { value: 'advanced', label: 'Advanced', description: 'Significant experience needed' },
  { value: 'expert', label: 'Expert', description: 'Professional-level content' },
  { value: 'all-levels', label: 'All Levels', description: 'Suitable for everyone' },
]

/**
 * The categories to offer when editing a course. A course saved with a
 * category that is not on the list (older courses, imports) keeps it: it is
 * offered first, so saving the form never changes it unasked.
 */
export function categoryOptions(saved: string | null | undefined): string[] {
  return !saved || COURSE_CATEGORIES.includes(saved) ? COURSE_CATEGORIES : [saved, ...COURSE_CATEGORIES]
}

interface FilterableCourse {
  title: string
  description?: string | null
  category?: string | null
  difficulty_level?: string | null
}

/** Does the course have the search term in its title or description? */
export function matchesSearch(course: FilterableCourse, term: string): boolean {
  const wanted = term.toLowerCase()
  return (
    course.title.toLowerCase().includes(wanted) || !!course.description?.toLowerCase().includes(wanted)
  )
}

/**
 * What the catalogue's two filters offer: only what still finds a course, with
 * the search and the other filter as they are set. So no choice comes back
 * empty. 'all' means the filter is not set. What is already chosen stays on
 * offer even when a new search no longer finds it, so the box keeps showing
 * the filter that is on.
 */
export function catalogueFilters(
  courses: FilterableCourse[],
  chosen: { search: string; category: string; level: string }
): { categories: string[]; levels: { value: string; label: string }[] } {
  const categories = new Set<string>(chosen.category === 'all' ? [] : [chosen.category])
  const levels = new Set<string>(chosen.level === 'all' ? [] : [chosen.level])
  for (const course of courses) {
    if (!matchesSearch(course, chosen.search)) continue
    const { category, difficulty_level: level } = course
    if (category && (chosen.level === 'all' || level === chosen.level)) categories.add(category)
    if (level && (chosen.category === 'all' || category === chosen.category)) levels.add(level)
  }
  return {
    categories: [...categories].sort((a, b) => a.localeCompare(b)),
    levels: DIFFICULTY_LEVELS.filter((l) => levels.has(l.value)).map(({ value, label }) => ({ value, label })),
  }
}
