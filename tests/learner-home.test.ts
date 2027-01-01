/**
 * The learner's home, for the made-up learners of scripts/preview/fixtures.mjs,
 * through the real routes. Above all: whatever the button says, it leads
 * somewhere they can go on.
 */
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildWorld } from '../scripts/preview/fixtures.mjs'
import { answer } from '../scripts/preview/postgrest.mjs'
import { leadOfLearner } from '@/adaptive/blocks/next_step/learner'
import type { Go, LearnerNext } from '@/adaptive/blocks/next_step/learner.server'
import { courseSays, programSays } from '@/adaptive/blocks/my_courses/view'
import { weekSays } from '@/adaptive/blocks/this_week/view'
import type { Changed, Home, NewHome } from '@/adaptive/home'
import { wordsOf } from '@/adaptive/packs/words'
import { buildLessonSequence, computeLockMap } from '@/lib/lesson-gating'

type Row = Record<string, any> & { id: string }
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://made-up.test')
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'made-up')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'made-up')
vi.mock('next/cache', () => ({ unstable_cache: (read: unknown) => read }))
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }))
const flag = vi.hoisted(() => ({ value: true as unknown }))
vi.mock('@/lib/feature-flags', () => ({ getFlag: async (key: string) => (key === 'adaptive_home_learners' ? flag.value : false) }))

let db: Record<string, Row[]>
let people: Record<string, Row>
let down: string[] = []
/** The most rows the made-up server sends of a table, inside another row as well. It says how many there are, as the real one does when asked. */
let cap: Record<string, number> = {}
const cut = (value: unknown, name: string): unknown => {
  if (Array.isArray(value)) return value.slice(0, cap[name] ?? Infinity).map((one) => cut(one, ''))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, cut(inner, key)]))
  return value
}
let asked: string[] = []

