/// <reference types="vite/client" />
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildWorld } from '../scripts/preview/fixtures.mjs'
import { answer } from '../scripts/preview/postgrest.mjs'
import { createAccountGate, REMEMBER_FOR_MS } from '@/lib/account-gate'
import { matchSignIn } from '@/lib/account-sign-in'
import { catalogueScope, type CataloguePerson } from '@/lib/access/catalogue'
import { initialsOf } from '@/lib/public-certificate'
import { STAFF_HOME, STAFF_ROLES, staffMayOpen } from '@/lib/permissions'

/**
 * One school with everybody in it (scripts/preview/fixtures.mjs), and each of
 * them asking for each thing. What a role may do is written here a second time,
 * as the owner would say it, so a slip in lib/permissions.ts shows.
 */
type Row = Record<string, unknown> & { id: string }
const { db, people } = buildWorld() as unknown as { db: Record<string, Row[]>; people: Record<string, { id: string; full_name: string }> }
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://made-up.test')
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'made-up')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'made-up')
vi.stubEnv('RESEND_API_KEY', 'made-up')
// Next keeps this between requests; here every test reads afresh.
vi.mock('next/cache', () => ({ unstable_cache: (read: unknown) => read }))

const SCHOOL = '00000005-0000-4000-8000-000000000002'
const [COHORT, DRAFT_COHORT] = ['00000014-0000-4000-8000-000000000002', '00000014-0000-4000-8000-000000000003']
const PROGRAM = '00000013-0000-4000-8000-000000000002'
const courseCalled = (title: string) => db.courses.find((course) => course.title === title) as Row & { slug: string }
const own = courseCalled('Our own biology')
const unfinished = courseCalled('Biology, second term')

