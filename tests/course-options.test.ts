import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  COURSE_CATEGORIES,
  DIFFICULTY_LEVELS,
  DIFFICULTY_VALUES,
  catalogueFilters,
  categoryOptions,
  matchesSearch,
} from '@/lib/courses/course-options'

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8')

describe('course categories and levels', () => {
  it('has no category twice, and none longer than the column holds', () => {
    expect(new Set(COURSE_CATEGORIES).size).toBe(COURSE_CATEGORIES.length)
    for (const category of COURSE_CATEGORIES) expect(category.length).toBeLessThanOrEqual(100)
  })

  it('offers exactly the levels the database accepts', () => {
    const [, values] = read('supabase/schema/schema_snapshot.sql').match(
      /create type public\.difficulty_level as enum \(([^)]*)\)/
    )!
    const accepted = [...values.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()
    expect([...DIFFICULTY_VALUES].sort()).toEqual(accepted)
    expect(DIFFICULTY_LEVELS.map((l) => l.value)).toEqual([...DIFFICULTY_VALUES])
  })

  it('is the one list both the create and the edit form use', () => {
    // Both pages use the same form, and it reads the lists from here.
    for (const page of ['app/instructor/courses/create/page.tsx', 'components/course-builder/Overview.tsx']) {
      expect(read(page)).toContain('<CourseFields')
    }
    const source = read('components/course-builder/CourseFields.tsx')
    expect(source).toContain("from '@/lib/courses/course-options'")
    expect(source).not.toMatch(/const (?:categories|difficultyLevels) = \[/)
  })

  it('keeps a saved category that is not on the list', () => {
    expect(categoryOptions('Technology')).toEqual(['Technology', ...COURSE_CATEGORIES])
    expect(categoryOptions('Digital Marketing')).toEqual(COURSE_CATEGORIES)
    expect(categoryOptions(null)).toEqual(COURSE_CATEGORIES)
  })
})

describe('catalogue filters', () => {
  const course = (title: string, category: string | null, difficulty_level: string | null) => ({
    title,
    description: `Learn ${title}`,
    category,
    difficulty_level,
  })
  const courses = [
    course('Prompting', 'Artificial Intelligence', 'beginner'),
    course('Python', 'Technology', 'beginner'),
    course('Networks', 'Technology & IT', 'expert'),
    course('Photo ads', 'Digital Marketing', 'all-levels'),
    course('Search ads', 'Digital Marketing', 'beginner'),
    course('Untitled', null, null),
  ]
  const none = { search: '', category: 'all', level: 'all' }

  it('offers the categories and levels the courses have, once each', () => {
    const { categories, levels } = catalogueFilters(courses, none)
    expect(categories).toEqual(['Artificial Intelligence', 'Digital Marketing', 'Technology', 'Technology & IT'])
    expect(levels.map((l) => l.value)).toEqual(['beginner', 'expert', 'all-levels'])
  })

  it('offers nothing when there are no courses', () => {
    expect(catalogueFilters([], none)).toEqual({ categories: [], levels: [] })
  })

  it('offers only what the search finds', () => {
    const { categories, levels } = catalogueFilters(courses, { ...none, search: 'PYTHON' })
    expect(categories).toEqual(['Technology'])
    expect(levels.map((l) => l.value)).toEqual(['beginner'])
  })

  it('keeps showing the choice that is on when a new search leaves it empty', () => {
    const { categories } = catalogueFilters(courses, { search: 'python', category: 'Digital Marketing', level: 'all' })
    expect(categories).toEqual(['Digital Marketing', 'Technology'])
  })

  it.each(['', 'ads', 'learn', 'net'])('has no choice that comes back empty, searching for "%s"', (search) => {
    const found = (category: string, level: string) =>
      courses.filter(
        (c) =>
          matchesSearch(c, search) &&
          (category === 'all' || c.category === category) &&
          (level === 'all' || c.difficulty_level === level)
      ).length
    const start = catalogueFilters(courses, { ...none, search })
    expect(start.categories.length).toBeGreaterThan(0)
    for (const category of start.categories) {
      expect(found(category, 'all')).toBeGreaterThan(0)
      for (const level of catalogueFilters(courses, { ...none, search, category }).levels) {
        expect(found(category, level.value)).toBeGreaterThan(0)
      }
    }
    for (const level of start.levels) {
      for (const category of catalogueFilters(courses, { ...none, search, level: level.value }).categories) {
        expect(found(category, level.value)).toBeGreaterThan(0)
      }
    }
  })
})
