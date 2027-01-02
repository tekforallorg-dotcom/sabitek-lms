/**
 * The part of Supabase's REST query language that the instructor pages use,
 * answered from plain arrays, with the same 1,000-row limit as the real one.
 * Shared by fake-supabase.mjs and tests/instructor-home-api.test.ts.
 */

import { randomUUID } from 'node:crypto'

const MAX_ROWS = 1000

const ONE = {
  users: { table: 'users', key: 'user_id' }, lessons: { table: 'lessons', key: 'lesson_id' },
  courses: { table: 'courses', key: 'course_id' }, institution: { table: 'institutions', key: 'institution_id' },
  institutions: { table: 'institutions', key: 'institution_id' },
  programs: { table: 'programs', key: 'program_id' }, program: { table: 'programs', key: 'program_id' },
  cohorts: { table: 'cohorts', key: 'cohort_id' }, user: { table: 'users', key: 'user_id' }, instructor: { table: 'users', key: 'instructor_id' },
}

/** "alias:table!hint!inner(columns)" */
const EMBED = /^(?:(\w+):)?(\w+)((?:!\w+)*)\((.*)\)$/s

/** Split "a,b(c,d),e" at the top level. A comma inside double quotes is part of the value. */
function split(text) {
  const parts = []
  let depth = 0
  let quoted = false
  let part = ''
  for (const ch of text) {
    if (ch === '"') quoted = !quoted
    if (!quoted) {
      if (ch === ',' && depth === 0) { parts.push(part); part = ''; continue }
      if (ch === '(') depth++
      if (ch === ')') depth--
    }
    part += ch
  }
  return part ? [...parts, part] : parts
}

/**
 * A value inside a list, `in.(...)` or `or=(...)`. There, and only there, the
 * real one reads double quotes as quotes; anywhere else they are part of the
 * value. What it would refuse is refused here.
 */
function listed(value) {
  if (!value.startsWith('"')) return value
  if (value.length < 2 || !value.endsWith('"')) throw new Error(`A quote is not closed in ${value}`)
  return value.slice(1, -1)
}

function project(db, table, row, select) {
  const out = {}
  for (const raw of split(select)) {
    const item = raw.trim()
    const embed = item.match(EMBED)
    if (!embed) {
      if (item === '*') Object.assign(out, row)
      else out[item] = row[item] ?? null
      continue
    }
    const [, alias, name, hints, inner] = embed
    // "users!courses_instructor_id_fkey": the column the link goes by.
    const column = hints.match(new RegExp(`!${table}_(\\w+)_fkey`))?.[1]
    const many = { courses: ['course_id', 'lessons', 'program_courses', 'modules'], programs: ['program_id', 'program_courses'] }[table]
    if (many?.includes(name) && inner !== 'count') {
      out[alias ?? name] = db[name].filter((other) => other[many[0]] === row.id).map((other) => project(db, name, other, inner))
    } else if (inner === 'count') {
      const key = `${table.replace(/s$/, '')}_id`
      out[alias ?? name] = [{ count: db[name].filter((other) => other[key] === row.id).length }]
    } else {
      const { table: target, key } = ONE[name]
      const found = db[target].find((other) => other.id === row[column ?? key])
      out[alias ?? name] = found ? project(db, target, found, inner) : null
    }
  }
  return out
}

