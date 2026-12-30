import { describe, expect, it } from 'vitest'
import { countPerDay, growthPercent, percentOf } from '@/lib/admin/figures'
import { signInPath } from '@/lib/post-auth-redirect'
import { NO_FIGURE, institutionStats, type InstitutionTotals } from '@/lib/institutions/dashboard-stats'
import { ID_BATCH, inBatches, readAll, readCount } from '@/lib/read-all'
import { updateProgramSchema } from '@/lib/validations/program'

const words = { program_plural: 'Curricula', learner_plural: 'Students', cohort: 'Class', cohort_plural: 'Classes' }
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

  it('says what each figure counts, in the organisation’s own words', () => {
    expect(institutionStats('school', totals, words).map((s) => s.label)).toEqual([
      'Students in Classes',
      'Curricula',
      'Class Places Completed',
      'Certificates Earned in Classes',
    ])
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
  type Row = { id: string }
  const id = (n: number) => `a${String(n).padStart(6, '0')}`
  /** A query over `rows` that hands over at most `cap` at a time, whatever is asked for. */
  const table = (rows: () => Row[], cap: number) => () => {
    let after = ''
    const query = {
      gt: (_: string, value: unknown) => ((after = value as string), query),
      order: () => query,
      limit: () => query,
      then: (resolve: (a: { data: Row[]; error: null }) => unknown) =>
        Promise.resolve({ data: rows().filter((r) => r.id > after).slice(0, cap), error: null }).then(resolve),
    }
    return query as unknown as Parameters<typeof readAll<Row>>[0] extends () => infer Q ? Q : never
  }
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: id(i) }))

  it.each([0, 1, 7, 8, 100])('reads all %i rows when the database hands over 7 at a time', async (size) => {
    expect(await readAll(table(() => rows(size), 7))).toHaveLength(size)
  })

  it('neither repeats nor skips when rows come and go between pages', async () => {
    let current = rows(20)
    const query = table(() => {
      const now = current
      current = [{ id: id(0) + 'new' }, ...current.slice(3)]
      return now
    }, 5)
    const read = (await readAll(query)).map((r) => r.id)
    expect(new Set(read).size).toBe(read.length)
    expect(read).toEqual(expect.arrayContaining(rows(20).slice(12).map((r) => r.id)))
  })

  it('fails when a page does not move on, instead of reading forever', async () => {
    const stuck = () => {
      const query = {
        gt: () => query,
        order: () => query,
        limit: () => query,
        then: (resolve: (a: unknown) => unknown) => Promise.resolve({ data: rows(3), error: null }).then(resolve),
      }
      return query as never
    }
    await expect(readAll(stuck)).rejects.toThrow('did not move')
  })

  it('cuts a list of ids into batches, without repeats', () => {
    const batches = inBatches([...rows(250), ...rows(10)].map((r) => r.id))
    expect(batches.flat()).toEqual(rows(250).map((r) => r.id))
    expect(Math.max(...batches.map((b) => b.length))).toBe(ID_BATCH)
    expect(inBatches([])).toEqual([])
  })

  it('fails instead of counting a failed count as 0', () => {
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

describe('the way back in the sign-in address', () => {
  it('is kept for a path on this site', () => {
    expect(signInPath('/admin/users?a=1&b=2')).toBe('/auth/login?redirect=%2Fadmin%2Fusers%3Fa%3D1%26b%3D2')
  })

  it.each(['//evil.example', '/\\evil', '/\\evil.example', 'https:evil.example', 'https://evil.example', 'evil', '/auth/login', ''])(
    'is dropped for %s',
    (value) => {
      expect(signInPath(value)).toBe('/auth/login')
    }
  )
})
