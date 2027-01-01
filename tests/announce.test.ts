import { createHash } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { buildWorld } from '../scripts/preview/fixtures.mjs'
import { answer } from '../scripts/preview/postgrest.mjs'
import { ACCOUNT_CLOSED, COURSE_REFUSED } from '@/lib/api-refusals'
import { asksFirst, goesTo, tells, type Delivery } from '@/lib/instructor-home/announce'

/**
 * An instructor's message to a course, against the made-up database and a
 * made-up mail service. Nothing leaves this process.
 */
type Row = Record<string, unknown>
const { db, people } = buildWorld() as unknown as { db: Record<string, Row[]>; people: Record<string, { id: string }> }
interface Mail { to: string; subject: string; html: string; reply_to?: string }
/** Every request to the mail service: its key, and what was in it. */
let posted: { key: string; mails: Mail[] }[] = []
/** What the mail service answers; the n-th request gets n. */
let mailService: (n: number, mails: Mail[]) => Response | Promise<Response>
let broken: string | null = null
let calls: string[] = []
const takes = (mails: Mail[]) => Response.json({ data: mails.map((_, i) => ({ id: `m${i}` })), errors: [] })

vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://made-up.test')
vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'made-up')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'made-up')
vi.stubEnv('RESEND_API_KEY', 'made-up')
vi.setConfig({ testTimeout: 20_000 })

