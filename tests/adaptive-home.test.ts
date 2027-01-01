/** The new home, its changes and its menu: the server routes against the live schema, in memory. */
import type { PGlite } from '@electric-sql/pglite'
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { clientFor, liveDatabase, migration } from './live-schema'

const live = vi.hoisted(() => ({ client: null as any, userId: '' as string | null, flag: false as unknown, ai: true as unknown, asked: [] as any[], answer: '' }))
vi.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => live.client.from(t), rpc: (n: string, a: object) => live.client.rpc(n, a), get auth() { return live.client.auth } } }))
vi.mock('@/lib/feature-flags', () => ({ getFlag: async (key: string) => (key === 'adaptive_ai' ? live.ai : live.flag) }))
vi.mock('@/lib/rate-limit', async (original) => ({ ...(await original<object>()), rateLimit: () => ({ success: true }) }))
vi.mock('@/lib/ai', () => ({ generateText: async (input: object) => (live.asked.push(input), { text: live.answer }) }))

import { GET, POST } from '@/app/api/home/route'
import { factsOf } from '@/adaptive/blocks/facts.server'
import { load as loadClassAccess } from '@/adaptive/blocks/class_access/data.server'
import { load as loadTeam } from '@/adaptive/blocks/team/data.server'
import { load as loadResults } from '@/adaptive/blocks/results/data.server'
import type { Role } from '@/adaptive/contract/types'
import { leadOf } from '@/adaptive/blocks/next_step/view'
import { menuFor } from '@/adaptive/menu.server'
import { wordsOf } from '@/adaptive/packs/words'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ADMIN, MANAGER, HELPER, STRANGER] = [1, 2, 3, 4].map(id)
const [OURS, THEIRS] = [id(20), id(21)]
const [PROGRAM, COHORT, THEIR_PROGRAM, THEIR_COHORT] = [30, 31, 32, 33].map(id)
const [COURSE, LESSON] = [id(40), id(41)]
const learners = Array.from({ length: 6 }, (_, i) => id(100 + i))

let pg: PGlite
const run = (q: string, v: unknown[] = []) => pg.query<Record<string, any>>(q, v).then((r) => r.rows)
const url = 'http://sabitek.test/api/home?device=computer'
const open = async (who: string | null = ADMIN) => {
  live.userId = who
  const answer = await GET(new NextRequest(url, { headers: { authorization: 'Bearer t' } }))
  return { http: answer.status, ...(await answer.json()) }
}
const change = async (body: unknown, who = ADMIN) => {
  live.userId = who
  const answer = await POST(new NextRequest(url, { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body) }))
  return { http: answer.status, ...(await answer.json()) }
}
const order = (home: any) => home.plan.blocks.map((block: any) => block.id)
const person = async (user: string, name: string) => {
  const email = `${user.slice(-4)}@sabitek.test`
  await run(`insert into signup_passes (email, user_id, purpose, expires_at) values ($1, $2, 'institution_application', now() + interval '1 minute')`, [email, user])
  await run('insert into auth.users (id, email, encrypted_password, raw_user_meta_data) values ($1, $2, $3, $4)', [user, email, 'own', { full_name: name }])
}

