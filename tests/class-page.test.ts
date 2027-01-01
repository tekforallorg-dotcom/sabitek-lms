import { createElement } from 'react'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, fakeClient, resetFake, uuid, type FakeRow } from './fake-supabase'
import { renderPage } from './render-page'

const { CLASS, PROGRAM, USER, router, toasts } = vi.hoisted(() => ({
  CLASS: '00000000-0000-4000-8000-000000000004',
  PROGRAM: '00000000-0000-4000-8000-000000000003',
  USER: { id: '00000000-0000-4000-8000-000000000002' },
  router: { push: () => {} },
  toasts: [] as string[],
}))
vi.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: fakeClient, supabaseAdminUntyped: fakeClient }))
vi.mock('@/lib/supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'token' } } }) } },
}))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: USER, loading: false }) }))
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useParams: () => ({ id: CLASS }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({ default: 'a' }))
vi.mock('@/components/qr/QrStudio', () => ({ default: () => null }))
vi.mock('@/components/ui/toast', () => ({
  toast: { error: (m: string) => toasts.push(m), success: (m: string) => toasts.push(m) },
}))

import ClassPage from '@/app/institution/cohorts/[id]/page'
import { GET as cohort } from '@/app/api/cohorts/[id]/route'
import { GET as members } from '@/app/api/cohorts/[id]/members/route'

/** What the page asked for, and what is answered with an error or not yet. */
let asked: string[]
let failing: (path: string) => boolean
let held: ((path: string) => boolean) | null
let invites: { id: string }[]
let page: ReturnType<typeof renderPage>

const params = { params: Promise.resolve({ id: CLASS }) }
const asks = (part: string) => asked.filter((path) => path.includes(part))
const lists = () => asks('/members?').filter((path) => path.includes('limit=50'))

function classOf(n: number, more: (i: number) => FakeRow = () => ({})) {
  const pupils = Array.from({ length: n }, (_, i) => i + 1)
  fake.tables.cohort_members = pupils.map((i) => ({
    id: uuid(1000 + i), cohort_id: CLASS, user_id: uuid(5000 + i), status: 'active',
    joined_at: '2026-10-01T09:00:00+00:00', completed_at: null, ...more(i),
  }))
  fake.tables.users = pupils.map((i) => ({
    id: uuid(5000 + i), full_name: `Pupil ${String(i).padStart(3, '0')}`, email: `p${i}@school.example`,
  }))
}

async function open() {
  page = renderPage(createElement(ClassPage))
  await vi.waitFor(() => expect(page.text()).toContain('Seat Limit'))
  await vi.waitFor(() => expect(lists().length).toBeGreaterThan(0))
}
const see = (text: string) => vi.waitFor(() => expect(page.text()).toContain(text), { timeout: 3000 })
/** Long enough for a request nobody should make to have been made. */
const settle = () => new Promise((done) => setTimeout(done, 80))

beforeEach(() => {
  resetFake()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  asked = []
  failing = () => false
  held = null
  invites = []
  toasts.length = 0
  fake.userId = USER.id
  const program = { id: PROGRAM, institution_id: uuid(1), name: 'Digital skills' }
  fake.tables = {
    programs: [program],
    cohorts: [{ id: CLASS, program_id: PROGRAM, program, name: 'JSS 2', status: 'active', enrollment_mode: 'invite_only' }],
    institution_members: [
      { id: uuid(6), institution_id: uuid(1), user_id: USER.id, role: 'institution_admin', status: 'active' },
    ],
  }
  vi.stubGlobal('fetch', async (path: string) => {
    asked.push(path)
    while (held?.(path)) await new Promise((done) => setTimeout(done, 5))
    if (failing(path)) return new Response('{}', { status: 500 })
    const url = new URL(path, 'https://www.sabitek.app')
    const request = new NextRequest(url, { headers: { authorization: 'Bearer token' } })
    if (url.pathname.endsWith('/members')) return members(request, params)
    if (url.pathname.endsWith('/invites')) {
      const from = (Number(url.searchParams.get('page')) - 1) * 100
      return Response.json({ invites: invites.slice(from, from + 100), total: invites.length })
    }
    if (url.pathname.endsWith('/today')) return Response.json({ courses: [], today: null, pupils: 0, opened: 0, finished: 0 })
    return cohort(request, params)
  })
})
afterEach(() => {
  page.close()
  vi.unstubAllGlobals()
})

