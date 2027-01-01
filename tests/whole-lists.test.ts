import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, fakeClient, resetFake, uuid, type FakeRow } from './fake-supabase'

vi.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: fakeClient, supabaseAdminUntyped: fakeClient }))

import { GET as members } from '@/app/api/cohorts/[id]/members/route'
import { GET as cohort } from '@/app/api/cohorts/[id]/route'
import { GET as cohorts } from '@/app/api/cohorts/route'
import { GET as programs } from '@/app/api/programs/route'
import { MEMBERS_PER_PAGE, memberListPath, showingRange, type MemberListAnswer } from '@/lib/cohorts/member-list'
import { everyPage, MOST_PER_PAGE } from '@/lib/every-page'

const SCHOOL = uuid(1)
const STAFF = uuid(2)
const PROGRAM = uuid(3)
const CLASS = uuid(4)
const OTHER_CLASS = uuid(5)

type Member = { id: string; status: string; user: { full_name: string | null; email: string } }
type Ask = { page?: number; limit?: number; status?: string; search?: string }

const ask = (path: string) =>
  new NextRequest(`https://www.sabitek.app${path}`, { headers: { authorization: 'Bearer token' } })
const params = { params: Promise.resolve({ id: CLASS }) }

/** What the page sends for one page of the list. */
const request = (a: Ask = {}) =>
  members(
    ask(memberListPath(CLASS, { page: 1, limit: MEMBERS_PER_PAGE, status: 'all', search: '', ...a })),
    params
  )
async function list(a?: Ask): Promise<MemberListAnswer<Member>> {
  const res = await request(a)
  expect(res.status).toBe(200)
  return res.json()
}
async function walk(a: Ask = {}): Promise<Member[]> {
  const first = await list(a)
  const seen = [...first.members]
  for (let page = 2; page <= first.pagination.total_pages; page++) seen.push(...(await list({ ...a, page })).members)
  return seen
}
/** The rows of the members file. */
const file = (a: Ask = {}) =>
  everyPage(async (page) => {
    const answer = await list({ ...a, page, limit: MOST_PER_PAGE })
    return { rows: answer.members, total: answer.pagination.total }
  })
const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort()

const memberId = (n: number) => uuid(1000 + n)
/** Pupil 001 to n, stored in another order than their names; `more` changes some of them. */
function classOf(n: number, more: (i: number) => { member?: FakeRow; user?: FakeRow } = () => ({})) {
  const pupils = Array.from({ length: n }, (_, k) => ((k * 7) % n) + 1)
  fake.tables.cohort_members = pupils.map((i) => ({
    id: memberId(i),
    cohort_id: CLASS,
    user_id: uuid(5000 + i),
    status: 'active',
    joined_at: '2026-10-01T09:00:00+00:00',
    completed_at: null,
    ...more(i).member,
  }))
  fake.tables.users = pupils.map((i) => ({
    id: uuid(5000 + i),
    full_name: `Pupil ${String(i).padStart(3, '0')}`,
    email: `p${i}@school.example`,
    ...more(i).user,
  }))
}

beforeEach(() => {
  resetFake()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  fake.userId = STAFF
  const program = { id: PROGRAM, institution_id: SCHOOL, name: 'Digital skills' }
  fake.tables = {
    programs: [program],
    cohorts: [{ id: CLASS, program_id: PROGRAM, program }],
    institution_members: [
      { id: uuid(6), institution_id: SCHOOL, user_id: STAFF, role: 'program_manager', status: 'active' },
    ],
  }
})