type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>
const token = (who: string) => `x.${Buffer.from(JSON.stringify({ sub: people[who].id })).toString('base64url')}.x`
async function ask(handler: Handler, who: string | null, { path = '/', params = {}, method = 'GET', body }: { path?: string; params?: Record<string, string>; method?: string; body?: unknown } = {}) {
  const request = new NextRequest(`http://made-up.test${path}`, {
    method,
    headers: who ? { authorization: `Bearer ${token(who)}` } : {},
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  const res = await handler(request, { params: Promise.resolve(params) })
  return { status: res.status, body: await res.json().catch(() => null) }
}
const routes = import.meta.glob<Record<string, Handler>>('../app/api/**/route.ts')
const route = (path: string) => routes[`../app/api/${path}/route.ts`]()

/** The database says no to a change of the team, as its trigger would. */
let refuseWrites: string | null = null

beforeAll(() => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = init?.method ?? 'GET'
    const table = url.pathname.split('/').pop()!
    if (refuseWrites && table === 'institution_members' && method !== 'GET') return Response.json({ code: 'P0001', message: refuseWrites }, { status: 400 })
    if (method === 'DELETE') {
      const where = [...url.searchParams].map(([column, value]) => [column, value.slice(3)])
      db[table] = db[table].filter((row) => !where.every(([column, value]) => row[column] === value))
      return new Response(null, { status: 204 })
    }
    db.audit_logs ??= []
    db.certificates ??= []
    const reply = answer(db, { method, url, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return new Response(method === 'HEAD' || reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json', ...reply.headers } })
  })
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const STAFF = ['principal', 'manager', 'facilitator', 'writer', 'viewer', 'outsider']
const allowed = async (handler: Handler, options: Parameters<typeof ask>[2]) => {
  const yes = []
  for (const who of [...STAFF, 'classmate', 'leaver', 'newsolo']) if ((await ask(handler, who, options)).status < 400) yes.push(who)
  return yes
}

describe("a school's people", () => {
  it('learners by name: the admin, the manager and the facilitator', async () => {
    const { GET } = await route('cohorts/[id]/members')
    expect(await allowed(GET, { params: { id: COHORT } })).toEqual(['principal', 'manager', 'facilitator'])
  })

  it('the list of cohorts has nothing in it for the others', async () => {
    const { GET } = await route('cohorts')
    const seen = []
    for (const who of STAFF) if ((await ask(GET, who)).body.cohorts?.length) seen.push(who)
    expect(seen).toEqual(['principal', 'manager', 'facilitator'])
  })

  it('a facilitator has the classes they were put on, and the managers say which', async () => {
    const other = { params: { id: DRAFT_COHORT } }
    const list = async (who: string) => (await ask((await route('cohorts')).GET, who)).body.cohorts.map((c: { name: string }) => c.name).sort()
    expect([await list('facilitator'), await list('manager')]).toEqual([['SS 1A'], ['SS 1A', 'SS 1B']])
    expect(await allowed((await route('cohorts/[id]/members')).GET, other)).toEqual(['principal', 'manager'])
    expect(await allowed((await route('cohorts/[id]')).GET, other)).toEqual(['principal', 'manager'])

    // The programme as well: its classes, and how many.
    const programme = async (who: string) => (await ask((await route('programs/[id]')).GET, who, { params: { id: PROGRAM } })).body.cohorts.length
    const counted = async (who: string) => (await ask((await route('programs')).GET, who)).body.programs[0].cohort_count
    expect([await programme('manager'), await programme('facilitator'), await counted('manager'), await counted('facilitator')]).toEqual([2, 1, 2, 1])

    const { GET, PUT } = await route('cohorts/[id]/facilitators')
    expect(await allowed(GET, other)).toEqual(['principal', 'manager'])
    const user_id = (await ask(GET, 'manager', other)).body.facilitators[0].user_id
    expect((await ask(PUT, 'facilitator', { ...other, method: 'PUT', body: { user_id, runs: true } })).status).toBe(403)
    expect((await ask(PUT, 'manager', { ...other, method: 'PUT', body: { user_id, runs: true } })).status).toBe(200)
    expect(await list('facilitator')).toEqual(['SS 1A', 'SS 1B'])
    await ask(PUT, 'manager', { ...other, method: 'PUT', body: { user_id, runs: false } })
    expect(await list('facilitator')).toEqual(['SS 1A'])
  })

  it("today's lesson: chosen by whoever runs the class, seen by who is in it", async () => {
    const { GET, PUT } = await route('cohorts/[id]/today')
    const here = { params: { id: COHORT } }
    expect(await allowed(GET, here)).toEqual(['principal', 'manager', 'facilitator'])
    const before = (await ask(GET, 'facilitator', here)).body
    // Only what the class can open: the course still being written is not offered.
    expect(before.courses.map((c: { title: string }) => c.title).sort()).toEqual(['Basic science', 'Our own biology'])
    expect(before).toMatchObject({ today: null, pupils: 1, opened: 0, finished: 0 })

    const lesson = before.courses.find((c: { title: string }) => c.title === 'Our own biology').lessons[0]
    const put = (who: string, lesson_id: string | null) => ask(PUT, who, { ...here, method: 'PUT', body: { lesson_id } })
    expect((await put('viewer', lesson.id)).status).toBe(403)
    expect((await put('facilitator', '00000000-0000-4000-8000-00000000dead')).status).toBe(400)
    expect((await put('facilitator', lesson.id)).body.today).toMatchObject({ lesson_id: lesson.id, course_title: 'Our own biology' })

    const mine = async (who: string) => (await ask((await route('learner/today')).GET, who)).body.lessons
    expect(await mine('classmate')).toMatchObject([{ cohort_name: 'SS 1A', lesson_title: lesson.title, course_title: 'Our own biology' }])
    expect([await mine('leaver'), await mine('oldsolo')]).toEqual([[], []])

    // A new class has not enrolled yet: the card does it, for who is in the class.
    const { POST } = await route('learner/today')
    const start = (who: string) => ask(POST, who, { method: 'POST', body: { cohort_id: COHORT } })
    const at = (who: string) => db.course_enrollments.filter((row) => row.user_id === people[who].id && row.course_id === own.id).length
    db.course_enrollments = db.course_enrollments.filter((row) => row.user_id !== people.classmate.id)
    expect((await start('classmate')).body.href).toMatch(/^\/courses\/.+\/lessons\/.+/)
    expect((await start('classmate')).status).toBe(200)
    expect(at('classmate')).toBe(1)
    expect((await start('oldsolo')).status).toBe(409)
    expect(at('oldsolo')).toBe(0)
    expect((await ask(GET, 'facilitator', here)).body.opened).toBe(1)

    // Taken off the programme meanwhile: nobody's lesson any more.
    const kept = db.program_courses
    db.program_courses = kept.filter((row) => row.course_id !== own.id)
    expect([await mine('classmate'), (await start('classmate')).status, (await ask(GET, 'facilitator', here)).body.today]).toEqual([[], 409, null])
    db.program_courses = kept
    expect((await put('facilitator', null)).body.today).toBeNull()
    expect(await mine('classmate')).toEqual([])
  })

  it('a cohort: whoever runs it, and who is in it, and not who was taken off', async () => {
    const { GET } = await route('cohorts/[id]')
    expect(await allowed(GET, { params: { id: COHORT } })).toEqual(['principal', 'manager', 'facilitator', 'classmate'])
    const mate = (await ask(GET, 'classmate', { params: { id: COHORT } })).body
    expect(mate.access_code).toBeUndefined()
    expect(mate.cohort_members).toHaveLength(1)
    expect((await ask(GET, 'facilitator', { params: { id: COHORT } })).body).toMatchObject({ access_code: 'SECRET1', can_manage: false, can_run: true })
  })

  it('programmes: a course still being written is named only to those who choose the courses', async () => {
    const { GET } = await route('programs/[id]/courses')
    expect(await allowed(GET, { params: { id: PROGRAM } })).toEqual(['principal', 'manager', 'facilitator'])
    const named = async (who: string) => JSON.stringify((await ask(GET, who, { params: { id: PROGRAM } })).body).includes(unfinished.title as string)
    expect([await named('manager'), await named('facilitator')]).toEqual([true, false])
  })

  it('the course library and the reports', async () => {
    expect(await allowed((await route('institutions/[id]/courses')).GET, { params: { id: SCHOOL } })).toEqual(['principal', 'manager'])
  })

  it('contact details and our notes: the school admin only', async () => {
    const { GET } = await route('institutions/my-membership')
    for (const who of STAFF) {
      const { institution } = (await ask(GET, who)).body
      expect([who, 'contact_email' in institution, 'review_notes' in institution]).toEqual([who, who === 'principal', who === 'principal'])
    }
  })
})

describe('the team', () => {
  const place = (who: string) => db.institution_members.find((m) => m.user_id === people[who].id) as Row & { role: string }
  it('the admin changes what somebody does, and nobody else can', async () => {
    const { PATCH } = await route('institutions/[id]/members/[memberId]')
    const params = { id: SCHOOL, memberId: place('viewer').id }
    for (const who of STAFF.slice(1)) expect((await ask(PATCH, who, { params, method: 'PATCH', body: { role: 'institution_admin' } })).status).toBe(403)
    expect(place('viewer').role).toBe('viewer')
    expect((await ask(PATCH, 'principal', { params, method: 'PATCH', body: { role: 'owner' } })).status).toBe(400)
    expect((await ask(PATCH, 'principal', { params, method: 'PATCH', body: { role: 'facilitator' } })).status).toBe(200)
    expect(place('viewer').role).toBe('facilitator')
    place('viewer').role = 'viewer'
  })

  it('not their own place, nor somebody at another school', async () => {
    const { PATCH, DELETE } = await route('institutions/[id]/members/[memberId]')
    for (const [who, status] of [['principal', 400], ['outsider', 404]] as const) {
      const params = { id: SCHOOL, memberId: place(who).id }
      expect((await ask(PATCH, 'principal', { params, method: 'PATCH', body: { role: 'viewer' } })).status).toBe(status)
      expect((await ask(DELETE, 'principal', { params, method: 'DELETE' })).status).toBe(status)
      expect(place(who)).toBeDefined()
    }
  })

  it('somebody taken off the team is off it, and it is on record', async () => {
    const { DELETE } = await route('institutions/[id]/members/[memberId]')
    const params = { id: SCHOOL, memberId: place('gonestaff').id }
    expect((await ask(DELETE, 'principal', { params, method: 'DELETE' })).status).toBe(200)
    expect(place('gonestaff')).toBeUndefined()
    expect(db.audit_logs.at(-1)).toMatchObject({ action: 'institution_member.removed', actor_user_id: people.principal.id })
  })
})

describe('what the review found', () => {
  const place = (who: string) => db.institution_members.find((m) => m.user_id === people[who].id) as Row & { role: string }

  it('only its own admin changes a school', async () => {
    const { PATCH } = await route('institutions/[id]')
    const change = { params: { id: SCHOOL }, method: 'PATCH', body: { description: 'Changed' } }
    for (const who of ['newsolo', 'classmate', 'viewer', 'writer', 'facilitator', 'manager', 'outsider']) {
      const { status, body } = await ask(PATCH, who, change)
      expect([who, status]).toEqual([who, 403])
      expect(JSON.stringify(body)).not.toContain('Ours only')
    }
    expect((await ask(PATCH, 'principal', change)).status).toBe(200)
  })

  it('the admin rule is never compared as if it were an answer', async () => {
    const { readFileSync, readdirSync } = await import('node:fs')
    for (const root of ['app', 'lib', 'components', 'hooks']) {
      for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name))) {
        const code = readFileSync(`${root}/${file}`, 'utf8').replace(/import [^;]*?from '[^']+'/g, '')
        expect([file, code.match(/(?<!function |const )\bis(PlatformAdmin|AccountClosed|SchoolOpen)\b(?!\()/)?.[0]]).toEqual([file, undefined])
      }
    }
  })

  it('the database keeps an admin at every school, and its refusal is said in words', async () => {
    const { PATCH, DELETE } = await route('institutions/[id]/members/[memberId]')
    const options = { params: { id: SCHOOL, memberId: place('manager').id }, body: { role: 'viewer' } }
    refuseWrites = 'last_admin'
    for (const [handler, method] of [[PATCH, 'PATCH'], [DELETE, 'DELETE']] as const) {
      expect(await ask(handler, 'principal', { ...options, method })).toMatchObject({ status: 400, body: { error: 'Your school needs at least one admin. Nothing was changed.' } })
    }
    refuseWrites = null
    expect(place('manager').role).toBe('program_manager')
  })

  it('before an instructor leaves, somebody takes over the courses', async () => {
    const { PATCH, DELETE } = await route('institutions/[id]/members/[memberId]')
    const options = { params: { id: SCHOOL, memberId: place('writer').id } }
    const ours = () => db.courses.filter((course) => course.institution_id === SCHOOL).map((course) => course.instructor_id)
    const before = ours()
    // Nobody else teaches here yet: nothing happens, and it says what to do.
    const alone = await ask(DELETE, 'principal', { ...options, method: 'DELETE', body: {} })
    expect(alone).toMatchObject({ status: 409, body: { code: 'courses_need_somebody', instructors: [] } })
    expect(alone.body.error).toContain('Invite another instructor first')
    refuseWrites = 'has_courses'
    const quick = { params: { id: SCHOOL, memberId: place('facilitator').id }, method: 'DELETE', body: {} }
    expect((await ask(DELETE, 'principal', quick)).body.error).toContain('Try again to hand it over')
    refuseWrites = null
    // Somebody else does. A learner, or an instructor of another school, cannot be named.
    place('viewer').role = 'instructor'
    for (const body of [{ role: 'viewer' }, { role: 'viewer', courses_to: people.classmate.id }, { role: 'viewer', courses_to: people.outsider.id }]) {
      const answer = await ask(PATCH, 'principal', { ...options, method: 'PATCH', body })
      expect(answer).toMatchObject({ status: 409, body: { instructors: [{ id: people.viewer.id }], courses: ['Biology, second term', 'Our own biology'] } })
    }
    expect([ours(), place('writer').role]).toEqual([before, 'instructor'])
    expect((await ask(DELETE, 'principal', { ...options, method: 'DELETE', body: { courses_to: people.viewer.id } })).status).toBe(200)
    expect(new Set(ours())).toEqual(new Set([people.viewer.id]))
    expect(place('writer')).toBeUndefined()
    // As it was, for the tests that follow.
    for (const course of db.courses) if (course.institution_id === SCHOOL) course.instructor_id = people.writer.id
    place('viewer').role = 'viewer'
    db.institution_members.push({ id: options.params.memberId, user_id: people.writer.id, institution_id: SCHOOL, role: 'instructor', status: 'active' })
  })

  it('with a place at two schools, the work is where they carry most, and courses go where they teach', async () => {
    const second = { id: 'second-place', user_id: people.manager.id, institution_id: '00000005-0000-4000-8000-000000000003', role: 'viewer', status: 'active', created_at: '2030-01-01T00:00:00Z' }
    db.institution_members.push(second)
    const { GET } = await route('institutions/my-membership')
    expect((await ask(GET, 'manager')).body).toMatchObject({ role: 'program_manager', institution_id: SCHOOL })
    second.role = 'instructor'
    expect((await ask(GET, 'manager', { path: '/?for=teaching' })).body.institution_id).toBe(second.institution_id)
    expect((await ask(GET, 'viewer', { path: '/?for=teaching' })).status).toBe(404)
    db.institution_members.splice(db.institution_members.indexOf(second), 1)
  })

  it('a school waiting for approval cannot open programmes or classes', async () => {
    const { isSchoolOpen } = await import('@/lib/permissions.server')
    const school = db.institutions.find((one) => one.id === SCHOOL)!
    expect(await isSchoolOpen(SCHOOL)).toBe(true)
    school.status = 'pending'
    expect(await isSchoolOpen(SCHOOL)).toBe(false)
    const { POST } = await route('programs')
    const body = { institution_id: SCHOOL, name: 'Early programme', description: 'Before approval', visibility: 'private' }
    expect((await ask(POST, 'principal', { method: 'POST', body })).body.error).toContain('waiting for approval')
    const { PATCH } = await route('programs/[id]')
    expect((await ask(PATCH, 'principal', { params: { id: PROGRAM }, method: 'PATCH', body: { status: 'active' } })).body.error).toContain('waiting for approval')
    const courses = await route('programs/[id]/courses')
    expect((await ask(courses.POST, 'principal', { params: { id: PROGRAM }, method: 'POST', body: { course_id: own.id } })).body.error).toContain('waiting for approval')
    const cohort = await route('cohorts/[id]')
    expect((await ask(cohort.PATCH, 'principal', { params: { id: DRAFT_COHORT }, method: 'PATCH', body: { status: 'active' } })).body.error).toContain('waiting for approval')
    school.status = 'approved'
  })

  it('the outline of a school course is for its own people, and for who paid for it', async () => {
    const { GET } = await route('courses/[id]/modules')
    expect(await allowed(GET, { params: { id: own.id } })).toEqual(['principal', 'manager', 'facilitator', 'writer', 'classmate'])
    expect((await ask(GET, null, { params: { id: own.id } })).status).toBe(404)
    db.course_purchases.push({ id: 'paid', user_id: people.leaver.id, course_id: own.id, status: 'successful' })
    expect((await ask(GET, 'leaver', { params: { id: own.id } })).status).toBe(200)
    db.course_purchases.pop()
  })
})

describe('a public certificate', () => {
  const SECRET = '11111111-2222-4333-8444-555555555555'
  const read = async (query = '') => {
    const { GET } = await route('verify/[certificateNumber]')
    return (await ask(GET, null, { path: `/${query}`, params: { certificateNumber: 'BIO-1' } })).body.data
  }
  const school = db.institutions.find(({ id }) => id === own.institution_id)!.name
  const PUBLIC = { certificate_number: 'BIO-1', kind: 'course', title: own.title, issued_at: 'then', revoked_at: null, issued_by: school }
  beforeEach(() => {
    db.certificates = [{ id: 'cert', certificate_number: 'BIO-1', user_id: people.classmate.id, course_id: own.id, kind: 'course', grade_percentage: 80, issued_at: 'then', revoked_at: null, program_id: null, instructor_name: 'The First Teacher', verify_token: SECRET }]
  })
  afterEach(() => {
    db.certificates = []
  })

  it('by its number alone: that it is real, and the initials', async () => {
    const answer = await read()
    expect(answer).toEqual({ ...PUBLIC, holder: initialsOf(people.classmate.full_name), named: false, instructor: null })
    expect(JSON.stringify(answer)).not.toMatch(new RegExp(`${people.classmate.full_name.split(' ')[0]}|80|First Teacher|${SECRET}`))
    expect(await read('?t=wrong')).toEqual(answer)
    expect(await read('?t=')).toEqual(answer)
  })

  it('by its own link: the name and who taught it when it was earned, never the grade', async () => {
    const answer = await read(`?t=${SECRET}`)
    expect(answer).toMatchObject({ holder: people.classmate.full_name, named: true, instructor: 'The First Teacher' })
    expect(JSON.stringify(answer)).not.toMatch(/80|user_id|verify_token/)
  })

  it('is never kept on the way to anybody, with a name or without', async () => {
    const { GET } = await route('verify/[certificateNumber]')
    for (const query of ['', `?t=${SECRET}`]) {
      const answer = await GET(new NextRequest(`http://made-up.test/${query}`), { params: Promise.resolve({ certificateNumber: 'BIO-1' }) })
      expect(answer.headers.get('cache-control')).toBe('private, no-store')
    }
  })

  it('before the new columns are there: initials, whatever is asked', async () => {
    delete db.certificates[0].verify_token
    delete db.certificates[0].instructor_name
    for (const query of ['', '?t=', '?t=undefined', '?t=null', `?t=${SECRET}`]) {
      const answer = await read(query)
      expect([answer.named, answer.holder]).toEqual([false, initialsOf(people.classmate.full_name)])
      expect(JSON.stringify(answer)).not.toMatch(/80|grade/)
    }
  })
})

describe('pages', () => {
  const PAGES = ['/institution/dashboard', '/institution/settings', '/institution/programs', '/institution/programs/create', '/institution/cohorts', '/institution/cohorts/create', '/institution/cohorts/1/edit', '/institution/cohorts/1', '/institution/courses', '/institution/reports']
  it.each([
    ['institution_admin', PAGES],
    ['program_manager', PAGES.filter((page) => page !== '/institution/settings')],
    ['facilitator', ['/institution/programs', '/institution/cohorts', '/institution/cohorts/1']],
    ['viewer', ['/institution/reports']],
    ['instructor', []],
  ])('%s', (role, mine) => {
    expect(PAGES.filter((page) => staffMayOpen(role, page))).toEqual(mine)
  })

  it('every role is let into its own first page', () => {
    for (const role of STAFF_ROLES) if (role !== 'instructor') expect(staffMayOpen(role, STAFF_HOME[role])).toBe(true)
  })
})

describe('courses', () => {
  const titles = async (who: string | null) => {
    const { status, body } = await ask((await route('catalog')).GET, who)
    expect(status).toBe(200)
    return body.courses.map((course: { title: string }) => course.title) as string[]
  }

  it('a learner in a class sees its courses, and nothing still being written', async () => {
    expect((await titles('classmate')).sort()).toEqual(['Basic science', 'Our own biology'])
  })
  it('one who was taken off the class does not see the school course any more', async () => {
    expect(await titles('leaver')).not.toContain('Our own biology')
  })
  it('a learner from before the rule keeps the public ones; a new one waits for a class', async () => {
    const all = await titles(null)
    expect(all.length).toBeGreaterThan(5)
    expect(await titles('oldsolo')).toHaveLength(all.length)
    expect(await titles('newsolo')).toEqual([])
    expect((await ask((await route('catalog')).GET, 'newsolo')).body.empty).toBe('waiting')
  })
  it('an instructor sees their own; a viewer none; a facilitator the programmes; the manager can choose', async () => {
    expect(await titles('writer')).toEqual(['Our own biology'])
    expect(await titles('viewer')).toEqual([])
    expect((await titles('facilitator')).sort()).toEqual(['Basic science', 'Our own biology'])
    expect((await titles('manager')).length).toBeGreaterThan(5)
  })
  it('a school course page opens for its own people only', async () => {
    const { GET } = await route('learner/course-data')
    const path = `/?courseSlug=${own.slug}`
    expect(await allowed(GET, { path })).toEqual(['principal', 'manager', 'facilitator', 'writer', 'classmate'])
    expect((await ask(GET, null, { path })).status).toBe(404)
    expect(await allowed(GET, { path: `/?courseSlug=${unfinished.slug}` })).toEqual(['writer'])
  })
  it('the lessons stop when somebody leaves the class', async () => {
    const { mayGoOnLearning } = await import('@/lib/access/course-open.server')
    const facts = { ...own, is_free: true, price: 0 } as unknown as Parameters<typeof mayGoOnLearning>[1]
    expect(await mayGoOnLearning(people.classmate.id, facts)).toBe(true)
    expect(await mayGoOnLearning(people.leaver.id, facts)).toBe(false)
    expect(await mayGoOnLearning(people.classmate.id, { ...facts, status: 'unpublished' })).toBe(false)
  })
})

it('a class that is not open cannot be joined by its link', async () => {
  const { POST } = await route('cohorts/join-by-slug')
  const before = db.cohort_members.length
  const { status, body } = await ask(POST, 'newsolo', { method: 'POST', body: { slug: 'ss-1b' } })
  expect([status, body.error]).toEqual([400, 'This class is not open yet. Ask your teacher to open it.'])
  expect(db.cohort_members).toHaveLength(before)
  expect(db.cohorts.find((cohort) => cohort.id === DRAFT_COHORT)?.status).toBe('draft')
})

describe('the rule for lists', () => {
  const nobody: CataloguePerson = { isAdmin: false, role: 'learner', createdAt: '2026-01-01T00:00:00Z', staff: [], cohorts: 0 }
  it('an early learner who joins a class is a class learner from then on', () => {
    expect(catalogueScope(nobody).public).toBe(true)
    expect(catalogueScope({ ...nobody, cohorts: 1 }).public).toBe(false)
  })
  it('an unknown joining date is not an early one', () => {
    expect(catalogueScope({ ...nobody, createdAt: null }).public).toBe(false)
  })
  it('an instructor who is also in a class has both', () => {
    expect(catalogueScope({ ...nobody, role: 'instructor', cohorts: 1 })).toMatchObject({ public: false, everything: false, empty: 'own' })
  })
})

describe('a closed account', () => {
  it('and its sign-in end up saying the same, whoever finishes last', async () => {
    let status = 'suspended'
    const set: boolean[] = []
    // Somebody opens it while the sign-in is being closed.
    await matchSignIn({ status: async () => status, setSignIn: async (open) => { set.push(open); if (set.length === 1) status = 'active' } })
    expect(set).toEqual([false, true])
    await expect(matchSignIn({ status: async () => 'active', setSignIn: async () => { throw new Error('down') } })).rejects.toThrow('down')
  })

  it('is closed within a minute, asked for once at a time, and open again when it is', async () => {
    let status: string | null = 'active'
    let now = 0
    const read = vi.fn(async () => status)
    const isClosed = createAccountGate(read, () => now)
    expect(await Promise.all([isClosed('a'), isClosed('a')])).toEqual([false, false])
    expect(read).toHaveBeenCalledTimes(1)
    status = 'suspended'
    now = REMEMBER_FOR_MS + 1
    expect(await isClosed('a')).toBe(true)
    status = 'active'
    now *= 3
    expect(await isClosed('a')).toBe(false)
  })
  it('for lessons and grades only a record that says "active" will do', async () => {
    const states: Record<string, string | null> = { open: 'active', shut: 'suspended', nobody: null }
    const isClosed = createAccountGate(async (who) => states[who])
    expect([await isClosed.active('open'), await isClosed.active('shut'), await isClosed.active('nobody')]).toEqual([true, false, false])
    // A sign-up that has not finished can still open the ordinary pages.
    expect(await isClosed('nobody')).toBe(false)
  })
  it('a status that cannot be read shuts nobody out, and is asked for again', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const read = vi.fn(async (): Promise<string | null> => { throw new Error('down') })
    const isClosed = createAccountGate(read)
    expect([await isClosed('a'), await isClosed('a')]).toEqual([false, false])
    expect(read).toHaveBeenCalledTimes(2)
    // Who has to be sure is told that it is not known.
    expect(await isClosed.active('a')).toBeNull()
    quiet.mockRestore()
  })
})
