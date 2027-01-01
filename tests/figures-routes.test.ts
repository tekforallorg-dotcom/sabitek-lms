import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, fakeClient, resetFake, uuid, type FakeRow } from './fake-supabase'

vi.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: fakeClient, supabaseAdminUntyped: fakeClient }))
vi.mock('@/lib/supabase', () => ({ supabase: fakeClient }))
vi.mock('@supabase/ssr', () => ({ createServerClient: () => fakeClient }))
vi.mock('@/lib/request-identity.server', () => ({ callers: { resolve: async () => null } }))

import { GET as reports } from '@/app/api/institutions/[id]/reports/route'
import { GET as analytics } from '@/app/api/admin/analytics/route'
import { GET as stats } from '@/app/api/admin/stats/route'
import { GET as adminCertificates } from '@/app/api/admin/certificates/route'
import { GET as metrics } from '@/app/api/admin/metrics/route'
import { GET as cohort } from '@/app/api/cohorts/[id]/route'
import { GET as cohortMembers } from '@/app/api/cohorts/[id]/members/route'
import { GET as program } from '@/app/api/programs/[id]/route'
import { middleware } from '@/middleware'

const ask = (path: string) =>
  new NextRequest(`https://www.sabitek.app${path}`, { headers: { authorization: 'Bearer token' } })
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString()

