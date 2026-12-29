import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  COURSE_CATEGORIES,
  DIFFICULTY_LEVELS,
  DIFFICULTY_VALUES,
  catalogueFilters,
  categoryOptions,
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
    for (const page of ['app/instructor/courses/create/page.tsx', 'app/instructor/courses/[slug]/page.tsx']) {
      const source = read(page)
      expect(source).toContain("from '@/lib/courses/course-options'")
      expect(source).not.toMatch(/const (?:categories|difficultyLevels) = \[/)
    }
  })

  it('keeps a saved category that is not on the list', () => {
    expect(categoryOptions('Technology')).toEqual(['Technology', ...COURSE_CATEGORIES])
    expect(categoryOptions('Digital Marketing')).toEqual(COURSE_CATEGORIES)
    expect(categoryOptions(null)).toEqual(COURSE_CATEGORIES)
  })
})

describe('catalogue filters', () => {
  const courses = [
    { category: 'Artificial Intelligence', difficulty_level: 'beginner' },
    { category: 'Technology', difficulty_level: 'beginner' },
    { category: 'Technology & IT', difficulty_level: 'expert' },
    { category: 'Digital Marketing', difficulty_level: 'all-levels' },
    { category: 'Digital Marketing', difficulty_level: 'beginner' },
    { category: null, difficulty_level: null },
  ]
  const all = { category: 'all', level: 'all' }

  it('offers the categories and levels the courses have, once each', () => {
    const { categories, levels } = catalogueFilters(courses, all)
    expect(categories).toEqual(['Artificial Intelligence', 'Digital Marketing', 'Technology', 'Technology & IT'])
    expect(levels.map((l) => l.value)).toEqual(['beginner', 'expert', 'all-levels'])
  })

  it('offers nothing when there are no courses', () => {
    expect(catalogueFilters([], all)).toEqual({ categories: [], levels: [] })
  })

  it('has no choice that comes back empty, whichever filter is set first', () => {
    const found = (category: string, level: string) =>
      courses.filter(
        (c) => (category === 'all' || c.category === category) && (level === 'all' || c.difficulty_level === level)
      ).length
    const start = catalogueFilters(courses, all)
    for (const category of start.categories) {
      expect(found(category, 'all')).toBeGreaterThan(0)
      const next = catalogueFilters(courses, { category, level: 'all' })
      expect(next.categories).toEqual(start.categories)
      for (const level of next.levels) expect(found(category, level.value)).toBeGreaterThan(0)
    }
    for (const level of start.levels) {
      for (const category of catalogueFilters(courses, { category: 'all', level: level.value }).categories) {
        expect(found(category, level.value)).toBeGreaterThan(0)
      }
    }
  })
})
