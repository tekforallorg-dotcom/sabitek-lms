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

const userOf = (row: FakeRow) => fake.tables.users?.find((u) => u.id === row.user_id)

/** The row's own column, or `users.status` and `user(full_name)` through its user_id. */
function valueOf(row: FakeRow, column: string): unknown {
  const ofUser = column.match(/^users?[.(](\w+)\)?$/)
  return (ofUser ? userOf(row)?.[ofUser[1]] : row[column]) ?? null
}

const below = (a: unknown, b: unknown) => (a as string) < (b as string)

/** The parts of `a.eq.1,and(b.eq.2,c.eq."x,y")`, split at the outer commas. */
function parts(filter: string): string[] {
  const found = ['']
  let depth = 0
  let quoted = false
  for (let i = 0; i < filter.length; i++) {
    const c = filter[i]
    if (quoted && c === '\\') {
      found[found.length - 1] += c + filter[++i]
      continue
    }
    if (c === '"') quoted = !quoted
    if (!quoted && c === '(') depth++
    if (!quoted && c === ')') depth--
    if (c === ',' && !quoted && depth === 0) found.push('')
    else found[found.length - 1] += c
  }
  if (quoted || depth !== 0) throw new Error(`"failed to parse logic tree (${filter})"`)
  return found
}

/** One part of an `or` filter, as a check on a row. Only what the routes use. */
function condition(part: string, prefix: string): (row: FakeRow) => boolean {
  const all = part.match(/^and\((.*)\)$/)
  if (all) {
    const checks = parts(all[1]).map((p) => condition(p, prefix))
    return (row) => checks.every((check) => check(row))
  }
  const [, column, operator, given] = part.match(/^(\w+)\.(eq|ilike|imatch|not\.is)\.([^]*)$/) ?? []
  if (!column) throw new Error(`"failed to parse logic tree (${part})"`)
  const value = given.startsWith('"') ? given.slice(1, -1).replace(/\\([^])/g, '$1') : given
  if (operator === 'not.is' && value === 'null') return (row) => valueOf(row, prefix + column) !== null
  if (operator === 'eq') return (row) => valueOf(row, prefix + column) === value
  const matches = (pattern: string) => (row: FakeRow) =>
    new RegExp(pattern, 'i').test(String(valueOf(row, prefix + column) ?? ''))
  if (operator === 'imatch') return matches(value)
  // LIKE: % is anything, _ is one character, a backslash makes the next one
  // plain. The data API turns every * into % first, after a backslash too.
  const pattern = value.replaceAll('*', '%').replace(/\\([^])|([^])/g, (_, plain, c) =>
    c === '%' ? '[^]*' : c === '_' ? '[^]' : (plain ?? c).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  )
  return matches(`^${pattern}$`)
}

/** Counts the answers, so that rows an order leaves equal do not always come in the same one. */
let answers = 0

function query(table: string) {
  const checks: ((row: FakeRow) => boolean)[] = []
  const sortBy: { column: string; ascending: boolean }[] = []
  let withUser = false
  let slice: [number, number] = [0, Infinity]
  let head = false
  let counting = false
  let one: 'single' | 'maybe' | null = null

  const chain: Record<string, unknown> = {
    select: (columns: string, options?: { count?: string; head?: boolean }) => {
      withUser = columns?.includes('user:users!') ?? false
      if (withUser && columns.includes('!inner')) add((row) => !!userOf(row))
      head = !!options?.head
      counting = !!options?.count
      return chain
    },
    eq: (c: string, v: unknown) => add((row) => valueOf(row, c) === v),
    neq: (c: string, v: unknown) => add((row) => valueOf(row, c) !== null && valueOf(row, c) !== v),
    is: (c: string, v: unknown) => add((row) => valueOf(row, c) === v),
    not: (c: string, _is: string, v: unknown) => add((row) => valueOf(row, c) !== v),
    gt: (c: string, v: unknown) => add((row) => valueOf(row, c) !== null && below(v, valueOf(row, c))),
    gte: (c: string, v: unknown) => add((row) => valueOf(row, c) !== null && !below(valueOf(row, c), v)),
    in: (c: string, list: unknown[]) => {
      fake.longestIdList = Math.max(fake.longestIdList, list.length)
      return add((row) => list.includes(valueOf(row, c)))
    },
    or: (filter: string, options?: { referencedTable?: string }) => {
      const any = parts(filter).map((p) => condition(p, options?.referencedTable ? `${options.referencedTable}.` : ''))
      return add((row) => any.some((check) => check(row)))
    },
    order: (column: string, options?: { ascending?: boolean }) => {
      sortBy.push({ column, ascending: options?.ascending !== false })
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
    if (answers++ % 2) rows.reverse()
    rows.sort((a, b) => {
      for (const { column, ascending } of sortBy) {
        const [x, y] = [valueOf(a, column), valueOf(b, column)]
        if (x === y) continue
        // Rows without a value come last, as they do in the database going up.
        if (x === null || y === null) return (x === null) === ascending ? 1 : -1
        return below(x, y) === ascending ? -1 : 1
      }
      return 0
    })
    rows = rows.slice(slice[0], slice[0] + Math.min(slice[1], fake.maxRows)).map((row) => ({
      ...row,
      courses: fake.tables.courses?.find((c) => c.id === row.course_id),
      ...(withUser ? { user: userOf(row) ?? null } : {}),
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
  /** As before a migration has been run: the function is not there. */
  rpc: async (_name: string): Promise<{ data: unknown; error: unknown }> => ({ data: null, error: { code: 'PGRST202' } }),
  auth: {
    getUser: async () => ({
      data: { user: fake.userId ? { id: fake.userId, email: 'someone@example.com' } : null },
      error: fake.userId ? null : { message: 'invalid token' },
    }),
  },
}