const call = async <T>(handler: (request: NextRequest) => Promise<Response>, who: string, path: string, body?: unknown) => {
  const token = `x.${Buffer.from(JSON.stringify({ sub: people[who].id })).toString('base64url')}.x`
  const res = await handler(new NextRequest(`http://made-up.test${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) }))
  const json = await res.json()
  return { status: res.status, data: (json.data ?? json) as T & { error?: string } }
}
const home = async (who: string, query = 'device=computer') => (await call<Home>((await import('@/app/api/home/route')).GET, who, `/api/home?${query}`)).data as NewHome
const change = async (who: string, body: object) => (await call<Changed>((await import('@/app/api/home/route')).POST, who, '/api/home?device=computer', body)).data
const start = async (who: string, course_id: string) => call<{ href: string }>((await import('@/app/api/learner/start/route')).POST, who, '/api/learner/start', { course_id })
const startToday = async (who: string, cohort_id: string) => call<{ href: string }>((await import('@/app/api/learner/today/route')).POST, who, '/api/learner/today', { cohort_id })
const nextOf = (page: NewHome) => page.figures.next_step as LearnerNext
const leadOf = (page: NewHome) => leadOfLearner(nextOf(page).step, page.words)
const blocks = (page: NewHome) => page.plan.blocks.map(({ id }) => id)
const titled = (title: string, more: Partial<Row> = {}) => db.courses.find((one) => one.title === title && Object.entries(more).every(([key, value]) => one[key] === value))!

/** Would the lesson page let them in? By what its own loader sends and the locks it draws from that. */
async function opens(who: string, href: string): Promise<true | string> {
  const [, courseSlug, lessonSlug] = href.match(/^\/courses\/([^/]+)\/lessons\/([^/]+)$/) ?? []
  if (!lessonSlug) return `not a lesson: ${href}`
  const { status, data } = await call<any>((await import('@/app/api/learner/lesson-data/route')).GET, who, `/api/learner/lesson-data?courseSlug=${courseSlug}&lessonSlug=${lessonSlug}`)
  if (status !== 200) return `${status}`
  if (!data.enrollment) return 'not enrolled'
  if (data.programLock) return 'the course is locked'
  const lesson = data.lessons.find((one: Row) => one.slug === lessonSlug)
  const locks = computeLockMap(buildLessonSequence(data.lessons, data.modules), new Set(data.completedLessonIds), new Set(data.quizLessonIds), new Set(data.attempts.filter((one: Row) => one.passed).map((one: Row) => one.lesson_id)))
  return locks.get(lesson.id)?.locked ? 'the lesson is locked' : true
}
/** Presses the button, as the page does. */
async function follow(who: string, go: Go): Promise<string> {
  if ('to' in go) return go.to
  const { status, data } = 'today' in go ? await startToday(who, go.today) : await start(who, go.start)
  expect(status, data.error).toBe(200)
  return data.href
}

beforeAll(() => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const table = url.pathname.split('/').pop()!
    asked.push(table)
    if (down.includes(table)) return Response.json({ message: `${table} is down` }, { status: 500 })
    const reply = answer(db, { method: init?.method ?? 'GET', url, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return new Response(reply.status === 204 ? null : JSON.stringify((init?.method ?? 'GET') === 'GET' ? cut(reply.body, table) : reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json', ...reply.headers } })
  })
})
beforeEach(() => {
  ;({ db, people } = buildWorld() as never)
  down = []
  cap = {}
  asked = []
  flag.value = true
})
afterEach(() => void vi.restoreAllMocks())
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('what comes next, and where its button leads', () => {
  it.each([
    ['amina', 'Understanding Data - The Fuel of AI', 'You’ve finished 4 of 13 lessons in AI for Beginners: Understanding Artificial Intelligence. About 7 minutes.', 'Continue learning'],
    ['musa', 'AI in Our Daily Lives - Everyday Examples of AI', 'Today in Morning group, you’re learning AI for Beginners. About 18 minutes.', 'Start lesson'],
    ['femi', 'AI in Our Daily Lives - Everyday Examples of AI', 'You’ve finished today’s lesson in Morning group.', 'Review lesson'],
    ['kola', 'Finish “What Is Artificial Intelligence?” first', 'It comes before today’s lesson, “AI in Our Daily Lives - Everyday Examples of AI”.', 'Continue learning'],
    ['gozi', 'Pass the quiz in “A Short History of AI” first', 'This opens today’s lesson, “AI in Our Daily Lives - Everyday Examples of AI”.', 'Continue learning'],
    ['sade', 'Start AI for Beginners', 'Your first lesson is “What Is Artificial Intelligence?”. About 5 minutes.', 'Start first lesson'],
  ])('%s: %s', async (who, title, support, button) => {
    const page = await home(who)
    const lead = leadOf(page)
    expect({ title: lead.title, support: lead.support, button: lead.button }).toEqual({ title, support, button })
    expect(await opens(who, await follow(who, lead.does as Go))).toBe(true)
  })

  it('everybody in the made-up world who learns is sent nowhere they cannot go on', async () => {
    const { GET: catalogue } = await import('@/app/api/catalog/route')
    const { GET: courseData } = await import('@/app/api/learner/course-data/route')
    const learners = Object.keys(people).filter((who) => people[who].role === 'learner' && people[who].status === 'active')
    const seen = new Set<string>()
    for (const who of learners) {
      const page = await home(who)
      if ((page as Home).look === 'old') continue
      const { step, also } = nextOf(page)
      seen.add(step.kind)
      const { does } = leadOfLearner(step, page.words)
      const all: Go[] = [...(typeof does === 'string' ? [] : [does]), ...(step.kind === 'today' && step.then ? [step.then.go] : [])]
      for (const go of all) {
        const href = await follow(who, go)
        if (href === '/courses') expect((await call<{ courses: Row[] }>(catalogue, who, '/api/catalog')).data.courses.length, who).toBeGreaterThan(0)
        // Somebody who finished their only course is shown that course's own page.
        else if (step.kind === 'finished' && /^\/courses\/[\w-]+$/.test(href)) expect((await call<{ isEnrolled: boolean; mayGoOn: boolean }>(courseData, who, `/api/learner/course-data?courseSlug=${href.split('/').pop()}`)).data, who).toMatchObject({ isEnrolled: true, mayGoOn: true })
        else if (href !== '/cohorts/join') expect(await opens(who, href), `${who} ${step.kind}`).toBe(true)
      }
      for (const other of also) if (other.state !== 'locked') expect(await opens(who, await follow(who, { today: other.cohort_id })), who).toBe(true)
      for (const { rows } of page.figures.my_courses?.groups ?? []) for (const row of rows) expect(row.href).toMatch(/^\/courses\/[\w-]+$/)
    }
    expect([...seen].sort()).toEqual(['asked', 'before_today', 'browse', 'continue', 'finished', 'join', 'no_courses', 'start', 'today'])
  })

  it('agrees with "continue where you left off" wherever nothing was chosen for today', async () => {
    const { resumeFor } = await import('@/lib/learner/resume.server')
    for (const who of ['amina', 'dayo', 'bisi', 'tunde']) {
      const { does } = leadOf(await home(who))
      expect([who, (await resumeFor(people[who].id))?.href ?? null]).toEqual([who, typeof does === 'object' && 'to' in does && does.to.includes('/lessons/') ? does.to : null])
    }
  })

  it('somebody without a course is shown the library only when there is something in it for them', async () => {
    expect(leadOf(await home('tunde'))).toMatchObject({ title: 'Find your first course', button: 'Browse courses', does: { to: '/courses' } })
    expect(leadOf(await home('zara'))).toMatchObject({ title: 'Join your cohort', does: { to: '/cohorts/join' } })
    expect(leadOf(await home('hauwa'))).toMatchObject({ title: 'You asked to join Afternoon group', does: 'again' })
  })

  it('a cohort without courses says so, and finds them when they are there', async () => {
    expect(leadOf(await home('ife'))).toMatchObject({ title: 'You’re in Spring group', support: 'Your courses will appear here when your facilitator adds them.', button: 'Check for courses', does: 'again' })
    expect(blocks(await home('ife'))).toEqual(['next_step'])
    const course = titled('Google AI Essentials', { institution_id: null })
    db.program_courses.push({ id: 'new', program_id: db.cohorts.find((one) => one.name === 'Spring group')!.program_id, course_id: course.id, position: 0, is_required: true, unlock_rules: null })
    const page = await home('ife')
    expect(leadOf(page).title).toBe('Start Google AI Essentials')
    expect(await opens('ife', await follow('ife', leadOf(page).does as Go))).toBe(true)
    // A course with nothing in it yet.
    db.lessons = db.lessons.filter((one) => one.course_id !== course.id)
    expect(leadOf(await home('ife'))).toMatchObject({ support: 'Your lessons will appear here when your facilitator adds them.', does: 'again' })
  })

  it('today’s lesson in a course behind another leads into the other one', async () => {
    const marketing = titled('Digital Marketing with AI', { price: 5000 })
    const chosen = db.cohort_today.find((one) => one.course_id === titled('AI for Beginners').id)!
    Object.assign(chosen, { course_id: marketing.id, lesson_id: db.lessons.find((one) => one.course_id === marketing.id)!.id })
    const page = await home('kola')
    expect(leadOf(page)).toMatchObject({ title: 'Finish “What Is Artificial Intelligence?” first', support: 'It comes before today’s lesson, “What Marketing Is For”.' })
    expect(await opens('kola', await follow('kola', leadOf(page).does as Go))).toBe(true)
  })

  it('today’s lesson behind a course that is not ready: says which, and offers to look again or something else', async () => {
    const marketing = titled('Digital Marketing with AI', { price: 5000 })
    Object.assign(db.cohort_today.find((one) => one.course_id === titled('AI for Beginners').id)!, { course_id: marketing.id, lesson_id: db.lessons.find((one) => one.course_id === marketing.id)!.id })
    titled('AI for Beginners').status = 'unpublished'
    expect(leadOf(await home('kola'))).toEqual({ title: 'What Marketing Is For', support: 'This is today’s lesson. “AI for Beginners” comes before it, and is not ready yet.', button: 'Check again', does: 'again' })
    db.course_enrollments.push({ id: 'own', user_id: people.kola.id, course_id: titled('Google AI Essentials', { institution_id: null }).id, enrolled_at: '2026-12-01' })
    const lead = leadOf(await home('kola'))
    expect(lead.button).toBe('Continue learning')
    expect(await opens('kola', await follow('kola', lead.does as Go))).toBe(true)
  })

  it('reads today’s lesson as the start action does', async () => {
    const { loadPupilToday } = await import('@/lib/cohorts/today.server')
    for (const who of ['musa', 'femi', 'kola', 'gozi', 'both', 'sade', 'classmate']) {
      const { step, also, today } = nextOf(await home(who))
      expect(step && also).toBeTruthy()
      const sign = (list: { cohort_id: string }[]) => [...list].sort((a, b) => a.cohort_id.localeCompare(b.cohort_id))
      expect(sign(today!), who).toEqual(sign(await loadPupilToday(people[who].id)))
    }
  })

  it('with two cohorts, neither lesson is lost', async () => {
    const { step, also } = nextOf(await home('both'))
    expect(step).toMatchObject({ kind: 'today', over: false })
    expect(also).toHaveLength(1)
    const names = [(step as { cohort: string }).cohort, also[0].cohort_name].sort()
    expect(names).toEqual(['Evening group', 'Morning group'])
  })

  it('a course taken down, or left behind with a cohort, is not where they are sent', async () => {
    titled('AI for Beginners: Understanding Artificial Intelligence').status = 'unpublished'
    const page = await home('amina')
    expect(leadOf(page).title).toBe('Start Digital Marketing with AI')
    expect(page.figures.my_courses!.groups[0].rows.map((row) => courseSays(row, page.words))).toContain('Not open to you any more.')
    db.cohort_members.find((one) => one.user_id === people.dayo.id)!.status = 'removed'
    expect(leadOf(await home('dayo')).button).toBe('Browse courses')
  })
})

describe('a cohort that is over', () => {
  const end = (who: string, change: { cohort?: string; place?: string }) => {
    const place = db.cohort_members.find((one) => one.user_id === people[who].id)!
    if (change.place) place.status = change.place
    if (change.cohort) db.cohorts.find((one) => one.id === place.cohort_id)!.status = change.cohort
  }
  const enrolled = (who: string) => db.course_enrollments.filter((one) => one.user_id === people[who].id).length

  it.each([{ cohort: 'closed' }, { cohort: 'archived' }, { place: 'completed' }, { place: 'withdrawn' }, { place: 'removed' }, { cohort: 'draft' }])('%j: nobody is newly enrolled, and the home does not offer it', async (change) => {
    end('sade', change)
    for (const title of ['AI for Beginners', 'Digital Marketing with AI']) expect((await start('sade', titled(title, { price: 5000 }).id)).status).toBe(409)
    // Nor in a course that costs nothing: starting it is for a cohort that runs.
    titled('AI for Beginners').price = null
    expect((await start('sade', titled('AI for Beginners').id)).status).toBe(409)
    expect(enrolled('sade')).toBe(0)
    const { does } = leadOf(await home('sade'))
    expect(typeof does === 'string' || ('to' in does && !does.to.includes('/lessons/'))).toBe(true)
  })
  it('says so, and what there is to do', async () => {
    end('sade', { cohort: 'closed' })
    const page = await home('sade')
    expect(leadOf(page)).toMatchObject({ title: 'You have finished with Afternoon group', does: { to: '/cohorts/join' } })
    expect(courseSays(page.figures.my_courses!.groups[0].rows[0], page.words)).toBe('Not open to you any more.')
    end('sade', { cohort: 'draft' })
    expect(leadOf(await home('sade'))).toMatchObject({ title: 'Afternoon group has not started yet', does: 'again' })
  })
  it('leaves those who enrolled before where they were', async () => {
    end('dayo', { cohort: 'closed' })
    const { does } = leadOf(await home('dayo'))
    expect(await opens('dayo', await follow('dayo', does as Go))).toBe(true)
    expect((await start('dayo', titled('AI for Beginners').id)).status).toBe(200)
  })
  it('today’s lesson has always asked for both', async () => {
    const morning = db.cohorts.find((one) => one.name === 'Morning group')!
    for (const change of [{ cohort: 'closed' }, { place: 'completed' }]) {
      end('kola', change)
      expect((await startToday('kola', morning.id)).status).toBe(409)
      end('kola', { cohort: 'active', place: 'active' })
    }
    expect(enrolled('kola')).toBe(0)
  })
})

describe('a course later in a programme that is not finished', () => {
  /** Sade is in the second course and has done a lesson of it; of the first, which is required, nothing. */
  const inTheSecond = (more: Partial<Row>) => {
    const course = titled('Digital Marketing with AI', { price: 5000 })
    Object.assign(course, more)
    const lessons = db.lessons.filter((one) => one.course_id === course.id).sort((a, b) => a.lesson_order - b.lesson_order)
    db.course_enrollments.push({ id: 'second', user_id: people.sade.id, course_id: course.id, enrolled_at: '2026-12-20', progress_percentage: 33 })
    db.user_progress.push({ id: 'did', user_id: people.sade.id, course_id: course.id, lesson_id: lessons[0].id, completed_at: new Date().toISOString() })
    return { course, next: `/courses/${course.slug}/lessons/${lessons[1].slug}` }
  }
  const everywhere = async ({ course, next }: ReturnType<typeof inTheSecond>) => {
    const { resumeFor } = await import('@/lib/learner/resume.server')
    const page = await home('sade')
    const { does } = leadOf(page)
    const row = page.figures.my_courses!.groups.flatMap(({ rows }) => rows).find((one) => one.id === course.id)!
    const ofCourse = (await call<any>((await import('@/app/api/learner/course-data/route')).GET, 'sade', `/api/learner/course-data?courseSlug=${course.slug}`)).data
    return {
      home: row.behind === null && !row.closed && typeof does === 'object' && 'to' in does && does.to === next,
      resume: (await resumeFor(people.sade.id))?.href === next,
      start: (await start('sade', course.id)).data.href === next,
      courseData: ofCourse.accessResult.accessType !== 'sequence_locked',
      lessonData: (await opens('sade', next)) === true,
    }
  }
  const open = { home: true, resume: true, start: true, courseData: true, lessonData: true }
  const held = { home: false, resume: false, start: false, courseData: false, lessonData: false }

  it('free: open everywhere', async () => {
    expect(await everywhere(inTheSecond({ is_free: true, price: null }))).toEqual(open)
  })
  it('free, and the organisation’s own by its price alone: the same', async () => {
    expect(await everywhere(inTheSecond({ is_free: false, price: 0 }))).toEqual(open)
  })
  it('bought: open everywhere', async () => {
    const there = inTheSecond({})
    db.course_purchases.push({ id: 'paid', user_id: people.sade.id, course_id: there.course.id, status: 'successful' })
    expect(await everywhere(there)).toEqual(open)
  })
  it('paid for by the cohort: held everywhere, until the first is finished', async () => {
    const there = inTheSecond({})
    expect(await everywhere(there)).toEqual(held)
    const page = await home('sade')
    expect(page.figures.my_courses!.groups[0].rows.map((row) => courseSays(row, page.words))[1]).toBe('Finish AI for Beginners first.')
    for (const lesson of db.lessons.filter((one) => one.course_id === titled('AI for Beginners').id)) db.user_progress.push({ id: `f-${lesson.id}`, user_id: people.sade.id, course_id: lesson.course_id, lesson_id: lesson.id, completed_at: '2026-12-21T09:00:00Z' })
    expect(await everywhere(there)).toEqual(open)
  })
  it('"continue" asks the database no more than before (18 and 15 then)', async () => {
    const { resumeFor } = await import('@/lib/learner/resume.server')
    const there = inTheSecond({})
    for (const [more, most] of [[{}, 15], [{ price: 0, institution_id: null }, 8]] as const) {
      Object.assign(there.course, more)
      asked = []
      await resumeFor(people.sade.id)
      expect(asked.length, asked.join(' ')).toBeLessThanOrEqual(most)
    }
  })
})

describe('starting a course of their cohort', () => {
  it('enrols them once, and only in what is theirs and open', async () => {
    const first = titled('AI for Beginners'), second = titled('Digital Marketing with AI', { price: 5000 })
    const free = titled('Digital Marketing with AI', { institution_id: null })
    const places = () => db.course_enrollments.filter((one) => one.user_id === people.sade.id).map((one) => one.course_id)
    expect((await start('sade', first.id)).status).toBe(200)
    expect((await start('sade', first.id)).status).toBe(200)
    expect(places()).toEqual([first.id])
    for (const [who, course] of [['sade', second.id], ['sade', free.id], ['amina', first.id], ['leaver', first.id]]) expect((await start(who, course)).status, who).toBe(409)
    expect(places()).toEqual([first.id])
    expect((await start('sade', 'x')).status).toBe(400)
  })
})

describe('the rest of the page', () => {
  it('is what they have: nothing empty, and a new answer instead of the week', async () => {
    expect(blocks(await home('amina'))).toEqual(['next_step', 'my_courses', 'this_week', 'newest_certificate'])
    expect(blocks(await home('tunde'))).toEqual(['next_step'])
    expect(blocks(await home('dayo'))).toEqual(['next_step', 'my_courses', 'latest_reply'])
    const { reply } = (await home('dayo')).figures.latest_reply!
    expect(await opens('dayo', reply!.href)).toBe(true)
    db.notifications.find((one) => one.id === reply!.notification)!.read_at = new Date().toISOString()
    expect(blocks(await home('dayo'))).toEqual(['next_step', 'my_courses', 'this_week'])
  })

  it('offers only parts a learner has, and keeps what somebody without an organisation chose', async () => {
    expect((await home('amina')).choices.map((one) => one.id)).toEqual(['my_courses', 'this_week', 'newest_certificate'])
    expect((await home('tunde')).choices).toEqual([])
    const changed = await change('amina', { changes: [{ do: 'first', block: 'newest_certificate' }] })
    expect(changed).toMatchObject({ understood: true, told: '“Newest certificate” is first now.' })
    expect(db.adaptive_preferences).toMatchObject([{ user_id: people.amina.id, institution_id: null, role: 'learner' }])
    expect(blocks(await home('amina'))[1]).toBe('newest_certificate')
    expect((await home('bisi')).changed).toBe(false)
    expect(await change('amina', { changes: [{ do: 'show', block: 'team' }] })).toHaveProperty('error')
    expect(await change('amina', { changes: [{ do: 'show', block: 'latest_reply' }] })).toHaveProperty('error')
    // Asked for, the week stays beside a new answer.
    await change('dayo', { changes: [{ do: 'show', block: 'this_week' }] })
    expect(blocks(await home('dayo'))).toEqual(['next_step', 'my_courses', 'latest_reply', 'this_week'])
  })

  it('puts the courses in the order of the programme, and says what comes first', async () => {
    const page = await home('sade')
    expect(page.organisation?.name).toBe('Lagos Digital Skills Centre')
    const [{ program, rows }] = page.figures.my_courses!.groups
    expect(programSays(program!, page.words)).toBe('Digital Skills programme · 0 of 3 courses finished')
    expect(rows.map((row) => `${row.title}: ${courseSays(row, page.words)}`)).toEqual([
      'AI for Beginners: Not started. 13 lessons',
      'Digital Marketing with AI: Finish AI for Beginners first.',
      'Google AI Essentials: Finish AI for Beginners first.',
    ])
    titled('AI for Beginners').status = 'unpublished'
    const waiting = await home('sade')
    expect(courseSays(waiting.figures.my_courses!.groups[0].rows[0], waiting.words)).toBe('Opens after AI for Beginners, which is not ready yet.')
    expect(leadOf(waiting)).toMatchObject({ title: 'You’re in Afternoon group', does: 'again' })
  })

  it('says how far the programme is, and who pays, by the rule of the organisation’s reports', async () => {
    const { getMyCohortsForUser } = await import('@/lib/cohorts/my-cohorts')
    const first = titled('AI for Beginners')
    for (const lesson of db.lessons.filter((one) => one.course_id === first.id)) {
      if (!db.user_progress.some((one) => one.user_id === people.dayo.id && one.lesson_id === lesson.id)) db.user_progress.push({ id: `d-${lesson.id}`, user_id: people.dayo.id, lesson_id: lesson.id, course_id: first.id, completed_at: new Date().toISOString() })
    }
    const said = async () => { const page = await home('dayo'); return programSays(page.figures.my_courses!.groups[0].program!, page.words) }
    // A quiz is left in some of them.
    expect(await said()).toBe('Digital Skills programme · 0 of 3 courses finished')
    for (const quiz of db.quizzes.filter((one) => db.lessons.some((lesson) => lesson.id === one.lesson_id && lesson.course_id === first.id))) db.quiz_attempts.push({ id: `q-${quiz.id}`, user_id: people.dayo.id, lesson_id: quiz.lesson_id, passed: true, score_percentage: 100, created_at: new Date().toISOString(), answers: quiz.questions.map((one: Row) => ({ question_id: one.id })) })
    const place = db.cohort_members.find((one) => one.user_id === people.dayo.id)!
    place.sponsorship = 'institution_sponsored'
    expect(await said()).toBe('Digital Skills programme · 1 of 3 courses finished · Sponsored')
    expect((await getMyCohortsForUser(people.dayo.id))[0]).toMatchObject({ completed_courses: 1, total_courses: 3 })
    place.completed_at = '2026-12-20'
    expect(await said()).toBe('Digital Skills programme · Finished · Sponsored')
  })

  it('counts a lesson as finished when its quiz is passed, as the certificate does', async () => {
    const page = await home('gozi')
    expect(courseSays(page.figures.my_courses!.groups[0].rows[0], page.words)).toBe('1 of 13 lessons finished')
  })

  it('speaks the organisation’s words, and never blames for a day without learning', async () => {
    db.institutions.find((one) => one.slug === 'lagos-skills-2')!.type = 'ngo'
    expect(leadOf(await home('ife'))).toMatchObject({ support: 'Your trainings will appear here when your facilitator adds them.', button: 'Check for trainings' })
    expect(leadOfLearner({ kind: 'no_courses', cohort: 'JSS 1B' }, wordsOf('school')).support).toBe('Your subjects will appear here when your teacher adds them.')
    expect(weekSays(Array(7).fill(false))).toBe('Your days will show here as you learn.')
    expect(weekSays([true, true, false, true, false, false, false])).toBe('You learned on 3 days.')
  })
})

describe('what a page costs the database', () => {
  const calls = () => asked.filter((one) => one !== 'user')
  it.each([
    ['a cohort learner with a lesson today', 'musa', 14],
    ['the same with a new answer', 'dayo', 15],
    ['an independent learner part way', 'amina', 12],
    ['a learner without a course', 'tunde', 10],
  ])('%s: at most as many calls as now', async (_, who, most) => {
    await home(who)
    expect(calls().length, calls().join(' ')).toBeLessThanOrEqual(most)
  })
  it('does not grow with the courses somebody has', async () => {
    for (const course of db.courses.filter((one) => one.status === 'published' && !one.institution_id).slice(0, 20)) db.course_enrollments.push({ id: `more-${course.id}`, user_id: people.musa.id, course_id: course.id, enrolled_at: '2026-12-01' })
    asked = []
    await home('musa')
    expect(calls()).toHaveLength(14)
  })
})

describe('what could not be read is never shown as none', () => {
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
  it.each(['course_enrollments', 'courses', 'quiz_attempts'])('%s', async (table) => {
    down = [table]
    const page = await home('amina')
    expect(page.figures.next_step).toBeNull()
    expect(page.figures.my_courses).toBeNull()
    expect(blocks(page)).toContain('my_courses')
  })
  it.each([
    ['course_enrollments', 'amina', 1], ['courses', 'sade', 2], ['lessons', 'sade', 12], ['modules', 'amina', 2], ['lessons', 'musa', 2], ['modules', 'musa', 1],
  ])('a list cut short: %s of %s', async (table, who, most) => {
    cap = { [table]: most }
    const page = await home(who)
    expect([page.figures.next_step, page.figures.my_courses]).toEqual([null, null])
  })
  it('a list of memberships or of a programme’s courses cut short: no page at all, rather than one that is wrong', async () => {
    const route = (await import('@/app/api/home/route')).GET
    cap = { program_courses: 2 }
    expect((await call(route, 'kola', '/api/home?device=phone')).status).toBe(500)
    cap = { cohort_members: 1 }
    expect((await call(route, 'both', '/api/home?device=phone')).status).toBe(500)
    expect((await call(route, 'kola', '/api/home?device=phone')).status).toBe(200)
  })
  it('a long list is read on, however few the server sends at once', async () => {
    cap = { user_progress: 2, quiz_attempts: 1, quizzes: 1 }
    const page = await home('amina')
    expect(leadOf(page).support).toContain('You’ve finished 4 of 13 lessons')
  })
  it('whether today’s lesson is open, when it is not among the lessons read: not known, and never open', async () => {
    db.cohort_today.find((one) => one.course_id === titled('AI for Beginners').id)!.lesson_id = db.lessons.find((one) => one.course_id === titled('Google AI Essentials', { institution_id: null }).id)!.id
    const { step, unsure } = nextOf(await home('kola'))
    expect([step.kind, unsure]).toEqual(['start', true])
  })
  it('a new answer', async () => {
    for (const table of ['lesson_questions', 'notifications']) {
      down = [table]
      const page = await home('dayo')
      expect([blocks(page), page.figures.latest_reply]).toEqual([['next_step', 'my_courses', 'latest_reply'], null])
    }
  })
  it('a certificate, and today’s lesson', async () => {
    down = ['certificates']
    const page = await home('amina')
    expect([blocks(page).includes('newest_certificate'), page.figures.newest_certificate]).toEqual([true, null])
    down = ['cohort_today']
    const { step, unsure } = nextOf(await home('musa'))
    expect([step.kind, unsure]).toEqual(['continue', true])
  })
})

describe('whose page it is', () => {
  const menu = async (who: string) => (await call<{ route: string; menu: { label: string }[] | null }>((await import('@/app/api/auth/resolve-route/route')).GET, who, '/api/auth/resolve-route')).data
  const centre = '00000005-0000-4000-8000-000000000010'

  it('switched off, nobody has another page or menu, and nothing is looked up for it', async () => {
    for (const value of [false, undefined, null, 'yes', []]) {
      flag.value = value
      asked = []
      expect(await home('musa')).toEqual({ look: 'old' })
      expect((await menu('musa')).menu).toBeNull()
      expect(asked).not.toContain('cohort_members')
    }
  })
  it('a list is of organisations: who learns alone is in none', async () => {
    flag.value = [centre]
    expect((await home('musa')).look).toBe('new')
    expect((await menu('musa')).menu!.map((one) => one.label)).toEqual(['Home', 'Courses', 'Certificates', 'Join a cohort'])
    for (const who of ['amina', 'classmate', 'hauwa']) expect([(await home(who)).look as string, (await menu(who)).menu]).toEqual(['old', null])
  })
  it('instructors, staff and admins go where they always went, and have no learner’s page', async () => {
    for (const [who, route] of [['trainer', '/instructor'], ['writer', '/instructor'], ['organiser', '/institution/dashboard'], ['runner', '/institution/cohorts'], ['viewer', '/institution/reports'], ['boss', '/admin']]) {
      expect(await menu(who)).toMatchObject({ route, menu: null })
      expect(await home(who), who).toEqual({ look: 'old' })
    }
  })
  it('a closed account is nobody here, whatever it was, and is told so', async () => {
    for (const who of ['musa', 'amina', 'organiser', 'runner', 'trainer', 'boss']) {
      const before = await menu(who)
      expect(before, who).toMatchObject({ closed: false })
      people[who].status = 'suspended'
      const after = await menu(who)
      expect(after, who).toMatchObject({ closed: true, place: null, menu: null })
      // Where they would belong is answered as it always was: others go by that.
      if (who !== 'boss') expect(after.route).toBe(before.route)
    }
  })
  it('nothing of anybody else is in it', async () => {
    const sent = JSON.stringify(await home('musa'))
    for (const other of ['Amina', 'Femi', 'Kola', '@', people.femi.id, people.musa.id]) expect(sent).not.toContain(other)
  })
})