describe('a class list', () => {
  it('a class of 45 is one page', async () => {
    classOf(45)
    const { members: page, pagination } = await list()
    expect(ids(page)).toEqual(ids(fake.tables.cohort_members as { id: string }[]))
    expect(pagination).toEqual({ page: 1, limit: 50, total: 45, total_pages: 1 })
  })

  it('a class of 132 is three, by name, with everyone on one of them', async () => {
    classOf(132)
    const seen = await walk()
    expect(seen.map((m) => m.id)).toEqual(Array.from({ length: 132 }, (_, i) => memberId(i + 1)))
    expect(showingRange((await list({ page: 3 })).pagination)).toBe('Showing 101 to 132 of 132')
  })

  it('people with the same name, or none, are on one page each too', async () => {
    classOf(132, (i) => ({ user: { full_name: i % 3 ? 'Amina Bello' : null } }))
    const seen = await walk()
    expect(seen).toHaveLength(132)
    expect(new Set(ids(seen)).size).toBe(132)
    expect(seen.slice(-44).every((m) => m.user.full_name === null)).toBe(true)
  })

  it('a search finds someone who would be on page 3, by name or email address', async () => {
    classOf(132)
    for (const search of ['pupil 130', ' Pupil 130 ', 'P130@SCHOOL']) {
      const answer = await list({ search })
      expect(answer.members.map((m) => m.id), search).toEqual([memberId(130)])
      expect(answer.pagination).toMatchObject({ total: 1, total_pages: 1 })
    }
    expect((await list({ search: 'pupil' })).pagination).toMatchObject({ total: 132, total_pages: 3 })
    expect((await list({ search: 'nobody' })).members).toEqual([])
  })

  it('a search is taken as it is typed, whatever is in it', async () => {
    const names = [
      'Bello, Amina', 'Ann (Annie) Obi', '100% Ade', 'a_b', 'back\\slash', 'the "Boss"',
      'Star *', 'J. Obi', 'a+b', 'why?', '^up', '$5', '[x]', '{y}', 'p|q', "O'Brien-Eze: a.k.a. #1 & co",
    ]
    classOf(132, (i) => (names[i - 1] ? { user: { full_name: names[i - 1] } } : {}))
    const wanted = [['Bello, A', 1], ['(annie)', 2], ['%', 3], ['_', 4], ['\\', 5], ['"boss"', 6],
      ['*', 7], ['j.', 8], ['+', 9], ['?', 10], ['^', 11], ['$', 12], ['[', 13], ['}', 14], ['|', 15],
      ["o'brien-eze: a.k.a. #1 & co", 16]] as const
    for (const [search, n] of wanted) {
      expect((await list({ search })).members.map((m) => m.id), search).toEqual([memberId(n)])
    }
    expect((await list({ search: 'x,status.eq.active' })).members).toEqual([])
  })

  it('a status is looked for in the whole class, together with the search', async () => {
    // 60 invited, 5 waiting, 2 finished (one still marked active), the rest active.
    classOf(132, (i) => ({
      member:
        i <= 60 ? { status: 'invited' }
        : i > 127 ? { status: 'pending_approval' }
        : i === 127 ? { status: 'completed' }
        : i === 126 ? { completed_at: '2026-12-01T09:00:00+00:00' }
        : {},
    }))
    const invited = await walk({ status: 'invited' })
    expect(invited).toHaveLength(60)
    expect(new Set(ids(invited)).size).toBe(60)
    expect((await list({ status: 'invited' })).pagination).toMatchObject({ total: 60, total_pages: 2 })
    expect((await list({ status: 'pending_approval' })).pagination.total).toBe(5)
    expect(ids((await list({ status: 'completed' })).members)).toEqual([memberId(126), memberId(127)])
    expect((await list({ status: 'invited', search: 'pupil 05' })).pagination.total).toBe(10)

    // The figures on the tabs are of the class, whatever is asked for.
    for (const a of [{}, { page: 3 }, { status: 'completed' }, { search: 'pupil 130' }]) {
      expect((await list(a)).counts).toEqual({
        all: 132, active: 66, invited: 60, pending_approval: 5, completed: 2, removed: 0, withdrawn: 0,
      })
    }
  })

  it('has only this class in it', async () => {
    classOf(45)
    fake.tables.cohort_members.push({ id: uuid(9), cohort_id: OTHER_CLASS, user_id: uuid(5001), status: 'active' })
    const { pagination, counts } = await list()
    expect([pagination.total, counts.all]).toEqual([45, 45])
  })

  it('a page that is no longer there gives the last one', async () => {
    classOf(60)
    const { members: page, pagination } = await list({ page: 3 })
    expect(pagination.page).toBe(2)
    expect(page).toHaveLength(10)
  })

  it('no more than 100 at a time', async () => {
    classOf(132)
    expect((await list({ limit: 100 })).members).toHaveLength(100)
    expect((await request({ limit: 101 })).status).toBe(400)
    expect((await request({ limit: 5000 })).status).toBe(400)
  })

  it('an error, not an empty class, when it cannot be read', async () => {
    classOf(45)
    fake.failing.add('cohort_members')
    expect((await request()).status).toBe(500)
  })

  it('is for active members of the organisation only', async () => {
    classOf(45)
    const staff = fake.tables.institution_members[0]
    fake.tables.institution_members = [{ ...staff, status: 'removed' }]
    expect((await request()).status).toBe(403)
    fake.tables.institution_members = [{ ...staff, institution_id: uuid(99) }]
    expect((await request()).status).toBe(403)
    // A pupil of the class, who does not work there.
    fake.userId = uuid(5001)
    expect((await request()).status).toBe(403)
    fake.userId = null
    expect((await request()).status).toBe(401)
  })
})