/** "not.in.(a,b)" as a function that says whether a value passes. */
function filter(text) {
  const not = text.startsWith('not.')
  const [, op, arg] = (not ? text.slice(4) : text).match(/^(\w+)\.(.*)$/s)
  const list = op === 'in' ? new Set(split(arg.slice(1, -1)).map(listed)) : null
  const passes = {
    eq: (value) => String(value) === arg,
    // A json column is compared as json.
    neq: (value) => (value !== null && /^[[{"]/.test(arg) ? JSON.stringify(value) : String(value)) !== arg,
    is: (value) => (arg === 'null' ? value == null : String(value) === arg),
    in: (value) => list.has(String(value)),
    gt: (value) => value != null && String(value) > arg,
    gte: (value) => value != null && String(value) >= arg,
    lt: (value) => value != null && String(value) < arg,
  }[op]
  if (!passes) throw new Error(`The preview does not know the filter "${text}"`)
  return not ? (value) => !passes(value) : passes
}

/** "a.gt.1,and(a.eq.1,b.gt.2)": true when any part is. Values may be in double quotes. */
function either(text) {
  const parts = split(text).map((part) => {
    if (part.startsWith('and(')) {
      const all = split(part.slice(4, -1)).map(comparison)
      return (row) => all.every((passes) => passes(row))
    }
    return comparison(part)
  })
  return (row) => parts.some((passes) => passes(row))
}

function comparison(text) {
  const [, column, not, op, value] = text.match(/^(\w+)\.(not\.)?(\w+)\.(.*)$/s)
  const passes = filter(`${not ?? ''}${op}.${op === 'in' ? value : listed(value)}`)
  return (row) => passes(row[column])
}

function query(db, table, params, person) {
  let rows = db[table] ?? []
  // Each person sees their own; the server, which comes with its key and not as a person, sees all.
  if (table === 'notifications' && person) rows = rows.filter((row) => row.user_id === person)
  const select = params.get('select') ?? '*'
  for (const [column, text] of params) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(column)) continue
    if (column === 'or') {
      rows = rows.filter(either(text.slice(1, -1)))
      continue
    }
    const passes = filter(text)
    const [name, nested] = column.split('.')
    if (!nested) {
      rows = rows.filter((row) => passes(row[column]))
      continue
    }
    // As in the real one: without "!inner" this filter would empty the embedded
    // row and keep the outer one, which is never what the caller meant.
    const embed = split(select).map((item) => item.trim().match(EMBED)).find((match) => match?.[2] === name)
    if (!embed?.[3].includes('!inner')) throw new Error(`Filter on ${column} needs ${name}!inner(...) in the select`)
    const { table: target, key } = ONE[name]
    const byId = new Map(db[target].map((other) => [other.id, other]))
    rows = rows.filter((row) => byId.has(row[key]) && passes(byId.get(row[key])[nested]))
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

/** As the real one does: 'now' sent for a date is the database's own clock. */
const clock = (row) =>
  Object.fromEntries(Object.entries(row).map(([key, value]) => [key, key.endsWith('_at') && value === 'now' ? new Date().toISOString() : value]))

/** The figures 20270107_adaptive.sql counts, from the arrays. */
function organisationHome(db, { p_institution, p_since, p_facilitator }) {
  const programmes = db.programs.filter((one) => one.institution_id === p_institution && one.status !== 'archived')
  const cohorts = db.cohorts.filter((one) => programmes.some(({ id }) => id === one.program_id) && ['active', 'draft'].includes(one.status) && (!p_facilitator || db.cohort_facilitators.some((f) => f.cohort_id === one.id && f.user_id === p_facilitator)))
  const courses = (program) => db.program_courses.filter((one) => one.program_id === program).map((one) => one.course_id)
  const people = new Set(), active = new Set()
  const rows = cohorts.map((one) => {
    const members = db.cohort_members.filter((m) => m.cohort_id === one.id)
    const held = members.filter((m) => ['active', 'completed'].includes(m.status)), asks = members.filter((m) => m.status === 'pending_approval')
    const taught = courses(one.program_id)
    const did = held.filter((m) => db.user_progress.some((p) => p.user_id === m.user_id && taught.includes(p.course_id) && p.completed_at >= p_since))
    held.forEach((m) => people.add(m.user_id)); did.forEach((m) => active.add(m.user_id))
    return { id: one.id, name: one.name, program: programmes.find(({ id }) => id === one.program_id).name, start: one.start_date ?? null, led: db.cohort_facilitators.some((f) => f.cohort_id === one.id), places: held.length, learned: did.length, logins: held.filter((m) => (db.class_accounts ?? []).some((a) => a.user_id === m.user_id)).length, waiting: asks.length, waiting_since: asks.map((m) => m.applied_at ?? m.created_at).sort()[0] ?? null }
  })
  return {
    programmes: programmes.map((one) => ({ id: one.id, name: one.name, status: one.status, start: one.start_date ?? null, end: one.end_date ?? null, has_courses: courses(one.id).length > 0, has_cohort: cohorts.some((c) => c.program_id === one.id) })),
    cohorts: rows, learners: people.size, learned: active.size,
  }
}

/** is_lesson_unlocked: every lesson before it done, and its quiz passed. */
function lessonUnlocked(db, { p_lesson_id, p_user }) {
  const lesson = db.lessons.find((one) => one.id === p_lesson_id)
  if (!lesson || db.courses.find((one) => one.id === lesson.course_id)?.instructor_id === p_user) return !!lesson
  const place = (one) => [db.modules.find((m) => m.id === one.module_id)?.order_index ?? 2147483647, one.lesson_order, one.id]
  const before = (a, b) => { const i = a.findIndex((part, n) => part !== b[n]); return i >= 0 && a[i] < b[i] }
  return db.lessons.filter((one) => one.course_id === lesson.course_id && before(place(one), place(lesson))).every((one) =>
    db.user_progress.some((row) => row.user_id === p_user && row.lesson_id === one.id && row.completed_at) &&
    (!db.quizzes.some((quiz) => quiz.lesson_id === one.id && quiz.questions?.length) || db.quiz_attempts.some((row) => row.user_id === p_user && row.lesson_id === one.id && row.passed)))
}

/** @returns {{ status: number, body?: unknown, headers?: Record<string, string> }} */
export function answer(db, { method, url, headers, body }) {
  const person = userFor(db, headers.authorization)
  if (url.pathname === '/auth/v1/user') {
    if (!person) return { status: 401, body: { message: 'invalid token' } }
    const { id, email } = person
    return { status: 200, body: { id, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } }
  }
  // The functions the pilot pages call, as far as the pages can tell.
  if (url.pathname === '/rest/v1/rpc/is_lesson_unlocked') return { status: 200, body: lessonUnlocked(db, body) }
  if (url.pathname === '/rest/v1/rpc/note_lesson_opened') {
    for (const today of db.cohort_today.filter((row) => row.lesson_id === body.p_lesson_id)) {
      const place = { cohort_id: today.cohort_id, lesson_id: today.lesson_id, day: today.day, user_id: body.p_user_id }
      if (!db.cohort_today_opens.some((row) => row.cohort_id === place.cohort_id && row.user_id === place.user_id)) {
        db.cohort_today_opens.push({ id: crypto.randomUUID(), ...place })
      }
    }
    return { status: 204 }
  }
  if (url.pathname === '/rest/v1/rpc/organisation_home') return { status: 200, body: organisationHome(db, body) }
  // Any other is not there, as before its migration has been run.
  if (url.pathname.startsWith('/rest/v1/rpc/')) return { status: 404, body: { code: 'PGRST202', message: `The preview has no ${url.pathname}` } }
  const table = url.pathname.match(/^\/rest\/v1\/(\w+)$/)?.[1]
  if (!table || !db[table]) return { status: 404, body: { message: `The preview has no ${url.pathname}` } }
  const params = url.searchParams
  let all
  if (method === 'GET' || method === 'HEAD') {
    all = query(db, table, params, person?.id)
  } else {
    // Written to the arrays, so it lasts as long as this process.
    if (method === 'POST') {
      // An id is there once.
      if (!params.get('on_conflict') && [body].flat().some((row) => row.id && db[table].some((one) => one.id === row.id))) {
        return { status: 409, body: { code: '23505', message: `duplicate key value violates unique constraint "${table}_pkey"` } }
      }
      const columns = params.get('on_conflict')?.split(',')
      const leave = (headers.prefer ?? '').includes('resolution=ignore-duplicates')
      all = [body].flat().flatMap((row) => {
        const there = columns && db[table].find((one) => columns.every((column) => one[column] === row[column]))
        if (there && leave) return []
        if (there) return [Object.assign(there, clock(row))]
        const made = { id: randomUUID(), created_at: new Date().toISOString(), ...clock(row) }
        db[table].push(made)
        return [made]
      })
    } else if (method === 'PATCH') {
      all = query(db, table, params, person?.id)
      for (const row of all) Object.assign(row, clock(body))
    } else if (method === 'DELETE') {
      all = query(db, table, params, person?.id)
      db[table] = db[table].filter((row) => !all.includes(row))
    } else {
      return { status: 405, body: { message: `The preview does not ${method}` } }
    }
    if (!(headers.prefer ?? '').includes('return=representation')) return { status: 204 }
  }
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