beforeAll(async () => {
  pg = await liveDatabase('20270107')
  await pg.exec(migration('20270107_adaptive.sql'))
  live.client = clientFor(pg, () => live.userId)
  await pg.exec('set session_replication_role = replica')
  for (const [user, name] of [[ADMIN, 'Ngozi Okafor'], [MANAGER, 'Tunde Bello'], [HELPER, 'Amina Sule'], [STRANGER, 'Musa Other'], ...learners.map((one, i) => [one, `Learner ${'ABCDEF'[i]}`])]) {
    await person(user, name)
    await run(`insert into users (id, email, full_name, status) values ($1, $2, $3, 'active') on conflict (id) do update set full_name = excluded.full_name, status = 'active'`, [user, `${user.slice(-4)}@sabitek.test`, name])
  }
  await run(`insert into institutions (id, name, slug, type, status, created_by) values ($1, 'Skills Centre', 'skills', 'training_center', 'approved', $3), ($2, 'Other School', 'other', 'school', 'approved', $3)`, [OURS, THEIRS, ADMIN])
  await run(`insert into institution_members (institution_id, user_id, role, status, created_at) values ($1, $2, 'institution_admin', 'active', now() - interval '60 days'), ($1, $3, 'program_manager', 'active', now() - interval '60 days'), ($1, $4, 'facilitator', 'active', now()), ($5, $6, 'institution_admin', 'active', now() - interval '60 days')`, [OURS, ADMIN, MANAGER, HELPER, THEIRS, STRANGER])
}, 60_000)
beforeEach(() => {
  Object.assign(live, { flag: [OURS], ai: true, answer: '' })
  live.asked.length = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => void vi.restoreAllMocks())

describe('the switch', () => {
  it.each([false, null, 'yes', [THEIRS]])('%j leaves everybody the page they know, and their menu', async (flag) => {
    live.flag = flag
    expect(await open()).toMatchObject({ http: 200, look: 'old' })
    expect(await menuFor('institution_admin', { id: OURS, type: 'training_center', status: 'approved', terminology_pack: null })).toBeNull()
    expect((await change({ changes: [{ do: 'less' }] })).http).toBe(404)
  })
  it('is for the roles whose page is built, of an approved organisation, and for nobody who is not signed in', async () => {
    expect((await open()).look).toBe('new')
    expect((await open(MANAGER)).look).toBe('new')
    expect((await open(HELPER)).look).toBe('old')
    expect((await open(STRANGER)).look).toBe('old')
    expect((await open(null)).http).toBe(401)
    await run(`update users set status = 'suspended' where id = $1`, [ADMIN])
    expect((await open()).http).toBe(403)
    await run(`update users set status = 'active' where id = $1`, [ADMIN])
  })
  it('brings a menu in the words of the organisation', async () => {
    const menu = await menuFor('institution_admin', { id: OURS, type: 'government', status: 'approved', terminology_pack: null })
    expect(menu!.map(({ label }) => label)).toEqual(['Home', 'Batches', 'Programmes', 'Team', 'Reports'])
  })
})

describe('the page', () => {
  const words = wordsOf('training_center')
  const next = async () => leadOf((await open()).figures.next_step, words)

  it('leads from nothing to a running cohort, one step at a time', async () => {
    expect((await next()).href).toBe('/institution/programs/create')
    // Nothing else to show yet, unless it is asked for.
    expect(order(await open())).toEqual(['next_step'])
    const asked = await change({ changes: [{ do: 'show', block: 'team' }] })
    expect(order(asked.home)).toEqual(['next_step', 'team'])
    await change({ undo: asked.before })
    await run(`insert into programs (id, institution_id, name, slug, status) values ($1, $2, 'AI for Work', 'ai', 'active'), ($3, $4, 'Theirs', 'theirs', 'active')`, [PROGRAM, OURS, THEIR_PROGRAM, THEIRS])
    expect(await next()).toMatchObject({ title: 'AI for Work has no courses yet.', href: `/institution/programs/${PROGRAM}` })
    await run(`insert into courses (id, title, slug, instructor_id, status) values ($1, 'Prompting', 'prompting', $2, 'published')`, [COURSE, ADMIN])
    await run(`insert into lessons (id, course_id, title, slug, lesson_order) values ($1, $2, 'One', 'one', 1)`, [LESSON, COURSE])
    await run(`insert into program_courses (program_id, course_id, is_required) values ($1, $2, true), ($3, $2, true)`, [PROGRAM, COURSE, THEIR_PROGRAM])
    expect((await next()).href).toBe('/institution/cohorts/create')
    await run(`insert into cohorts (id, program_id, name, slug, status) values ($1, $2, 'Cohort 3', 'c3', 'active'), ($3, $4, 'Their class', 'tc', 'active')`, [COHORT, PROGRAM, THEIR_COHORT, THEIR_PROGRAM])
    expect(await next()).toMatchObject({ title: 'Cohort 3 has no learners yet.', href: `/institution/cohorts/${COHORT}?tab=invite` })
    for (const user of learners.slice(0, 4)) await run(`insert into cohort_members (cohort_id, user_id, status, joined_at) values ($1, $2, 'active', now())`, [COHORT, user])
    expect((await next()).title).toBe('Cohort 3 needs a facilitator.')
    await run('insert into cohort_facilitators (cohort_id, user_id) values ($1, $2)', [COHORT, HELPER])
    expect(await next()).toMatchObject({ title: 'Cohort 3 has been quiet.', support: '0 of 4 learners finished a lesson in the last seven days.' })
  })

  it('counts who finished a lesson of their own programme in seven days, each person once', async () => {
    const did = (user: string, days: number) => run(`insert into user_progress (user_id, lesson_id, course_id, completed_at) values ($1, $2, $3, now() - make_interval(days => $4))`, [user, LESSON, COURSE, days])
    await did(learners[0], 1)
    await did(learners[1], 6)
    await did(learners[2], 8)
    await did(learners[5], 1) // not one of theirs
    const { figures } = await open()
    expect(figures.my_cohorts.rows).toEqual([{ id: COHORT, name: 'Cohort 3', program: 'AI for Work', places: 4, learned: 2, starts: null, noFacilitator: false }])
    expect(figures.results).toEqual({ learners: 4, learned: 2 })
    expect((await next()).title).toBe('Nothing needs you right now.')
  })

  it('puts people who wait before everything, and sends their letters and not their names', async () => {
    await run(`insert into cohort_members (cohort_id, user_id, status, applied_at) values ($1, $2, 'pending_approval', now() - interval '2 days'), ($1, $3, 'pending_approval', now()), ($4, $5, 'pending_approval', now())`, [COHORT, learners[4], learners[5], THEIR_COHORT, learners[0]])
    const home = await open()
    expect(home.figures.next_step).toMatchObject({ kind: 'waiting', people: 2, elsewhere: 0, initials: ['LE', 'LF'] })
    expect(JSON.stringify(home)).not.toMatch(/Learner [A-F]|@sabitek|Their class|Theirs/)
  })

  it('stands when one block cannot be read, and shows a manager nothing about the team', async () => {
    const { before } = await change({ changes: [{ do: 'show', block: 'team' }] })
    const real = live.client
    live.client = { ...real, from: (t: string) => { if (t === 'institution_invites') throw new Error('down'); return real.from(t) }, auth: real.auth }
    const home = await open()
    live.client = real
    expect(home.figures.team).toBeNull()
    await change({ undo: before })
    expect(home.figures.my_cohorts.rows).toHaveLength(1)
    expect((await open(MANAGER)).choices.map((one: any) => one.id)).not.toContain('team')
  })
})

describe('the right to each figure is asked where it is read', () => {
  const facts = (userId: string, role: Role, institutionId = OURS) => factsOf({ userId, role, institutionId })
  it('whatever the page was told', async () => {
    await expect(loadTeam(facts(MANAGER, 'program_manager'))).rejects.toThrow('may not manageTeam')
    await expect(loadResults(facts(HELPER, 'facilitator'))).rejects.toThrow('may not seeReports')
    for (const role of ['viewer', 'instructor', 'learner'] as const) await expect(facts(HELPER, role).summary()).rejects.toThrow('may not runCohorts')
  })
  it('a facilitator gets the cohorts they run and no others', async () => {
    await run(`insert into cohorts (id, program_id, name, slug, status) values ($1, $2, 'Cohort 9', 'c9', 'active')`, [id(39), PROGRAM])
    expect((await facts(ADMIN, 'institution_admin').summary()).cohorts.map((one) => one.name)).toEqual(['Cohort 3', 'Cohort 9'])
    expect((await facts(HELPER, 'facilitator').summary()).cohorts.map((one) => one.name)).toEqual(['Cohort 3'])
    await expect(facts(HELPER, 'facilitator').waitingInitials(THEIR_COHORT)).rejects.toThrow('not their cohort')
    await run('delete from cohorts where id = $1', [id(39)])
  })
  it('sign-in names are counted, and neither a name nor a password is sent', async () => {
    await run(`insert into class_accounts (user_id, institution_id, cohort_id, import_key, name_key) values ($1, $2, $3, $4, 'learner a')`, [learners[0], OURS, COHORT, id(900)])
    const seen = await loadClassAccess(facts(HELPER, 'facilitator'))
    expect(seen).toEqual({ rows: [{ id: COHORT, name: 'Cohort 3', logins: 1 }], more: 0, mayMake: false })
  })
  it('the counting function is for the server only', async () => {
    for (const role of ['anon', 'authenticated'])
      expect((await run(`select has_function_privilege($1, 'public.organisation_home(uuid, timestamptz, uuid)', 'execute') as may`, [role]))[0].may).toBe(false)
  })
})

describe('changing it', () => {
  it('in one organisation leaves the page in another as it was', async () => {
    await run(`insert into institution_members (institution_id, user_id, role, status, created_at) values ($1, $2, 'institution_admin', 'active', now() - interval '90 days')`, [THEIRS, ADMIN])
    live.flag = true
    const there = await change({ changes: [{ do: 'first', block: 'team' }] })
    expect(there.home.organisation.name).toBe('Other School')
    await run('delete from institution_members where institution_id = $1 and user_id = $2', [THEIRS, ADMIN])
    expect(await open()).toMatchObject({ organisation: { name: 'Skills Centre' }, changed: false })
  })

  it('with the AI off, sends nothing and keeps nothing, and the rules still work', async () => {
    live.ai = false
    expect(await change({ wish: 'whichever one Amina keeps asking me about' })).toMatchObject({ understood: false, why: 'unclear' })
    expect((await change({ wish: 'hide the results' })).told).toBe('“This week” is hidden.')
    expect(live.asked).toHaveLength(0)
    expect(await run('select 1 from adaptive_answers')).toHaveLength(0)
    await change({ undo: null })
  })

  it('moves, hides and undoes, for that person only', async () => {
    const before = order(await open())
    const moved = await change({ changes: [{ do: 'first', block: 'results' }] })
    expect(moved).toMatchObject({ understood: true, told: '“This week” is first now.' })
    expect(moved.before?.changes ?? []).toEqual([])
    expect(order(moved.home).slice(0, 2)).toEqual(['next_step', 'results'])
    expect(order(await open())[1]).toBe('results')
    expect((await open(MANAGER)).changed).toBe(false)
    await change({ undo: moved.before })
    expect(order(await open())).toEqual(before)
  })

  it('refuses what is not a change, a block that is not theirs, and anybody else’s page', async () => {
    for (const body of [{}, { changes: [] }, { changes: [{ do: 'run', code: '1' }] }, { changes: [{ do: 'less' }], userId: MANAGER }, { wish: '' }, { undo: { v: 2, changes: [] } }, null])
      expect((await change(body)).http, JSON.stringify(body)).toBe(400)
    expect((await change({ changes: [{ do: 'first', block: 'team' }] }, MANAGER)).http).toBe(400)
    expect((await change({ changes: [{ do: 'first', block: 'ai_spend' }] })).http).toBe(400)
  })

  it('understands the usual wishes without an AI, asks it once for a new one, and never again for the same', async () => {
    expect((await change({ wish: 'Put my intakes first please' })).told).toBe('“Your cohorts” is first now.')
    expect(live.asked).toHaveLength(0)
    live.answer = '{"changes":[{"do":"first","block":"waiting_requests"},{"do":"hide","block":"results"}]}'
    const wish = 'i look at who wants to come in before tea and results are not for me'
    expect((await change({ wish })).home.plan.blocks[1].id).toBe('waiting_requests')
    expect((await change({ wish }, MANAGER)).understood).toBe(true)
    expect((await change({ wish }, MANAGER)).understood).toBe(true)
    expect(live.asked).toHaveLength(2) // once for each role
    expect(live.asked[0]).toMatchObject({ provider: 'deepseek', json: true, temperature: 0, feature: 'page_wish', prompt: `wish: ${wish}` })
    expect(JSON.stringify(live.asked[0])).not.toMatch(/Ngozi|Skills Centre|sabitek\.test/)
    expect(JSON.stringify(await run('select * from adaptive_answers'))).not.toMatch(/tea/)
  })

  it('says so when it is not understood, and changes nothing', async () => {
    await change({ undo: null })
    live.answer = '{"changes":[{"do":"first","block":"ai_spend"}]}'
    expect(await change({ wish: 'could the spending thing go somewhere nicer' })).toMatchObject({ understood: false, why: 'cannot' })
    live.answer = 'Sure! Here you go'
    expect(await change({ wish: 'hmm whichever you think is best really' })).toMatchObject({ understood: false, why: 'unclear' })
    expect((await open()).changed).toBe(false)
  })
})