type Handler = (request: NextRequest) => Promise<Response>
let route: { GET: Handler; POST: Handler }
beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === 'api.resend.com') {
      const mails = JSON.parse(String(init?.body)) as Mail[]
      posted.push({ key: new Headers(init?.headers).get('idempotency-key') ?? '', mails })
      return mailService(posted.length, mails)
    }
    if (url.hostname !== 'made-up.test') throw new Error(`Not to be asked: ${url}`)
    const table = url.pathname.split('/').pop()!
    calls.push(table)
    if (table === broken) return Response.json({ message: 'timeout' }, { status: 500 })
    const reply = answer(db, {
      method: init?.method ?? 'GET', url, headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json', ...reply.headers } })
  })
  route = await import('@/app/api/instructor/announce/route')
  // Everybody has an address, as real accounts do; every fifth has a class sign-in name instead.
  db.users.forEach((user, i) => { user.email = user.email ?? (i % 5 === 4 ? `pupil${i}@hilltop.class.sabitek.app` : `person${i}@example.org`) })
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
beforeEach(() => {
  posted = []
  calls = []
  broken = null
  mailService = (_, mails) => takes(mails)
  db.notifications = db.notifications.filter((row) => row.type !== 'announcement')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const courseOf = (who: string) => db.courses.find((course) => course.instructor_id === people[who].id)!
const request = (who: string | null, init: { query?: string; body?: unknown }) => {
  const token = who && `x.${Buffer.from(JSON.stringify({ sub: people[who].id })).toString('base64url')}.x`
  return new NextRequest(`http://localhost/api/instructor/announce${init.query ?? ''}`, {
    method: init.body ? 'POST' : 'GET',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  })
}
const send = async (who: string | null, message = 'See you on Monday', more: Row = {}, course = courseOf(who ?? 'class45')) => {
  const response = await route.POST(request(who, { body: { courseId: course.id, message, day: new Date().toISOString().slice(0, 10), ...more } }))
  return { status: response.status, body: (await response.json()) as Delivery & { error?: string; code?: string } }
}
const reach = async (who: string, course = courseOf(who)) => (await route.GET(request(who, { query: `?courseId=${course.id}` }))).json()
const addresses = () => posted.flatMap(({ mails }) => mails.map((mail) => mail.to))
const notices = () => db.notifications.filter((row) => row.type === 'announcement')
/** The people the results page counts. */
const counted = (course: Row) =>
  db.course_enrollments
    .filter((row) => row.course_id === course.id && row.user_id !== course.instructor_id)
    .map((row) => db.users.find((user) => user.id === row.user_id)!)
    .filter((user) => user.status !== 'soft_deleted')

describe('who may write to a course', () => {
  it('only its own instructor, with an active account; nobody is read or written to otherwise', async () => {
    const theirs = courseOf('class45')
    expect((await send(null)).status).toBe(401)
    for (const who of ['nlp13', 'boss']) expect((await send(who, 'Hello', {}, theirs)).body).toEqual({ error: 'Not your course', code: COURSE_REFUSED })
    expect(await reach('nlp13', theirs)).toEqual({ error: 'Not your course', code: COURSE_REFUSED })
    const closed = await send('suspended')
    expect([closed.status, closed.body.code]).toEqual([403, ACCOUNT_CLOSED])
    expect(calls).not.toContain('course_enrollments')
    expect([posted, notices()]).toEqual([[], []])
  })
})

describe('a page that was opened before the release', () => {
  it('is told to reload, where it looks for what went wrong, and nothing is sent or written', async () => {
    const response = await route.POST(request('class45', { body: { courseId: courseOf('class45').id, message: 'See you on Monday' } }))
    // That page shows `error` whenever the answer is not ok.
    expect(response.ok).toBe(false)
    expect(await response.json()).toEqual({ error: 'Sabitek was updated. Reload this page, then send your message again.' })
    expect([posted, notices()]).toEqual([[], []])
    expect(calls).not.toContain('course_enrollments')
    // Whoever may not be here is still told that first.
    expect((await route.POST(request('suspended', { body: { courseId: 'x', message: 'x' } }))).status).toBe(403)
  })
})

describe('who gets it', () => {
  it('everybody the results page counts: not the deleted, not the instructor, and as many as were announced', async () => {
    const course = courseOf('class45')
    const all = counted(course)
    const withMailbox = all.filter((user) => !String(user.email).includes('class.sabitek.app'))
    expect(all).toHaveLength(45)
    expect(withMailbox.length).toBeLessThan(45)
    expect(await reach('class45')).toEqual({ people: 45, withEmail: withMailbox.length })
    const { body } = await send('class45')
    expect(body).toEqual({ people: 45, byEmail: withMailbox.length, inSabitek: 45 - withMailbox.length, failed: 0, unknown: 0, left: 0, before: 0 })
    expect(addresses().sort()).toEqual(withMailbox.map((user) => user.email).sort())
    expect(new Set(notices().map((row) => row.user_id))).toEqual(new Set(all.map((user) => user.id)))
    // The answer has figures in it, and nobody's address.
    expect(JSON.stringify(body)).not.toContain('@')
  })

  it('more than 500, a hundred in one request', async () => {
    const course = courseOf('one')
    const many = Array.from({ length: 720 }, (_, i) => `00000009-0000-4000-9000-${String(i).padStart(12, '0')}`)
    db.users.push(...many.map((id, i) => ({ id, full_name: i === 0 ? 'who@example.org' : `Ada ${i}`, email: `many${i}@example.org`, role: 'learner', status: 'active' })))
    db.course_enrollments.push(...many.map((id) => ({ id: id.replace('00000009', '00000007'), course_id: course.id, user_id: id, enrolled_at: '2026-10-01T00:00:00Z' })))
    try {
      const { body } = await send('one')
      expect(body).toMatchObject({ people: 721, byEmail: 721, left: 0 })
      expect(new Set(addresses()).size).toBe(721)
      expect(posted).toHaveLength(8)
      // An address used as a name is not read out to anybody.
      expect(posted.flatMap(({ mails }) => mails).find((mail) => mail.to === 'many0@example.org')!.html).toContain('Hi there')
    } finally {
      db.users.splice(-720)
      db.course_enrollments.splice(-720)
    }
  })
})

describe('sending it again', () => {
  it('reaches nobody twice, one after the other or at the same moment', async () => {
    await send('class45')
    const first = addresses().length
    const again = await send('class45')
    expect(again.body).toMatchObject({ byEmail: first, before: 45, failed: 0, unknown: 0 })
    expect(addresses()).toHaveLength(first)
    db.notifications = db.notifications.filter((row) => row.type !== 'announcement')
    posted = []
    await Promise.all([send('class45'), send('class45'), send('class45')])
    expect(addresses()).toHaveLength(first)
    expect(new Set(addresses()).size).toBe(first)
    expect(notices()).toHaveLength(45)
  })

  it('goes out again when it is another message, or another day', async () => {
    await send('one')
    await send('one', 'Something else')
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
    await send('one', 'See you on Monday', { day: yesterday })
    expect(addresses()).toHaveLength(3)
    expect((await send('one', 'See you on Monday', { day: '2020-01-01' })).status).toBe(400)
  })

  it('tries again only the emails that did not go out', async () => {
    mailService = (_, mails) => Response.json({ data: mails.slice(2).map((_, i) => ({ id: `m${i}` })), errors: [{ index: 0, message: 'bad address' }, { index: 1, message: 'bad address' }] })
    const first = await send('class45')
    expect(first.body.failed).toBe(2)
    const missed = posted[0].mails.slice(0, 2).map((mail) => mail.to)
    posted = []
    mailService = (_, mails) => takes(mails)
    const second = await send('class45')
    expect(addresses()).toEqual(missed)
    // The two are new, and not among those who had it.
    expect(second.body).toMatchObject({ failed: 0, byEmail: first.body.byEmail + 2, before: 43 })
    expect(tells(second.body, { one: 'pupil', many: 'pupils' }).says).toMatch(/^Sent to 2 more now\. 43 had it already/)
  })

  it('asks the mail service again under the same key when its answer was lost, and then says it does not know', async () => {
    mailService = (n, mails) => (n === 1 ? Promise.reject(new TypeError('no connection')) : takes(mails))
    expect((await send('one')).body).toMatchObject({ byEmail: 1, unknown: 0 })
    expect(posted).toHaveLength(2)
    expect(posted[0].key).toBe(posted[1].key)
    expect(posted[0].key).not.toBe('')

    posted = []
    mailService = () => Response.json({ name: 'internal_server_error', message: 'x', statusCode: 500 }, { status: 500 })
    expect((await send('one', 'Lost')).body).toMatchObject({ byEmail: 0, unknown: 1, failed: 0 })
    posted = []
    mailService = (_, mails) => takes(mails)
    // It may have gone out: it is not risked a second time.
    expect((await send('one', 'Lost')).body).toMatchObject({ byEmail: 0, unknown: 1 })
    expect(posted).toEqual([])
  })

  it('waits its turn when the mail service says it is too soon', async () => {
    mailService = (n, mails) => (n === 1 ? Response.json({ name: 'rate_limit_exceeded', message: 'x', statusCode: 429 }, { status: 429 }) : takes(mails))
    expect((await send('one')).body).toMatchObject({ byEmail: 1, failed: 0 })
  })
})

describe('the id of a notice', () => {
  it('cannot be worked out from the message, and is another one under another secret', async () => {
    const day = new Date().toISOString().slice(0, 10)
    await send('one', 'See you on Monday', { day })
    const [first] = notices()
    const inside = JSON.stringify([courseOf('one').id, day, 'See you on Monday'])
    for (const known of [`${inside}\n${first.user_id}`, `announcement:${inside}:${first.user_id}`]) {
      expect(createHash('sha256').update(known).digest('hex').slice(0, 8)).not.toBe(String(first.id).slice(0, 8))
    }
    db.notifications = db.notifications.filter((row) => row.type !== 'announcement')
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'another')
    await send('one', 'See you on Monday', { day })
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'made-up')
    expect(notices()).toHaveLength(1)
    expect(notices()[0].id).not.toBe(first.id)
  })

  it('held by somebody else’s notice is a failure, and never a delivery', async () => {
    await send('one')
    // As if somebody had put a notice of their own there first, and called it sent.
    notices()[0].user_id = people.pupil.id
    posted = []
    const { body } = await send('one')
    expect(body).toMatchObject({ people: 1, failed: 1, byEmail: 0, inSabitek: 0, before: 0 })
    expect(posted).toEqual([])
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('announcement'), expect.any(String), expect.stringContaining('somebody else'))
  })
})