beforeEach(() => {
  resetFake()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('the organisation report', () => {
  const SCHOOL = uuid(1)
  const ADMIN = uuid(2)
  const PROGRAM = { a: uuid(11), b: uuid(12) }
  const COHORT = { a: uuid(21), b: uuid(22) }
  const COURSE = { a: uuid(31), b: uuid(32), own: uuid(33), elsewhere: uuid(34) }
  const PUPIL = uuid(41)

  let next = 1000
  const member = (cohort_id: string, more: FakeRow = {}): FakeRow => ({
    id: uuid(next++),
    cohort_id,
    user_id: PUPIL,
    status: 'active',
    created_at: '2026-10-01T09:00:00+00:00',
    joined_at: '2026-10-01T09:00:00+00:00',
    completed_at: null,
    ...more,
  })
  const certificate = (more: FakeRow): FakeRow => ({
    id: uuid(next++),
    user_id: PUPIL,
    course_id: null,
    program_id: null,
    revoked_at: null,
    issued_at: '2026-11-01T09:00:00+00:00',
    ...more,
  })

  /** Two programs; the pupil is in a cohort of the first. */
  function school(tables: Record<string, FakeRow[]>) {
    fake.userId = ADMIN
    fake.tables = {
      institution_members: [{ id: uuid(3), institution_id: SCHOOL, user_id: ADMIN, role: 'institution_admin', status: 'active' }],
      programs: [
        { id: PROGRAM.a, institution_id: SCHOOL, name: 'A', status: 'active' },
        { id: PROGRAM.b, institution_id: SCHOOL, name: 'B', status: 'active' },
      ],
      cohorts: [
        { id: COHORT.a, program_id: PROGRAM.a, name: 'A1', status: 'active' },
        { id: COHORT.b, program_id: PROGRAM.b, name: 'B1', status: 'active' },
      ],
      program_courses: [
        { id: uuid(51), program_id: PROGRAM.a, course_id: COURSE.a, is_required: true, added_at: '2026-09-01T09:00:00+00:00' },
        { id: uuid(52), program_id: PROGRAM.b, course_id: COURSE.b, is_required: true, added_at: '2026-09-01T09:00:00+00:00' },
      ],
      courses: [{ id: COURSE.own, institution_id: SCHOOL, title: 'Own', status: 'published' }],
      cohort_members: [member(COHORT.a)],
      certificates: [],
      lessons: [
        { id: uuid(61), course_id: COURSE.a },
        { id: uuid(62), course_id: COURSE.a },
        { id: uuid(63), course_id: COURSE.b },
      ],
      user_progress: [],
      ...tables,
    }
  }
  async function report(query = '') {
    const res = await reports(ask(`/api/institutions/${SCHOOL}/reports${query}`), { params: Promise.resolve({ id: SCHOOL }) })
    return { status: res.status, ...(await res.json()) }
  }
  const certificates = async (rows: FakeRow[], members?: FakeRow[]) => {
    school({ certificates: rows, ...(members ? { cohort_members: members } : {}) })
    return (await report()).totals.certificates
  }

  it('the dashboard’s short answer gives the same five figures as the report', async () => {
    // One pupil is recorded as finished, and one has only completed every lesson.
    // If that comes to count as finished, it has to in the short answer too.
    const DONE = uuid(42)
    const lesson = { id: uuid(61), course_id: COURSE.a }
    school({
      cohort_members: [member(COHORT.a), member(COHORT.a, { user_id: DONE }), member(COHORT.b, { user_id: DONE, status: 'completed' })],
      certificates: [certificate({ course_id: COURSE.a })],
      program_courses: [
        { id: uuid(51), program_id: PROGRAM.a, course_id: COURSE.a, added_at: null, is_required: true },
        { id: uuid(52), program_id: PROGRAM.b, course_id: COURSE.b, added_at: null, is_required: true },
      ],
      lessons: [lesson],
      user_progress: [{ id: uuid(62), user_id: DONE, lesson_id: lesson.id, course_id: COURSE.a, completed_at: daysAgo(1) }],
      course_enrollments: [{ id: uuid(63), user_id: DONE, course_id: COURSE.a, progress_percentage: 100 }],
    })
    const { totals } = await report()
    const short = await report('?only=totals')
    expect(short.cohorts).toBeUndefined()
    expect(Object.keys(short.totals).sort()).toEqual(['active_learners', 'certificates', 'completion_rate', 'programs', 'team_members'])
    expect(totals).toMatchObject(short.totals)
    expect(totals).toMatchObject({ active_learners: 2, certificates: 1, programs: 2 })
    // It does not read the courses, which the dashboard has no figure for.
    fake.failing.add('courses')
    expect((await report('?only=totals')).totals).toEqual(short.totals)
    expect((await report()).status).toBe(500)
  })

  it('the dashboard’s short answer is refused to the same people', async () => {
    school({})
    fake.tables.institution_members[0].role = 'instructor'
    expect((await report('?only=totals')).status).toBe(403)
  })

  describe('certificates', () => {
    it('counts the learner’s own program and its courses', async () => {
      expect(
        await certificates([
          certificate({ course_id: COURSE.a }),
          certificate({ program_id: PROGRAM.a }),
        ])
      ).toBe(2)
    })

    it('not a course that only another program of the organisation uses, nor that program', async () => {
      expect(await certificates([certificate({ course_id: COURSE.b }), certificate({ program_id: PROGRAM.b })])).toBe(0)
    })

    it('not a course outside their program, the organisation’s own included', async () => {
      expect(await certificates([certificate({ course_id: COURSE.elsewhere })])).toBe(0)
      expect(await certificates([certificate({ course_id: COURSE.own })])).toBe(0)
    })

    it('not one issued before the course was added to the program', async () => {
      const added = async (added_at: string | null) => {
        school({
          certificates: [certificate({ course_id: COURSE.a })],
          program_courses: [{ id: uuid(51), program_id: PROGRAM.a, course_id: COURSE.a, added_at }],
        })
        return (await report()).totals.certificates
      }
      expect(await added('2026-12-01T09:00:00+00:00')).toBe(0)
      expect(await added('2026-10-20T09:00:00+00:00')).toBe(1)
      expect(await added(null)).toBe(1)
    })

    it('one earned before leaving and rejoining: joined September, earned October, back in November', async () => {
      const rejoined = member(COHORT.a, {
        created_at: '2026-09-05T09:00:00+00:00',
        joined_at: '2026-11-20T09:00:00+00:00',
      })
      const earned = certificate({ course_id: COURSE.a, issued_at: '2026-10-10T09:00:00+00:00' })
      expect(await certificates([earned], [rejoined])).toBe(1)
    })

    it('not one earned while still waiting for a place: applied 1 September, earned the 10th, joined the 20th', async () => {
      const earned = certificate({ course_id: COURSE.a, issued_at: '2026-09-10T09:00:00+00:00' })
      const waited = { created_at: '2026-09-01T09:00:00+00:00', joined_at: '2026-09-20T09:00:00+00:00' }
      expect(await certificates([earned], [member(COHORT.a, { ...waited, applied_at: waited.created_at })])).toBe(0)
      expect(await certificates([earned], [member(COHORT.a, { ...waited, invited_at: waited.created_at })])).toBe(0)
      expect(await certificates([earned], [member(COHORT.a, waited)])).toBe(1)
    })

    it('not one issued before they joined, but one issued at that moment', async () => {
      expect(await certificates([certificate({ course_id: COURSE.a, issued_at: '2026-09-30T09:00:00+00:00' })])).toBe(0)
      expect(await certificates([certificate({ course_id: COURSE.a, issued_at: '2026-10-01T09:00:00+00:00' })])).toBe(1)
    })

    it('not one held by someone who never got into a cohort', async () => {
      const rows = [certificate({ course_id: COURSE.a })]
      expect(await certificates(rows, [member(COHORT.a, { status: 'invited', joined_at: null })])).toBe(0)
      expect(await certificates(rows, [])).toBe(0)
    })

    it('one of a learner who has since left the cohort', async () => {
      expect(await certificates([certificate({ course_id: COURSE.a })], [member(COHORT.a, { status: 'removed' })])).toBe(1)
    })

    it('once, for a learner with two places it fits, and never a revoked one', async () => {
      expect(
        await certificates(
          [certificate({ course_id: COURSE.a }), certificate({ course_id: COURSE.a, revoked_at: daysAgo(1) })],
          [member(COHORT.a), member(COHORT.a)]
        )
      ).toBe(1)
    })
  })

  describe('completion', () => {
    it('one finished learner and nobody else: every figure says one', async () => {
      school({ cohort_members: [member(COHORT.a, { status: 'completed' })] })
      const { totals, cohorts } = await report()
      expect(totals).toMatchObject({ active_learners: 1, places: 1, completions: 1, completion_rate: 100 })
      expect(cohorts.find((c: { id: string }) => c.id === COHORT.a)).toMatchObject({ active_members: 1, completed: 1, at_risk: 0 })
    })

    const completed = (lesson: number, course: string, user_id = PUPIL) => ({
      id: uuid(next++), user_id, lesson_id: uuid(lesson), course_id: course, completed_at: daysAgo(1),
    })
    const inA = async () => {
      const { totals, cohorts } = await report()
      return { totals, a: cohorts.find((c: { id: string }) => c.id === COHORT.a) }
    }

    it('somebody who has done every required course is complete before anything recorded it, and not at risk', async () => {
      school({ user_progress: [completed(61, COURSE.a)], cohort_members: [member(COHORT.a, { last_activity_at: daysAgo(30) })] })
      expect(await inA()).toMatchObject({ totals: { completions: 0, avg_progress: 50 }, a: { completed: 0, avg_progress: 50, at_risk: 1 } })
      fake.tables.user_progress.push(completed(62, COURSE.a))
      expect(await inA()).toMatchObject({
        totals: { completions: 1, completion_rate: 100, avg_progress: 100 },
        a: { completed: 1, avg_progress: 100, at_risk: 0 },
      })
    })

    it('the learner’s browser saying 100% does not make it so', async () => {
      school({ course_enrollments: [{ id: uuid(70), user_id: PUPIL, course_id: COURSE.a, progress_percentage: 100 }] })
      expect((await inA()).totals).toMatchObject({ completions: 0, avg_progress: 0 })
    })

    it('a quiz added to a finished lesson has to be passed before anybody is complete', async () => {
      school({
        user_progress: [completed(61, COURSE.a), completed(62, COURSE.a)],
        quizzes: [{ id: uuid(80), lesson_id: uuid(62), questions: [{ question: 'Q' }], created_at: daysAgo(9) }],
        quiz_attempts: [{ id: uuid(81), user_id: PUPIL, lesson_id: uuid(62), passed: false, score_percentage: 50 }],
      })
      expect(await inA()).toMatchObject({ totals: { completions: 0, avg_progress: 50 }, a: { completed: 0 } })
      fake.tables.quiz_attempts.push({ id: uuid(82), user_id: PUPIL, lesson_id: uuid(62), passed: true, score_percentage: 60, created_at: daysAgo(1) })
      expect((await inA()).totals).toMatchObject({ completions: 1, avg_progress: 100 })
    })

    it('with no required course nobody is complete, and the page is told why', async () => {
      school({
        user_progress: [completed(61, COURSE.a), completed(62, COURSE.a)],
        program_courses: [{ id: uuid(51), program_id: PROGRAM.a, course_id: COURSE.a, is_required: false, added_at: null }],
      })
      expect(await inA()).toMatchObject({ totals: { completions: 0, completion_rate: 0 }, a: { completed: 0, cannot_finish: true, at_risk: 0 } })
      fake.tables.program_courses = []
      expect((await inA()).a).toMatchObject({ completed: 0, cannot_finish: true, avg_progress: 0 })
    })

    it('a course added to the program later does not take back what was recorded', async () => {
      school({ cohort_members: [member(COHORT.a, { completed_at: daysAgo(3) })] })
      expect((await inA()).a).toMatchObject({ completed: 1, avg_progress: 100, cannot_finish: false })
    })

    it('a class that started this week is not at risk', async () => {
      school({ cohort_members: [member(COHORT.a, { joined_at: daysAgo(3) })] })
      expect((await inA()).a.at_risk).toBe(0)
      fake.tables.cohort_members[0].joined_at = daysAgo(20)
      expect((await inA()).a.at_risk).toBe(1)
    })

    it('nobody in a cohort has no rate', async () => {
      school({ cohort_members: [member(COHORT.a, { status: 'removed', completed_at: daysAgo(3) })] })
      const { totals } = await report()
      expect(totals).toMatchObject({ active_learners: 0, places: 0, completions: 0, completion_rate: null })
    })

    it('the totals are the sum of the cohorts', async () => {
      school({
        cohort_members: [
          member(COHORT.a, { completed_at: daysAgo(3) }),
          member(COHORT.b),
          member(COHORT.b, { user_id: uuid(42), status: 'completed' }),
          member(COHORT.b, { user_id: uuid(43) }),
          member(COHORT.b, { user_id: uuid(44), status: 'withdrawn' }),
        ],
      })
      const { totals, cohorts } = await report()
      const sum = (key: string) => cohorts.reduce((n: number, c: Record<string, number>) => n + c[key], 0)
      expect(totals).toMatchObject({ active_learners: 3, places: 4, completions: 2, completion_rate: 50 })
      expect([sum('active_members'), sum('completed')]).toEqual([totals.places, totals.completions])
    })
  })

  it.each([
    'programs',
    'courses',
    'cohorts',
    'program_courses',
    'cohort_members',
    'certificates',
    'lessons',
    'user_progress',
  ])('is an error, not a 0, when %s cannot be read', async (table) => {
    school({})
    expect((await report()).status).toBe(200)
    fake.failing.add(table)
    expect((await report()).status).toBe(500)
  })

  it('reads every row of every table, in lists short enough to send', async () => {
    const many = Array.from({ length: 230 }, (_, i) => i)
    const pupils = many.map((i) => uuid(5000 + i))
    school({
      programs: many.map((i) => ({ id: uuid(6000 + i), institution_id: SCHOOL, name: `P${i}`, status: 'active' })),
      cohorts: many.map((i) => ({ id: uuid(7000 + i), program_id: uuid(6000 + i), name: `C${i}`, status: 'active' })),
      program_courses: many.map((i) => ({ id: uuid(8000 + i), program_id: uuid(6000 + i), course_id: uuid(9000 + i), is_required: true, added_at: null })),
      courses: many.map((i) => ({ id: uuid(9000 + i), institution_id: SCHOOL, title: `K${i}`, status: 'published' })),
      cohort_members: many.map((i) => member(uuid(7000 + i), { user_id: pupils[i] })),
      certificates: many.map((i) => certificate({ user_id: pupils[i], course_id: uuid(9000 + i) })),
      // Each course has two lessons, and each pupil did the first.
      lessons: many.flatMap((i) => [0, 1].map((n) => ({ id: uuid(11000 + 2 * i + n), course_id: uuid(9000 + i) }))),
      user_progress: many.map((i) => ({
        id: uuid(10000 + i),
        user_id: pupils[i],
        lesson_id: uuid(11000 + 2 * i),
        course_id: uuid(9000 + i),
        completed_at: daysAgo(1),
      })),
    })
    fake.maxRows = 50
    const { totals, cohorts } = await report()
    expect(totals).toMatchObject({
      programs: 230,
      cohorts: 230,
      courses: 230,
      published_courses: 230,
      active_learners: 230,
      places: 230,
      certificates: 230,
      avg_progress: 50,
    })
    expect(cohorts).toHaveLength(230)
    expect(fake.longestIdList).toBeLessThanOrEqual(100)
  })
})

describe('the admin routes', () => {
  const ADMIN = uuid(1)
  const admin = (more: FakeRow = {}): FakeRow => ({
    id: ADMIN,
    is_super_admin: true,
    status: 'active',
    role: 'learner',
    created_at: daysAgo(90),
    ...more,
  })
  const routes = { analytics, stats, metrics }

  beforeEach(() => {
    fake.userId = ADMIN
    fake.tables = { users: [admin()] }
  })

  it.each(Object.entries(routes))('%s: a super admin with an active account only', async (name, get) => {
    const status = async () => (await get(ask(`/api/admin/${name}`))).status
    expect(await status()).toBe(200)
    for (const closed of ['suspended', 'deactivated', 'soft_deleted']) {
      fake.tables.users = [admin({ status: closed })]
      expect(await status(), closed).toBe(403)
    }
    fake.tables.users = [admin({ is_super_admin: false })]
    expect(await status()).toBe(403)
    fake.tables.users = []
    expect(await status()).toBe(403)
    fake.userId = null
    expect(await status()).toBe(401)
  })

  it('certificates: a program award has the name of its program, searched for or not', async () => {
    const row = { course: null, program: null, revoked_at: null, issued_at: daysAgo(1), user: { full_name: 'Ada', email: 'ada@example.com' } }
    fake.tables.certificates = [
      { ...row, id: uuid(20), certificate_number: 'CERT-1', kind: 'program', program: { name: 'Digital skills' }, grade_percentage: null },
      { ...row, id: uuid(21), certificate_number: 'SABITEK-1', kind: 'course', course: { title: 'Maths' }, grade_percentage: 65, issued_at: daysAgo(2) },
    ]
    for (const query of ['', '?search=ada']) {
      const { certificates } = await (await adminCertificates(ask(`/api/admin/certificates${query}`))).json()
      expect(certificates.map((one: { course_title: string }) => one.course_title)).toEqual(['Digital skills', 'Maths'])
    }
  })

  it('analytics: active users are among the users counted', async () => {
    const GONE = uuid(2)
    const recent = { enrolled_at: daysAgo(2), completed_at: null, course_id: uuid(9) }
    fake.tables = {
      users: [admin(), { id: GONE, status: 'soft_deleted', created_at: daysAgo(90) }],
      course_enrollments: [
        { id: uuid(10), user_id: ADMIN, ...recent },
        { id: uuid(11), user_id: GONE, ...recent },
      ],
      user_progress: [
        { id: uuid(12), user_id: ADMIN, completed_at: daysAgo(0) },
        { id: uuid(13), user_id: GONE, completed_at: daysAgo(0) },
      ],
    }
    const { metrics: m } = await (await analytics(ask('/api/admin/analytics?days=30'))).json()
    expect(m.totalUsers).toBe(1)
    expect(m.activeUsers).toEqual({ dau: 1, wau: 1, mau: 1 })
  })

  it('analytics: the ten courses most people are in, before and after the database counts them', async () => {
    fake.tables.courses = Array.from({ length: 12 }, (_, i) => ({ id: uuid(20 + i), title: `Course ${i}`, thumbnail_url: null }))
    fake.tables.course_enrollments = fake.tables.courses.flatMap((course, i) =>
      Array.from({ length: i + 1 }, (_, n) => ({ id: uuid(1000 + i * 20 + n), user_id: ADMIN, course_id: course.id, enrolled_at: daysAgo(90), completed_at: null }))
    )
    const popular = async () => {
      const { popularCourses, metrics: m } = await (await analytics(ask('/api/admin/analytics?days=30'))).json()
      return { popularCourses, courses: m.coursesWithEnrollments }
    }
    const before = await popular()
    expect(before.courses).toBe(12)
    expect(before.popularCourses).toHaveLength(10)
    expect(before.popularCourses[0]).toEqual({ id: uuid(31), title: 'Course 11', thumbnail: '', enrollments: 12 })

    const rpc = vi.spyOn(fakeClient, 'rpc')
    rpc.mockResolvedValue({ data: { courses: before.popularCourses, courses_with_enrollments: 12 }, error: null })
    fake.tables.course_enrollments = []
    expect(await popular()).toEqual(before)
    expect(rpc).toHaveBeenCalledWith('popular_courses', { p_limit: 10 })
    // A figure that cannot be read is not shown as nothing.
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } })
    expect((await analytics(ask('/api/admin/analytics'))).status).toBe(500)
    rpc.mockRestore()
  })

  const enrolments = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: uuid(100 + i),
      user_id: ADMIN,
      course_id: uuid(9),
      enrolled_at: daysAgo(3),
      completed_at: null,
    }))
  const counted = async () =>
    (await (await analytics(ask('/api/admin/analytics?days=30'))).json()).metrics.newEnrollments

  it('analytics: every row counts, however few the database hands over at a time', async () => {
    fake.tables.course_enrollments = enrolments(230)
    fake.maxRows = 50
    expect(await counted()).toBe(230)
  })

  it('analytics: rows removed while reading make no other row go missing', async () => {
    fake.tables.course_enrollments = enrolments(1500)
    // The first ten are deleted after the first page: the rest shift up by ten.
    fake.afterRead = (table) => {
      if (table !== 'course_enrollments') return
      fake.afterRead = null
      fake.tables.course_enrollments = enrolments(1500).slice(10)
    }
    // Read once each: the ten before they went, and all that are still there.
    expect(await counted()).toBe(1500)
  })

  it('stats: still answers a dashboard opened before this release', async () => {
    fake.tables.courses = [
      { id: uuid(9), status: 'published' },
      { id: uuid(10), status: 'draft' },
    ]
    const body = await (await stats(ask('/api/admin/stats'))).json()
    // What the old page reads without checking.
    expect(body.mau.value).toBeNull()
    expect(body.activeCourses).toEqual({ value: 1, total: 2 })
    for (const key of ['totalUsers', 'totalEnrollments', 'totalCertificates']) {
      expect(typeof body[key].value).toBe('number')
    }
  })
})

