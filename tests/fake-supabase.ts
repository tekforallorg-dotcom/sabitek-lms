/**
 * A small in-memory stand-in for the Supabase client, for running the API
 * routes against known rows. It answers like the real one where the figures
 * depend on it: at most `maxRows` rows per answer without saying so, rows in
 * no useful order unless one is asked for, and a failed query as
 * `{ data: null, error }` instead of an exception.
 */

export type FakeRow = Record<string, unknown>

/** A uuid that sorts by its number. */
export const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

export const fake = {
  tables: {} as Record<string, FakeRow[]>,
  /** Who the token belongs to; null for a token that is not valid. */
  userId: null as string | null,
  maxRows: 1000,
  /** Tables whose queries fail. */
  failing: new Set<string>(),
  /** The longest list of ids sent in one filter. */
  longestIdList: 0,
  /** Runs after each answer from a table: what other people do meanwhile. */
  afterRead: null as null | ((table: string) => void),
}

export function resetFake() {
  Object.assign(fake, { tables: {}, userId: null, maxRows: 1000, longestIdList: 0, afterRead: null })
  fake.failing = new Set()
}

/** The row's own column, or `users.status` through its user_id. */
function valueOf(row: FakeRow, column: string): unknown {
  if (!column.startsWith('users.')) return row[column] ?? null
  return fake.tables.users?.find((u) => u.id === row.user_id)?.[column.slice(6)] ?? null
}

const below = (a: unknown, b: unknown) => (a as string) < (b as string)

function query(table: string) {
  const checks: ((row: FakeRow) => boolean)[] = []
  let sortBy: { column: string; ascending: boolean } | null = null
  let slice: [number, number] = [0, Infinity]
  let head = false
  let counting = false
  let one: 'single' | 'maybe' | null = null

  const chain: Record<string, unknown> = {
    select: (_columns: string, options?: { count?: string; head?: boolean }) => {
      head = !!options?.head
      counting = !!options?.count
      return chain
    },
    eq: (c: string, v: unknown) => add((row) => valueOf(row, c) === v),
    neq: (c: string, v: unknown) => add((row) => valueOf(row, c) !== null && valueOf(row, c) !== v),
    is: (c: string, v: unknown) => add((row) => valueOf(row, c) === v),
    gt: (c: string, v: unknown) => add((row) => valueOf(row, c) !== null && below(v, valueOf(row, c))),
    gte: (c: string, v: unknown) => add((row) => valueOf(row, c) !== null && !below(valueOf(row, c), v)),
    in: (c: string, list: unknown[]) => {
      fake.longestIdList = Math.max(fake.longestIdList, list.length)
      return add((row) => list.includes(valueOf(row, c)))
    },
    order: (column: string, options?: { ascending?: boolean }) => {
      sortBy = { column, ascending: options?.ascending !== false }
      return chain
    },
    limit: (n: number) => {
      slice = [0, n]
      return chain
    },
    range: (from: number, to: number) => {
      slice = [from, to - from + 1]
      return chain
    },
    single: () => ((one = 'single'), chain),
    maybeSingle: () => ((one = 'maybe'), chain),
    then: (resolve: (answer: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve().then(answer).then(resolve, reject),
  }
  function add(check: (row: FakeRow) => boolean) {
    checks.push(check)
    return chain
  }
  function answer() {
    if (fake.failing.has(table)) return { data: null, count: null, error: { message: `${table} is down` } }
    let rows = (fake.tables[table] ?? []).filter((row) => checks.every((check) => check(row)))
    const count = counting ? rows.length : null
    if (sortBy) {
      const { column, ascending } = sortBy
      rows = [...rows].sort((a, b) => (below(a[column], b[column]) === ascending ? -1 : 1))
    }
    rows = rows.slice(slice[0], slice[0] + Math.min(slice[1], fake.maxRows)).map((row) => ({
      ...row,
      courses: fake.tables.courses?.find((c) => c.id === row.course_id),
    }))
    fake.afterRead?.(table)
    if (one) {
      const error = one === 'single' && rows.length !== 1 ? { message: 'no single row' } : null
      return { data: rows[0] ?? null, count, error }
    }
    return { data: head ? null : rows, count, error: null }
  }
  return chain
}

export const fakeClient = {
  from: query,
  auth: {
    getUser: async () => ({
      data: { user: fake.userId ? { id: fake.userId, email: 'someone@example.com' } : null },
      error: fake.userId ? null : { message: 'invalid token' },
    }),
  },
}
