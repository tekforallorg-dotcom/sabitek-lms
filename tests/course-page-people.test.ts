// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The course page on a shared computer: one person after the other, with answers that come late. */
const { auth, router, asked, rest, toasts } = vi.hoisted(() => ({
  auth: { user: { id: 'ada' } as { id: string } | null, loading: false },
  router: { push: vi.fn() },
  asked: [] as { path: string; by: string | undefined; answer: (data: unknown) => void }[],
  rest: { enrols: null as null | Promise<unknown>, certificate: {} as Record<string, string>, late: null as null | Promise<void> },
  toasts: [] as string[],
}))
vi.mock('next/navigation', () => ({ useRouter: () => router, useParams: () => ({ slug: 'maths' }), useSearchParams: () => new URLSearchParams() }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => auth }))
vi.mock('@/components/ui/toast', () => ({ toast: { success: (text: string) => toasts.push(text) } }))
vi.mock('@/lib/ask-server', () => ({
  askServer: (path: string) => new Promise((done) => asked.push({ path, by: auth.user?.id, answer: (data) => done({ kind: 'ok', data }) })),
}))
vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: auth.user && { access_token: 't', user: auth.user } } }) },
    from: (table: string) => {
      let who = ''
      const chain = {
        select: () => chain,
        eq: (column: string, value: string) => { if (column === 'user_id') who = value; return chain },
        maybeSingle: async () => { await rest.late; return { data: rest.certificate[who] ? { id: rest.certificate[who] } : null } },
        insert: () => (table === 'course_enrollments' && rest.enrols ? rest.enrols : Promise.resolve({ error: null })),
      }
      return chain
    },
  },
}))
import CoursePage from '@/app/courses/[slug]/page'

const course = (change: Record<string, unknown> = {}) => ({
  course: { id: 'c', title: 'Maths', instructor_id: 'cole', instructor: { full_name: 'Mr Cole' } },
  modules: [], lessons: [1, 2, 3].map((n) => ({ id: `l${n}`, title: `Lesson ${n}`, slug: `l${n}`, lesson_order: n, content_type: 'text' })),
  isEnrolled: true, accessResult: { hasAccess: true, accessType: 'free' }, completedLessonIds: [], quizLessonIds: [], passedLessonIds: [], ...change,
})

let root: Root
let box: HTMLElement
const draw = () => act(async () => root.render(createElement(CoursePage)))
const become = (id: string | null) => {
  auth.user = id ? { id } : null
  return draw()
}
const press = (name: string) => act(async () => Array.from(box.querySelectorAll('button')).find((one) => one.textContent!.startsWith(name))!.click())
const answer = (at: number, data: unknown) => act(async () => asked[at].answer(data))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  asked.length = toasts.length = 0
  router.push.mockClear()
  Object.assign(rest, { enrols: null, certificate: {}, late: null })
  auth.user = { id: 'ada' }
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.unstubAllGlobals()
})

describe('the course page, one person after the other', () => {
  it('nothing of the last person is there while the next one waits, and theirs is asked for', async () => {
    await draw()
    await answer(0, course({ completedLessonIds: ['l1', 'l2'] }))
    expect(box.textContent).toContain('You’ve finished 2 of 3 lessons.')
    await become('bola')
    expect(box.textContent).not.toMatch(/finished|Lesson 1|Continue/)
    expect(asked.map((one) => one.by)).toEqual(['ada', 'bola'])
    await answer(1, course({ isEnrolled: false }))
    expect(box.textContent).toContain('This course has 3 lessons.')
    expect(box.textContent).toContain('Enroll')
  })

  it('an answer for the last person that comes after the switch, before or after the next one’s, is thrown away', async () => {
    for (const late of ['before', 'after']) {
      asked.length = 0
      await become('ada')
      await become('bola')
      const [ada, bola] = [asked.findIndex((one) => one.by === 'ada'), asked.findIndex((one) => one.by === 'bola')]
      if (late === 'before') await answer(ada, course({ completedLessonIds: ['l1', 'l2'] }))
      expect(box.textContent).not.toContain('2 of 3')
      await answer(bola, course({ completedLessonIds: ['l1'] }))
      if (late === 'after') await answer(ada, course({ completedLessonIds: ['l1', 'l2'] }))
      expect(box.textContent).toContain('You’ve finished 1 of 3 lessons.')
    }
  })

  it('an enrolment that arrives after the switch enrols nobody on the screen', async () => {
    let arrive!: (answer: unknown) => void
    rest.enrols = new Promise((done) => (arrive = done))
    await draw()
    await answer(0, course({ isEnrolled: false }))
    await press('Enroll')
    await become('bola')
    await answer(1, course({ isEnrolled: false }))
    await act(async () => arrive({ error: null }))
    expect(box.textContent).toContain('Enroll')
    expect(box.textContent).not.toContain('Start learning')
    expect(toasts).toEqual([])
  })

  it('a certificate is its owner’s: asked for the next person and not kept from the last', async () => {
    let arrive!: () => void
    rest.late = new Promise((done) => (arrive = done))
    rest.certificate = { ada: 'adas' }
    const all = course({ completedLessonIds: ['l1', 'l2', 'l3'] })
    await draw()
    await answer(0, all)
    await become('bola')
    await answer(1, all)
    await act(async () => arrive())
    expect(box.textContent).toContain('Get certificate')
    expect(box.textContent).not.toContain('View certificate')
  })

  it('signed out: what strangers see', async () => {
    await draw()
    await answer(0, course({ completedLessonIds: ['l1'] }))
    await become(null)
    await answer(1, course({ isEnrolled: false }))
    expect(box.textContent).not.toMatch(/finished/)
    await press('Enroll')
    expect(router.push).toHaveBeenLastCalledWith('/auth/login')
  })
})