describe('the members file', () => {
  it.each([45, 132, 200, 230])('has every member of a class of %i, once', async (n) => {
    classOf(n)
    const rows = await file()
    expect(rows.map((m) => m.user.full_name)).toEqual(
      Array.from({ length: n }, (_, i) => `Pupil ${String(i + 1).padStart(3, '0')}`)
    )
  })

  it('has everyone who matches the filter and the search', async () => {
    classOf(230, (i) => ({ member: { status: i % 2 ? 'active' : 'invited' } }))
    expect(await file({ status: 'invited' })).toHaveLength(115)
    expect(await file({ status: 'invited', search: 'pupil 1' })).toHaveLength(50)
    expect(await file({ search: 'nobody' })).toEqual([])
  })

  it('is what the page saves, and the page asks for members in no other way', () => {
    const page = readFileSync('app/institution/cohorts/[id]/page.tsx', 'utf8')
    expect(page).not.toMatch(/\/members\?/)
    expect(page).toMatch(
      /everyPage\([^]{0,80}loadMembers\(\{ page, limit: MOST_PER_PAGE, status: statusFilter, search: searchedFor \}\)[^]{0,120}saveMembersCSV\(matching\)/
    )
  })

  const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: String(from + i) }))

  it('is not made when someone is approved while it is read', async () => {
    classOf(102, () => ({ member: { status: 'pending_approval' } }))
    const reading = everyPage(async (page) => {
      const answer = await list({ status: 'pending_approval', page, limit: MOST_PER_PAGE })
      // Pupil 101 moves to the page already read, and pupil 1 is on it still.
      if (page === 1) fake.tables.cohort_members.find((m) => m.id === memberId(1))!.status = 'active'
      return { rows: answer.members, total: answer.pagination.total }
    })
    await expect(reading).rejects.toThrow('changed')
  })

  it('is not made when the total changes, a row comes twice, or a page is not the size it should be', async () => {
    const read = (...pages: { rows: { id: string }[]; total: number }[]) => everyPage(async (page) => pages[page - 1])
    await expect(read({ rows: rows(0, 100), total: 132 }, { rows: rows(100, 33), total: 133 })).rejects.toThrow('changed')
    await expect(read({ rows: rows(0, 100), total: 132 }, { rows: rows(99, 32), total: 132 })).rejects.toThrow('changed')
    await expect(read({ rows: rows(0, 100), total: 132 }, { rows: rows(100, 33), total: 132 })).rejects.toThrow('changed')
    await expect(read({ rows: rows(0, 46), total: 45 })).rejects.toThrow('changed')
    expect(await read({ rows: rows(0, 100), total: 132 }, { rows: rows(100, 32), total: 132 })).toHaveLength(132)
    expect(await read({ rows: [], total: 0 })).toEqual([])
  })

  it('is not made when a page fails, or when someone went missing between pages', async () => {
    await expect(
      everyPage(async (page) => {
        if (page === 2) throw new Error('down')
        return { rows: rows(0, 100), total: 132 }
      })
    ).rejects.toThrow('down')
    // Row 100 moved to page 1 after page 1 was read.
    await expect(
      everyPage(async (page) => ({ rows: page === 1 ? rows(0, 100) : rows(101, 31), total: 132 }))
    ).rejects.toThrow('changed')
    await expect(everyPage(async (page) => ({ rows: page === 1 ? rows(0, 100) : [], total: 132 }))).rejects.toThrow('changed')
  })
})

describe('other lists', () => {
  it('the cohort’s own figures count every member, past what one answer holds', async () => {
    classOf(230, (i) => ({ member: { status: i <= 30 ? 'completed' : 'active' } }))
    fake.maxRows = 100
    const { stats } = await (await cohort(ask(`/api/cohorts/${CLASS}`), params)).json()
    expect(stats).toMatchObject({ member_count: 230, completed_count: 30 })
  })

  it('a learner who does not work there gets their own row, and the figures of the class', async () => {
    classOf(45, (i) => ({ member: { status: i <= 5 ? 'completed' : 'active' } }))
    const answer = async () => (await cohort(ask(`/api/cohorts/${CLASS}`), params)).json()
    const forStaff = await answer()
    expect(forStaff.cohort_members).toHaveLength(45)

    fake.userId = uuid(5007)
    const forLearner = await answer()
    expect(forLearner.cohort_members.map((m: Member) => [m.id, m.user.full_name])).toEqual([[memberId(7), 'Pupil 007']])
    expect(forLearner.stats).toEqual(forStaff.stats)
    expect(forLearner.stats).toMatchObject({ member_count: 45, completed_count: 5 })
  })

  it('every cohort and every program, made at the same moment or not', async () => {
    const made = (n: number, more: FakeRow) =>
      Array.from({ length: 132 }, (_, i) => ({ id: uuid(n + i), created_at: '2026-10-01T09:00:00+00:00', ...more }))
    fake.tables.cohorts = made(20000, { program_id: PROGRAM })
    fake.tables.programs = [...fake.tables.programs, ...made(30000, { institution_id: SCHOOL })]
    const all = (name: 'cohorts' | 'programs', get: typeof cohorts) =>
      everyPage<{ id: string }>(async (page) => {
        const body = await (await get(ask(`/api/${name}?limit=${MOST_PER_PAGE}&page=${page}`))).json()
        return { rows: body[name], total: body.total }
      })
    expect(await all('programs', programs)).toHaveLength(133)
    // The cohorts are of the first program.
    expect(await all('cohorts', cohorts)).toHaveLength(132)
  })
})