describe('the cohort routes', () => {
  const COHORT = uuid(5)
  const params = { params: Promise.resolve({ id: COHORT }) }
  const learner = (n: number, more: FakeRow = {}): FakeRow => ({
    id: uuid(100 + n),
    cohort_id: COHORT,
    user_id: uuid(200 + n),
    status: 'active',
    joined_at: daysAgo(30),
    completed_at: null,
    ...more,
  })
  const overview = async () => (await cohort(ask(`/api/cohorts/${COHORT}`), params)).json()
  const list = async () => (await cohortMembers(ask(`/api/cohorts/${COHORT}/members`), params)).json()

  beforeEach(() => {
    const row = { id: uuid(6), institution_id: uuid(7) }
    fake.userId = uuid(1)
    fake.tables = {
      cohorts: [{ id: COHORT, program_id: row.id, program: row }],
      programs: [row],
      institution_members: [{ id: uuid(8), institution_id: uuid(7), user_id: uuid(1), role: 'institution_admin', status: 'active' }],
      program_courses: [{ id: uuid(9), program_id: row.id, course_id: uuid(10), is_required: true }],
      lessons: [1, 2, 3, 4, 5].map((n) => ({ id: uuid(20 + n), course_id: uuid(10) })),
      cohort_members: [learner(1), learner(2)],
      user_progress: [1, 2, 3, 4].map((n) => ({
        id: uuid(30 + n), user_id: uuid(201), lesson_id: uuid(20 + n), course_id: uuid(10), completed_at: daysAgo(1),
      })),
      users: [
        { id: uuid(201), full_name: 'A', email: 'a@example.com' },
        { id: uuid(202), full_name: 'B', email: 'b@example.com' },
      ],
    }
  })
  const progress = (members: { id: string; progress_pct: number | null }[]) =>
    Object.fromEntries(members.map((m) => [m.id, m.progress_pct]))

  it('show real progress, a learner who has not started as 0', async () => {
    const expected = { [uuid(101)]: 80, [uuid(102)]: 0 }
    const body = await overview()
    expect(progress(body.cohort_members)).toEqual(expected)
    expect(body.stats.average_progress).toBe(40)
    expect(progress((await list()).members)).toEqual(expected)
  })

  it.each(['user_progress', 'program_courses'])('still open, without progress, when %s cannot be read', async (table) => {
    fake.failing.add(table)
    const missing = { [uuid(101)]: null, [uuid(102)]: null }
    const body = await overview()
    expect(progress(body.cohort_members)).toEqual(missing)
    expect(body.stats).toMatchObject({ member_count: 2, average_progress: null, completed_count: null })
    const listed = await list()
    expect(progress(listed.members)).toEqual(missing)
    expect(listed.counts.completed).toBeNull()
    const finished = await cohortMembers(ask(`/api/cohorts/${COHORT}/members?status=completed`), params)
    expect(finished.status).toBe(500)
  })

  it('are missing, not zero, when the members themselves could not be read', async () => {
    fake.failing.add('cohort_members')
    expect((await overview()).stats).toMatchObject({ completed_count: null, average_progress: null })
  })

  it('count a learner the nightly job marked as finished, who is still active', async () => {
    fake.tables.cohort_members = [
      learner(1, { completed_at: daysAgo(1) }),
      learner(2),
      learner(3, { status: 'completed' }),
      learner(4, { status: 'removed', completed_at: daysAgo(1) }),
    ]
    expect((await overview()).stats.completed_count).toBe(2)
  })

  it('count and list a learner who finished today, before the nightly job', async () => {
    fake.tables.user_progress.push({ id: uuid(35), user_id: uuid(201), lesson_id: uuid(25), course_id: uuid(10), completed_at: daysAgo(0) })
    expect((await overview()).stats).toMatchObject({ completed_count: 1, average_progress: 50, cannot_finish: false })
    expect((await list()).counts).toMatchObject({ active: 2, completed: 1 })
    const finished = await (await cohortMembers(ask(`/api/cohorts/${COHORT}/members?status=completed`), params)).json()
    expect(finished.members.map((m: { id: string }) => m.id)).toEqual([uuid(101)])
    expect(finished.pagination).toEqual({ page: 1, limit: 20, total: 1, total_pages: 1 })
  })
})