describe('the members list', () => {
  it('goes through a class of 132 with Next and Previous', async () => {
    classOf(132)
    await open()
    page.press('Members')
    await see('Showing 1 to 50 of 132')
    page.press('Next')
    await see('Showing 51 to 100 of 132')
    page.press('Next')
    await see('Showing 101 to 132 of 132')
    expect(page.text()).toContain('Pupil 132')
    expect(page.button('Next').props.disabled).toBe(true)
    page.press('Previous')
    await see('Showing 51 to 100 of 132')
  })

  it('a page that is gone is answered once: the last page is not asked for again', async () => {
    classOf(51)
    await open()
    page.press('Members')
    await see('Showing 1 to 50 of 51')
    fake.tables.cohort_members.pop()
    asked = []
    page.press('Next')
    await vi.waitFor(() => expect(page.text()).not.toContain('Showing'))
    // A second request would now hide the page that came.
    failing = (path) => path.includes('/members?')
    await settle()
    expect(lists()).toHaveLength(1)
    expect(page.text()).toContain('Pupil 050')
  })
})

describe('the export button', () => {
  it('waits until the list is of what is typed', async () => {
    classOf(60)
    await open()
    page.press('Members')
    await see('Showing 1 to 50 of 60')
    const ready = () => !page.button('Export CSV').props.disabled
    expect(ready()).toBe(true)

    held = (path) => path.includes('search=')
    page.type('Search members...', 'pupil 05')
    await vi.waitFor(() => expect(ready()).toBe(false))
    // The search has been sent, and its answer is not here yet.
    await vi.waitFor(() => expect(asks('search=')).toHaveLength(1))
    expect(ready()).toBe(false)
    held = null
    await vi.waitFor(() => expect(ready()).toBe(true))
    expect(page.text()).not.toContain('Pupil 001')
  })
})

describe('the people waiting for approval, on the overview', () => {
  it('come from the list when it holds the whole class', async () => {
    classOf(5, (i) => (i > 3 ? { status: 'pending_approval' } : {}))
    failing = (path) => path.includes('status=pending_approval')
    await open()
    await see('Pending Approvals')
    await settle()
    expect(page.text()).toContain('Pupil 004')
    expect(page.text()).toContain('Pupil 005')
    expect(asks('status=pending_approval')).toEqual([])
  })

  it('are asked for in a larger class, and a failure says so and can be tried again', async () => {
    classOf(60, (i) => (i > 58 ? { status: 'pending_approval' } : {}))
    failing = (path) => path.includes('status=pending_approval')
    await open()
    await see('The people waiting could not be loaded.')
    failing = () => false
    page.press('Try again')
    await see('Pupil 060')
    expect(page.text()).not.toContain('could not be loaded')
  })

  it('are not replaced by the slow answer to an earlier try', async () => {
    classOf(60, (i) => (i > 58 ? { status: 'pending_approval' } : {}))
    failing = (path) => path.includes('status=pending_approval')
    await open()
    await see('The people waiting could not be loaded.')

    // The retry reads both people, then its answer is slow to arrive.
    failing = () => false
    const answered = fetch
    let arrive = () => {}
    const slow = new Promise<void>((done) => { arrive = done })
    let read = false
    vi.stubGlobal('fetch', async (path: string) => {
      const answer = await answered(path)
      if (!read && path.includes('status=pending_approval')) {
        read = true
        await slow
      }
      return answer
    })
    page.press('Try again')
    await vi.waitFor(() => expect(read).toBe(true))

    fake.tables.cohort_members[58].status = 'active'
    page.press('Members')
    await settle()
    page.press('Overview')
    await see('Pupil 060')
    arrive()
    await settle()
    expect(page.text()).toContain('Pupil 060')
    expect(page.text()).not.toContain('Pupil 059')
  })
})

describe('the invite links', () => {
  const link = (i: number) => ({
    id: uuid(7000 + i), token: `token-${String(i).padStart(8, '0')}`, status: 'ACTIVE', expires_at: null,
    max_uses: null, use_count: 0, created_at: '2026-10-01T09:00:00+00:00', join_url: `https://x/${i}`, is_usable: true,
  })

  it('stay on the page when loading them again fails', async () => {
    classOf(5)
    invites = Array.from({ length: 130 }, (_, i) => link(i))
    await open()
    page.press('Invite')
    await see('130 active')
    page.press('Overview')
    await see('Seat Limit')
    // The first page comes, the second does not.
    failing = (path) => path.includes('/invites?') && path.includes('page=2')
    page.press('Invite')
    await see('The invite links could not be loaded')
    expect(page.text()).toContain('130 active')
    failing = () => false
    page.press('Try again')
    await vi.waitFor(() => expect(page.text()).not.toContain('could not be loaded'))
    expect(page.text()).toContain('130 active')
  })

  it('are not said to be none when they could not be loaded', async () => {
    classOf(5)
    failing = (path) => path.includes('/invites?')
    await open()
    page.press('Invite')
    await see('The invite links could not be loaded')
    expect(page.text()).not.toContain('No active invite links yet')
  })
})
