/**
 * The part of Supabase's REST query language that the instructor pages use,
 * answered from plain arrays, with the same 1,000-row limit as the real one.
 * Shared by fake-supabase.mjs and tests/instructor-home-api.test.ts.
 */

const MAX_ROWS = 1000

const ONE = {
  users: { table: 'users', key: 'user_id' }, lessons: { table: 'lessons', key: 'lesson_id' },
  courses: { table: 'courses', key: 'course_id' }, institution: { table: 'institutions', key: 'institution_id' },
  institutions: { table: 'institutions', key: 'institution_id' },
}

/** Split "a,b(c,d),e" at the top level. */
function split(text) {
  const parts = []
  let depth = 0
  let part = ''
  for (const ch of text) {
    if (ch === ',' && depth === 0) { parts.push(part); part = ''; continue }
    if (ch === '(') depth++
    if (ch === ')') depth--
    part += ch
  }
  return part ? [...parts, part] : parts
}

function project(db, table, row, select) {
  const out = {}
  for (const item of split(select)) {
    const embed = item.match(/^(?:(\w+):)?(\w+)(?:!\w+)?\((.*)\)$/)
    if (!embed) {
      if (item === '*') Object.assign(out, row)
      else out[item] = row[item] ?? null
      continue
    }
    const [, alias, name, inner] = embed
    if (inner === 'count') {
      const key = `${table.replace(/s$/, '')}_id`
      out[alias ?? name] = [{ count: db[name].filter((other) => other[key] === row.id).length }]
    } else {
      const { table: target, key } = ONE[name]
      const found = db[target].find((other) => other.id === row[key])
      out[alias ?? name] = found ? project(db, target, found, inner) : null
    }
  }
  return out
}

/** "not.in.(a,b)" as a function that says whether a value passes. */
function filter(text) {
  const not = text.startsWith('not.')
  const [, op, arg] = (not ? text.slice(4) : text).match(/^(\w+)\.(.*)$/s)
  const list = op === 'in' ? new Set(arg.slice(1, -1).split(',').map((v) => v.replace(/^"|"$/g, ''))) : null
  const passes = {
    eq: (value) => String(value) === arg,
    neq: (value) => String(value) !== arg,
    is: (value) => (arg === 'null' ? value == null : String(value) === arg),
    in: (value) => list.has(String(value)),
  }[op]
  if (!passes) throw new Error(`The preview does not know the filter "${text}"`)
  return not ? (value) => !passes(value) : passes
}

function query(db, table, params, person) {
  let rows = db[table] ?? []
  if (table === 'notifications') rows = rows.filter((row) => row.user_id === person)
  for (const [column, text] of params) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(column)) continue
    const nested = column.split('.')
    const passes = filter(text)
    rows = rows.filter((row) => {
      if (nested.length === 1) return passes(row[column])
      const { table: target, key } = ONE[nested[0]]
      return passes(db[target].find((other) => other.id === row[key])?.[nested[1]])
    })
  }
  for (const order of (params.get('order') ?? '').split(',').filter(Boolean).reverse()) {
    const [column, direction] = order.split('.')
    rows = [...rows].sort((a, b) => (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) * (direction === 'desc' ? -1 : 1))
  }
  return rows
}

/** Tokens are made up too: only the user id inside is read. */
export function userFor(db, authorization) {
  const token = (authorization ?? '').replace(/^Bearer /, '')
  try {
    const { sub } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
    return db.users.find((user) => user.id === sub) ?? null
  } catch {
    return null
  }
}

/** @returns {{ status: number, body?: unknown, headers?: Record<string, string> }} */
export function answer(db, { method, url, headers }) {
  const person = userFor(db, headers.authorization)
  if (url.pathname === '/auth/v1/user') {
    if (!person) return { status: 401, body: { message: 'invalid token' } }
    const { id, email } = person
    return { status: 200, body: { id, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } }
  }
  const table = url.pathname.match(/^\/rest\/v1\/(\w+)$/)?.[1]
  if (!table || !db[table]) return { status: 404, body: { message: `The preview has no ${url.pathname}` } }
  // Nothing here can be changed: a write is accepted and forgotten.
  if (method !== 'GET' && method !== 'HEAD') return { status: 204 }

  const params = url.searchParams
  const all = query(db, table, params, person?.id)
  const offset = Number(params.get('offset') ?? 0)
  const limit = Math.min(Number(params.get('limit') ?? MAX_ROWS), MAX_ROWS)
  const rows = all.slice(offset, offset + limit).map((row) => project(db, table, row, params.get('select') ?? '*'))
  if ((headers.accept ?? '').includes('vnd.pgrst.object')) {
    return rows.length === 1
      ? { status: 200, body: rows[0] }
      : { status: 406, body: { code: 'PGRST116', details: `The result contains ${rows.length} rows`, message: 'Not one row' } }
  }
  const total = (headers.prefer ?? '').includes('count=exact') ? all.length : '*'
  const span = rows.length ? `${offset}-${offset + rows.length - 1}` : '*'
  return { status: 200, body: rows, headers: { 'Content-Range': `${span}/${total}` } }
}