describe('who is offered the program editor', () => {
  it.each([
    ['institution_admin', true],
    ['program_manager', true],
    ['facilitator', false],
    ['instructor', false],
    ['viewer', false],
    [null, false],
  ])('%s: %s', async (role, allowed) => {
    fake.userId = uuid(1)
    fake.tables = {
      programs: [{ id: uuid(5), institution_id: uuid(6), name: 'P', visibility: 'public' }],
      institution_members: role
        ? [{ id: uuid(7), institution_id: uuid(6), user_id: uuid(1), role, status: 'active' }]
        : [],
    }
    const res = await program(ask(`/api/programs/${uuid(5)}`), { params: Promise.resolve({ id: uuid(5) }) })
    expect((await res.json()).can_manage).toBe(allowed)
  })
})

describe('a signed-out visitor on a protected page', () => {
  const sentTo = async (path: string) => {
    const location = new URL((await middleware(new NextRequest(`https://www.sabitek.app${path}`))).headers.get('location')!)
    expect(location.origin).toBe('https://www.sabitek.app')
    expect(location.pathname).toBe('/auth/login')
    return location.searchParams.get('redirect')
  }

  it('goes to sign-in with the way back, its query included', async () => {
    expect(await sentTo('/dashboard/quizzes')).toBe('/dashboard/quizzes')
    expect(await sentTo('/admin/users?status=active&page=2')).toBe('/admin/users?status=active&page=2')
  })

  it('without one that is too long to keep', async () => {
    expect(await sentTo(`/admin?x=${'a'.repeat(600)}`)).toBeNull()
  })
})