describe('when something cannot be read', () => {
  it('fails, and writes to nobody', async () => {
    for (const table of ['courses', 'course_enrollments', 'users', 'notifications']) {
      broken = table
      expect([table, (await send('one')).status]).toEqual([table, 500])
    }
    broken = 'course_enrollments'
    expect(await reach('one')).toEqual({ error: 'Failed to load the recipients' })
    expect(posted).toEqual([])
  })

  it('says how many are left when time runs out, and goes on from there', async () => {
    const { announce } = await import('@/lib/instructor-home/announce.server')
    const course = courseOf('big400')
    const all = { courseId: String(course.id), message: 'Long one', day: '2027-01-01' }
    // After the second hundred, forty seconds have gone by.
    let asked = 0
    const first = await announce({ userId: people.big400.id }, all, () => (++asked > 3 ? 40_000 : 0))
    expect(first).toMatchObject({ people: 400, left: 200 })
    expect(first.byEmail + first.inSabitek).toBe(200)
    const second = await announce({ userId: people.big400.id }, all)
    expect(second).toMatchObject({ left: 0, before: 200 })
    expect(second.byEmail + second.inSabitek).toBe(400)
    expect(new Set(addresses()).size).toBe(addresses().length)
  })
})

describe('how it is put', () => {
  const words = { one: 'learner', many: 'learners' }
  const delivery = (over: Partial<Delivery> = {}): Delivery => ({ people: 45, byEmail: 45, inSabitek: 0, failed: 0, unknown: 0, left: 0, before: 0, ...over })
  it('asks first, with the true number and how they get it', () => {
    expect(asksFirst({ people: 45, withEmail: 45 }, words)).toBe('Send this to 45 learners now? They get it by email and in Sabitek.')
    expect(asksFirst({ people: 45, withEmail: 40 }, words)).toBe('Send this to 45 learners now? 40 get it by email. 5 see it in Sabitek only, because we have no email address for them.')
    expect(asksFirst({ people: 1, withEmail: 1 }, words)).toBe('Send this to 1 learner now? It goes by email and in Sabitek.')
  })
  it('promises emails above the field only where somebody has an address, and says how many have none', () => {
    expect(goesTo({ people: 45, withEmail: 45 })).toBe('It goes to everybody on this course, by email and in Sabitek. Replies come to your email.')
    expect(goesTo({ people: 45, withEmail: 0 })).toBe('It goes to everybody on this course, in Sabitek. Nobody here has an email address.')
    expect(goesTo({ people: 45, withEmail: 40 })).toBe('It goes to everybody on this course: 40 by email and in Sabitek, and 5 in Sabitek only, because they have no email address. Replies come to your email.')
    expect(goesTo({ people: 45, withEmail: 44 })).toContain('1 in Sabitek only, because that one has no email address')
    // Not known yet, or not to be had.
    expect(goesTo(null)).toBe('It goes to everybody on this course.')
  })
  it('keeps those who had it apart from those who got it now', () => {
    expect(tells(delivery({ before: 42 }), words)).toEqual({ says: 'Sent to 3 more now. 42 had it already, so 45 of 45 learners have it by email.', good: true, again: false })
    expect(tells(delivery({ byEmail: 40, before: 40, failed: 5 }), words).says).toBe('Nobody new has it. 40 of 45 learners had it already. 5 messages did not go out. Send it again to reach the rest. Nobody gets it twice.')
    expect(tells(delivery({ before: 45 }), words).says).toBe('They already had this very message today, so it was not sent again.')
  })
  it('says how many it was really sent to, and what is left to do', () => {
    expect(tells(delivery(), words)).toEqual({ says: 'Sent to 45 of 45 learners by email.', good: true, again: false })
    expect(tells(delivery({ byEmail: 40, inSabitek: 5 }), words).says).toBe('Sent to 45 of 45 learners: 40 by email, 5 in Sabitek only.')
    expect(tells(delivery({ byEmail: 42, failed: 3 }), words)).toEqual({ says: 'Sent to 42 of 45 learners by email. 3 messages did not go out. Send it again to reach the rest. Nobody gets it twice.', good: false, again: true })
    expect(tells(delivery({ byEmail: 30, left: 15 }), words).again).toBe(true)
    expect(tells(delivery({ byEmail: 44, unknown: 1 }), words)).toMatchObject({ good: false, again: false })
    expect(tells(delivery({ before: 45 }), words).says).toContain('not sent again')
  })
})
