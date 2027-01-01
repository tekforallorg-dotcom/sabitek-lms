import { NextRequest } from 'next/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HISTORY_CHARS, mentions, questionKey, recentMessages } from '@/lib/ai/shared-answers'
import { initialsOf, publicCertificate } from '@/lib/public-certificate'
import { fake, fakeClient, resetFake } from './fake-supabase'

vi.stubEnv('RESEND_API_KEY', 'made-up')
afterAll(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

/* ── SabiBot ── */

const asked = vi.hoisted(() => [] as { system: string; messages: { role: string; content: string }[] }[])
const answerIs = vi.hoisted(() => ({ text: 'Light makes sugar.' }))
const written = vi.hoisted(() => [] as Record<string, string>[])
vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    ...fakeClient,
    from: (table: string) =>
      Object.assign(fakeClient.from(table), {
        update: () => ({ eq: async () => ({ error: null }) }),
        upsert: async (row: Record<string, string>) => (written.push(row), { error: null }),
      }),
  },
}))
vi.mock('@/lib/api-auth', () => ({ getRequestUser: async () => ({ id: fake.userId }) }))
vi.mock('@/lib/access/course-tenancy', () => ({ canAccessCourseContent: async () => true }))
vi.mock('@/lib/access/course-entitlement', () => ({ canDoCourseWork: async () => true }))
vi.mock('@/lib/access/lesson-open', () => ({ isLessonLocked: async () => false }))
vi.mock('@/lib/access/catalogue.server', () => ({
  catalogueFor: async () => ({ courses: [{ title: 'Only at our school', slug: 'ours' }] }),
  publicCourses: async () => [{ title: 'For everybody', slug: 'all' }],
}))
vi.mock('@/lib/ai', async (original) => ({
  ...(await original<object>()),
  checkAIQuota: async () => ({ ok: true }),
  recordAIUsage: async () => {},
  openChatStream: async (input: (typeof asked)[number]) => {
    asked.push(input)
    return { model: 'm', response: new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: answerIs.text } }] })}\n\ndata: [DONE]\n\n`) }
  },
}))

const PERSONAL = { insights: [{ insight_type: 'topic_struggle', insight_content: 'fractions' }], uncelebrated_milestones: [] }
const ask = async (messages: unknown[], lessonId: string | null = 'light') => {
  const { POST } = await import('@/app/api/sabibot/route')
  const answer = await POST(new NextRequest('http://sabitek.test/api/sabibot', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ messages, lessonId }) }))
  return answer.text()
}
const user = (content: string) => ({ role: 'user', content })
const bot = (content: string) => ({ role: 'assistant', content })

describe('SabiBot: what is kept for the next pupil', () => {
  beforeEach(() => {
    resetFake()
    asked.length = written.length = 0
    fake.userId = 'ada'
    fake.tables = {
      users: [{ id: 'ada', full_name: 'Adaeze Obi', role: 'learner' }, { id: 'teacher', full_name: 'Mr Musa', role: 'instructor' }],
      lessons: [{ id: 'light', title: 'Light', content: 'Plants eat light.', course_id: 'bio' }],
      qa_cache: [],
    }
    vi.stubGlobal('fetch', async (url: string) => Response.json(String(url).endsWith('/memory') ? PERSONAL : {}))
  })

  it('the first question on a lesson is answered, and kept, without knowing who asked', async () => {
    // The chat's own greeting has the pupil's name in it, and comes first.
    await ask([bot('Hello Adaeze! How can I help?'), user('What is photosynthesis?')])
    expect(asked[0].messages).toEqual([user('What is photosynthesis?')])
    expect(asked[0].system).toContain('Plants eat light.')
    expect(asked[0].system).not.toMatch(/Adaeze|KNOWN STRUGGLES: fractions|Only at our school/)
    expect(asked[0].system).toContain('For everybody')
    expect(written).toHaveLength(1)
    expect(written[0].question_hash).toBe(questionKey('what is photosynthesis'))
  })

  it('an answer about the pupil is neither kept nor looked up', async () => {
    fake.tables.qa_cache = ['What next?', 'I am Adaeze, what next?', 'Draft a quiz'].map((question, i) => ({
      id: i, lesson_id: 'light', lang: 'english', question_hash: questionKey(question), answer: 'FROM THE SHARED LIST',
    }))
    const personal: [string, unknown[], string | null, string][] = [
      ['later in the talk', [user('Hi'), bot('Hello Adaeze'), user('What next?')], 'light', 'ada'],
      ['not on a lesson', [user('What next?')], null, 'ada'],
      ['with their name in it', [user('I am Adaeze, what next?')], 'light', 'ada'],
      ['a teacher', [user('Draft a quiz')], 'light', 'teacher'],
    ]
    for (const [name, messages, lesson, who] of personal) {
      fake.userId = who
      expect(await ask(messages, lesson), name).not.toContain('FROM THE SHARED LIST')
    }
    expect(asked).toHaveLength(4)
    expect(asked[0].system).toMatch(/Adaeze[^]*KNOWN STRUGGLES: fractions/)
    expect(written).toEqual([])
  })

  it('a kept answer is used again; one kept before today never is', async () => {
    const row = { id: 1, lesson_id: 'light', lang: 'english', answer: 'KEPT' }
    fake.tables.qa_cache = [{ ...row, question_hash: questionKey('Why?').replace('v2:', '') }]
    expect(await ask([user('Why?')])).not.toContain('KEPT')
    fake.tables.qa_cache = [{ ...row, question_hash: questionKey('Why?') }]
    expect(await ask([user('why')])).toContain('KEPT')
  })
})

describe('SabiBot: how much of a talk is sent on', () => {
  it('never more than the limit, newest kept', () => {
    const long = Array.from({ length: 30 }, (_, i) => user(`${i} ${'x'.repeat(5000)}`))
    const sent = recentMessages(long)
    expect(sent.reduce((sum, m) => sum + m.content.length, 0)).toBeLessThanOrEqual(HISTORY_CHARS)
    expect(sent.at(-1)!.content.startsWith('29 ')).toBe(true)
    expect(recentMessages([user('a'), user('y'.repeat(1_000_000))])).toEqual([user('y'.repeat(HISTORY_CHARS))])
    expect(recentMessages(Array.from({ length: 30 }, () => user('hi')))).toHaveLength(8)
  })
  it('odd messages do not break it', () => {
    expect(recentMessages([null, { role: 'system', content: { a: 1 } }, 'text'])).toHaveLength(3)
    expect(recentMessages([])).toEqual([])
  })
  it('questions in other alphabets are told apart', () => {
    expect(questionKey('ما هو الضوء؟')).not.toBe(questionKey('ما هو الماء؟'))
    expect(questionKey('Kí ni ọwọ́?')).not.toBe(questionKey('Kí ni owó?'))
    expect(questionKey('What is light?')).toBe(questionKey(' what  is LIGHT '))
  })
  it('knows a name in a question', () => {
    expect([mentions('help me, adaeze', 'Adaeze Obi'), mentions('what is light', 'Adaeze Obi'), mentions('anything', null)]).toEqual([true, false, false])
  })
})

/* ── Certificates ── */

describe('a public certificate', () => {
  it('initials, whatever the name looks like', () => {
    expect(initialsOf('Ada Obi')).toBe('A. O.')
    expect(initialsOf('  ọlámidé  Adéyẹmí-Ọkáfọ̀r ')).toBe('Ọ. A. Ọ.')
    expect([initialsOf(''), initialsOf(null), initialsOf('123')]).toEqual(['', '', ''])
  })
  it('a programme one names the school that ran it', () => {
    const row = { certificate_number: 'P', kind: 'program', issued_at: 'then', verify_token: 's', user: [{ full_name: 'Ada Obi' }], program: [{ name: 'AI', institution: [{ name: 'FGC' }] }], course: null }
    expect(publicCertificate(row, null)).toMatchObject({ title: 'AI', issued_by: 'FGC', holder: 'A. O.', named: false })
    expect(publicCertificate(row, 's')).toMatchObject({ holder: 'Ada Obi', instructor: null })
  })
  it('previews in chat apps never have the full name', async () => {
    resetFake()
    fake.tables.certificates = [{ certificate_number: 'B', kind: 'course', issued_at: 'then', verify_token: 's', user_id: 'ada', grade_percentage: 91, course: { title: 'Biology' } }]
    fake.tables.users = [{ id: 'ada', full_name: 'Ada Obi' }]
    const { generateMetadata } = await import('@/app/verify/[certificateNumber]/layout')
    const said = await generateMetadata({ params: Promise.resolve({ certificateNumber: 'B' }) })
    expect(said.title).toBe('Biology certificate | Verified on Sabitek')
    expect(JSON.stringify(said)).not.toMatch(/Ada|Obi|91/)
    expect(said.robots).toEqual({ index: false })
  })
})

/* ── The contact form ── */

describe('the contact form', () => {
  const LETTER = { name: 'Mrs Obi', email: 'obi@home.test', subject: 'School support', message: 'My daughter Ada is being bullied.' }
  const send = async (body: unknown, provider: () => Promise<Response>) => {
    const mailed: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      mailed.push(JSON.parse(String(init.body)))
      return provider()
    })
    const said = (['log', 'error', 'warn', 'info'] as const).map((how) => vi.spyOn(console, how).mockImplementation(() => {}))
    const { POST } = await import('@/app/api/contact/route')
    const answer = await POST(new NextRequest('http://sabitek.test/api/contact', { method: 'POST', body: JSON.stringify(body) }))
    const logs = JSON.stringify(said.flatMap((spy) => spy.mock.calls))
    said.forEach((spy) => spy.mockRestore())
    return { status: answer.status, mailed, logs }
  }

  it('"sent" only when the mail provider took it', async () => {
    const good = await send(LETTER, async () => Response.json({ id: '1' }))
    expect(good.status).toBe(200)
    expect(good.mailed[0]).toMatchObject({ to: 'impact@tekforall.org', reply_to: 'obi@home.test', text: expect.stringContaining(LETTER.message) })
    for (const provider of [
      async () => Response.json({ name: 'validation_error', message: `bad address obi@home.test` }, { status: 422 }),
      async () => { throw new Error('offline') },
    ]) {
      const bad = await send(LETTER, provider)
      expect(bad.status).toBe(502)
      expect(bad.logs).not.toMatch(/Obi|obi@|daughter/)
    }
    expect(good.logs).toBe('[]')
  })

  it('without a mail key nothing is said to be sent', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    expect((await send(LETTER, async () => Response.json({ id: '1' }))).status).toBe(502)
    vi.stubEnv('RESEND_API_KEY', 'made-up')
  })

  it('asks for an address that can be answered, and for every field', async () => {
    for (const wrong of [{ ...LETTER, email: 'obi' }, { ...LETTER, email: 'a@b.c, d@e.f' }, { ...LETTER, message: ' ' }, { ...LETTER, name: 7 }, null]) {
      const answer = await send(wrong, async () => Response.json({ id: '1' }))
      expect([answer.status, answer.mailed.length]).toEqual([400, 0])
    }
  })
})
