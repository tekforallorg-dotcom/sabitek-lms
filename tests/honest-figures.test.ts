import { describe, expect, it } from 'vitest'
import { countPerDay, growthPercent, percentOf } from '@/lib/admin/figures'
import {
  NO_FIGURE,
  completionRate,
  countCertificates,
  institutionStats,
  type InstitutionTotals,
} from '@/lib/institutions/dashboard-stats'
import { PAGE_SIZE, readAll, readCount } from '@/lib/read-all'
import { updateProgramSchema } from '@/lib/validations/program'

const words = { program_plural: 'Curricula', learner_plural: 'Students' }
const TYPES = ['school', 'ngo', 'government', 'training_center', 'company', 'other']

describe('organisation dashboard figures', () => {
  // Every figure different, so a value under the wrong label shows.
  const totals: InstitutionTotals = {
    programs: 11,
    active_learners: 1222,
    team_members: 33,
    certificates: 44,
    completion_rate: 55,
  }
  const sourced: Record<string, string> = {
    members: '33',
    programs: '11',
    learners: '1,222',
    completion: '55%',
    certificates: '44',
  }

  it.each(TYPES)('%s: four figures, each the one the database gave for its label', (type) => {
    const stats = institutionStats(type, totals, words)
    expect(stats).toHaveLength(4)
    expect(new Set(stats.map((s) => s.key)).size).toBe(4)
    for (const stat of stats) expect(stat.value).toBe(sourced[stat.key])
    expect(stats.map((s) => s.label).join(' ')).not.toMatch(/compliance|coverage|satisfaction|outcome|revenue/i)
  })

  it.each(TYPES)('%s: a dash, never a 0, when the figures are not there', (type) => {
    for (const stat of institutionStats(type, null, words)) expect(stat.value).toBe(NO_FIGURE)
  })

  it('shows a real 0 as 0, and no rate where there are no learners', () => {
    const empty = { programs: 0, active_learners: 0, team_members: 1, certificates: 0, completion_rate: null }
    const byKey = Object.fromEntries(institutionStats('school', empty, words).map((s) => [s.key, s.value]))
    expect(byKey).toEqual({ learners: '0', programs: '0', completion: NO_FIGURE, certificates: '0' })
  })

  it('uses the organisation’s own words', () => {
    expect(institutionStats('school', totals, words).map((s) => s.label)).toEqual([
      'Active Students',
      'Curricula',
      'Completion Rate',
      'Certificates Issued',
    ])
  })
})

describe('where the completion rate and the certificate count come from', () => {
  const place = (user_id: string, status: string, completed_at: string | null = null) => ({
    user_id,
    status,
    completed_at,
  })

  it('counts learners who finished, and leaves out people who never joined or left', () => {
    expect(
      completionRate([
        place('a', 'active', '2026-12-01'),
        place('b', 'active'),
        place('c', 'completed'),
        place('d', 'active'),
        place('e', 'invited'),
        place('f', 'removed', '2026-12-01'),
      ])
    ).toBe(50)
    expect(completionRate([place('e', 'invited')])).toBeNull()
  })

  it('never passes 100 when one person finished two cohorts', () => {
    expect(completionRate([place('a', 'active', '2026-12-01'), place('a', 'active', '2026-12-02')])).toBe(100)
  })

  it('does not claim certificates other people earned in a shared course', () => {
    const own = [{ id: 'c1' }, { id: 'c2' }]
    const shared = [
      { id: 'c3', user_id: 'a' },
      { id: 'c4', user_id: 'stranger' },
      { id: 'c5', user_id: 'invited-only' },
    ]
    expect(countCertificates(own, shared, [place('a', 'active'), place('invited-only', 'invited')])).toBe(3)
  })
})

describe('admin figures', () => {
  it('gives no percentage when there is nothing to compare with', () => {
    expect(percentOf(0, 0)).toBeNull()
    expect(percentOf(1, 4)).toBe(25)
    expect(growthPercent(5, 5)).toBeNull()
  })

  it('measures growth against the total before the period', () => {
    expect(growthPercent(120, 20)).toBe(20)
    expect(growthPercent(120, 0)).toBe(0)
  })

  it('lists the days on which nothing happened', () => {
    expect(
      countPerDay(
        ['2026-12-01T23:30:00Z', '2026-12-03T08:00:00Z', '2026-12-03T09:00:00Z', null],
        new Date('2026-12-01T10:00:00Z'),
        new Date('2026-12-04T09:00:00Z')
      )
    ).toEqual([
      { date: '2026-12-01', count: 1 },
      { date: '2026-12-02', count: 0 },
      { date: '2026-12-03', count: 2 },
      { date: '2026-12-04', count: 0 },
    ])
  })
})

describe('reading rows to count them', () => {
  const table = (size: number) => (from: number, to: number) =>
    Promise.resolve({ data: Array.from({ length: size }, (_, i) => i).slice(from, to + 1), error: null })

  it.each([0, 3, PAGE_SIZE, PAGE_SIZE * 2 + 7])('reads all %i rows', async (size) => {
    expect(await readAll(table(size))).toHaveLength(size)
  })

  it('fails instead of counting a failed query as 0', async () => {
    await expect(readAll(() => Promise.resolve({ data: null, error: { message: 'down' } }))).rejects.toThrow('down')
    expect(() => readCount({ count: null, error: { message: 'down' } })).toThrow('down')
    expect(() => readCount({ count: null, error: null })).toThrow()
    expect(readCount({ count: 0, error: null })).toBe(0)
  })
})

describe('editing a program’s name and description', () => {
  it('sends the API nothing else to change', () => {
    const edit = { name: 'Digital skills', description: null }
    expect(updateProgramSchema.parse(edit)).toEqual(edit)
  })
})
