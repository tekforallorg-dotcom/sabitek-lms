/**
 * Setting up an approved school, and closing the account of its only admin: the
 * server routes against the live schema, with its triggers, in memory.
 */
import type { PGlite } from '@electric-sql/pglite'
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { clientFor, liveDatabase } from './live-schema'

const live = vi.hoisted(() => ({ client: null as any, userId: '' as string | null, mail: [] as any[], mailFails: false }))
vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: (t: string) => live.client.from(t), rpc: (n: string, a: object) => live.client.rpc(n, a), get auth() { return live.client.auth } },
}))
vi.mock('@/lib/email', () => ({
  sendWorkspaceWelcomeEmail: async (mail: object) => (live.mail.push(mail), live.mailFails ? { error: { message: 'bad key' } } : { data: {} }),
  sendApplicationRejectionEmail: async () => ({ data: {} }),
}))
vi.mock('@/lib/rate-limit', async (original) => ({ ...(await original<object>()), rateLimit: () => ({ success: true }) }))

import { PATCH as review } from '@/app/api/institution-applications/[id]/route'
import { GET as list } from '@/app/api/institution-applications/route'
import { PATCH as changeUser } from '@/app/api/admin/users/[userId]/route'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [BOSS, HEAD, SECOND] = [1, 2, 3].map(id)
const APPLICATION = id(50)

let pg: PGlite
const run = (q: string, v: unknown[] = []) => pg.query<Record<string, any>>(q, v).then((r) => r.rows)
const ask = (body: object) => new NextRequest('http://sabitek.test/', { method: 'PATCH', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body) })
const act = async (action: string) => {
  const answer = await review(ask({ action }), { params: Promise.resolve({ id: APPLICATION }) })
  return { http: answer.status, ...(await answer.json()) }
}
const row = async () => {
  const answer = await list(new NextRequest('http://sabitek.test/?status=all', { headers: { authorization: 'Bearer t' } }))
  return (await answer.json()).applications[0]
}
const schools = () => run('select id, name, slug, status from institutions order by slug')
const person = async (user: string, email: string) => {
  await run(`insert into signup_passes (email, user_id, purpose, expires_at) values ($1, $2, 'institution_application', now() + interval '1 minute')`, [email, user])
  await run('insert into auth.users (id, email, encrypted_password, raw_user_meta_data) values ($1, $2, $3, $4)', [user, email, 'own password', { full_name: email }])
}
/** From now on, this write is refused; `mend` puts it right. */
const broken = async (table: string, when = 'insert') => {
  await pg.exec(`create function break_it() returns trigger language plpgsql as $$ begin raise exception 'down'; end $$;
    create trigger break_it before ${when} on ${table} for each row execute function break_it();`)
  return () => pg.exec('drop function break_it() cascade')
}

beforeAll(async () => {
  pg = await liveDatabase('20270105')
  live.client = clientFor(pg, () => live.userId)
  await person(BOSS, 'boss@sabitek.test')
  await run('update users set is_super_admin = true where id = $1', [BOSS])
  await run(`insert into institution_applications (id, full_name, email, organisation_name, org_type, description) values ($1, 'Ngozi Head', 'Head@Hilltop.test', 'Hilltop School', 'school', 'x')`, [APPLICATION])
}, 60_000)
beforeEach(async () => {
  Object.assign(live, { userId: BOSS, mailFails: false })
  live.mail.length = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await pg.exec(`drop function if exists break_it() cascade;
    update institution_applications set institution_id = null, status = 'pending';
    delete from institutions; delete from audit_logs; delete from signup_passes;
    delete from users where email ilike '%hilltop%'; delete from auth.users where email ilike '%hilltop%';`)
})

describe('approving a school', () => {
  it('makes the account, the school and the place, writes once, and says ready', async () => {
    const answer = await act('approve')
    expect(answer).toMatchObject({ http: 200, provisioned: true, email_sent: true })
    expect(answer.message).toContain('Hilltop School is ready')
    expect(await schools()).toMatchObject([{ id: APPLICATION, slug: 'hilltop-school', status: 'approved' }])
    expect(await run(`select m.role, m.status, u.email from institution_members m join users u on u.id = m.user_id`)).toEqual([
      { role: 'institution_admin', status: 'active', email: 'head@hilltop.test' },
    ])
    expect(live.mail).toHaveLength(1)
    expect(live.mail[0].tempPassword).toBe((await run(`select encrypted_password p from auth.users where email = 'head@hilltop.test'`))[0].p)
    expect(await row()).toMatchObject({ status: 'approved', ready: true })
  })

  it('when the place cannot be given: not ready, no email, and finished from the row', async () => {
    const mend = await broken('institution_members')
    const answer = await act('approve')
    expect(answer).toMatchObject({ http: 200, provisioned: false, email_sent: false })
    expect(answer.message).toContain('not ready yet')
    expect(live.mail).toEqual([])
    expect(await row()).toMatchObject({ status: 'approved', ready: false })
    // Still broken: the same answer, and nothing twice.
    expect(await act('finish_setup')).toMatchObject({ provisioned: false })
    await mend()

    expect(await act('finish_setup')).toMatchObject({ provisioned: true, email_sent: true })
    expect(await schools()).toHaveLength(1)
    expect(await row()).toMatchObject({ ready: true })
    // The password from the first try was never sent: this one is theirs.
    expect(live.mail).toHaveLength(1)
    expect(live.mail[0].tempPassword).toBe((await run(`select encrypted_password p from auth.users where email = 'head@hilltop.test'`))[0].p)
  })

  it.each(['users', 'institutions'])('when %s cannot be written, it can be finished later', async (table) => {
    const mend = await broken(table)
    expect(await act('approve')).toMatchObject({ provisioned: false })
    await mend()
    expect(await act('finish_setup')).toMatchObject({ provisioned: true })
    expect(await schools()).toHaveLength(1)
    expect(await run(`select 1 from auth.users where email = 'head@hilltop.test'`)).toHaveLength(1)
  })

  it('a school made before its application could say so is found again', async () => {
    const mend = await broken('institution_applications', 'update of institution_id')
    expect(await act('approve')).toMatchObject({ provisioned: false })
    expect(await schools()).toHaveLength(1)
    await mend()
    expect(await act('finish_setup')).toMatchObject({ provisioned: true })
    expect(await schools()).toHaveLength(1)
  })

  it('finishes one the release before this one left without an admin', async () => {
    await person(HEAD, 'head@hilltop.test')
    await run(`insert into institutions (id, name, slug, created_by, status) values ($1, 'Hilltop School', 'hilltop-school', $2, 'approved')`, [id(60), HEAD])
    await run(`update institution_applications set status = 'approved', institution_id = $1`, [id(60)])
    expect(await row()).toMatchObject({ ready: false })
    expect(await act('finish_setup')).toMatchObject({ provisioned: true, institution_id: id(60) })
    expect(await schools()).toHaveLength(1)
    // They had an account of their own: their password is left alone.
    expect(live.mail[0]).toMatchObject({ isNewUser: false, tempPassword: undefined })
  })

  it('a second school of the same name gets its own address', async () => {
    await run(`insert into institutions (id, name, slug, created_by) values ($1, 'Hilltop School', 'hilltop-school', $2)`, [id(60), BOSS])
    await act('approve')
    expect((await schools()).map((s) => s.slug)).toEqual(['hilltop-school', 'hilltop-school-1'])
  })

  it('not for a closed account, and it says what to do', async () => {
    await person(HEAD, 'head@hilltop.test')
    await run(`update users set status = 'suspended' where id = $1`, [HEAD])
    const answer = await act('approve')
    expect(answer).toMatchObject({ provisioned: false })
    expect(answer.message).toContain('account is closed')
    expect(await schools()).toEqual([])
  })

  it('leaves a school alone that somebody else runs by now', async () => {
    await act('approve')
    await person(SECOND, 'second@hilltop.test')
    await run(`insert into institution_members (institution_id, user_id, role, status) values ($1, $2, 'institution_admin', 'active')`, [APPLICATION, SECOND])
    await run(`delete from institution_members where user_id <> $1`, [SECOND])
    live.mail.length = 0
    expect(await act('finish_setup')).toMatchObject({ provisioned: true, email_sent: null })
    expect(await run('select user_id from institution_members')).toEqual([{ user_id: SECOND }])
    expect(live.mail).toEqual([])
  })

  it('a second approval, or finishing one that is not approved, changes nothing', async () => {
    expect(await act('finish_setup')).toMatchObject({ http: 409 })
    expect(await act('send_welcome')).toMatchObject({ http: 409 })
    await act('approve')
    expect(await act('approve')).toMatchObject({ already_reviewed: true })
    expect(live.mail).toHaveLength(1)
  })
})

describe('the welcome email again', () => {
  it('with a new first password until they have signed in, and never after', async () => {
    live.mailFails = true
    const answer = await act('approve')
    expect(answer).toMatchObject({ provisioned: true, email_sent: false })
    expect(answer.message).toContain('ready, but the welcome email was not sent')

    live.mailFails = false
    expect(await act('send_welcome')).toMatchObject({ email_sent: true })
    const [first, second] = live.mail
    expect(second.tempPassword).toBeTruthy()
    expect(second.tempPassword).not.toBe(first.tempPassword)

    await run(`update auth.users set last_sign_in_at = now(), encrypted_password = 'chosen' where email = 'head@hilltop.test'`)
    expect(await act('send_welcome')).toMatchObject({ email_sent: true })
    expect(live.mail[2]).toMatchObject({ isNewUser: false, tempPassword: undefined })
    expect((await run(`select encrypted_password p from auth.users where email = 'head@hilltop.test'`))[0].p).toBe('chosen')
  })

  it('not to somebody who no longer runs the school', async () => {
    await act('approve')
    await person(SECOND, 'second@hilltop.test')
    await run(`insert into institution_members (institution_id, user_id, role, status) values ($1, $2, 'institution_admin', 'active')`, [APPLICATION, SECOND])
    await run(`delete from institution_members where user_id <> $1`, [SECOND])
    const answer = await act('send_welcome')
    expect(answer).toMatchObject({ email_sent: false })
    expect(answer.message).toContain('not an admin')
    expect(live.mail).toHaveLength(1)
  })

  it('by a super admin only', async () => {
    await act('approve')
    await person(SECOND, 'second@hilltop.test')
    live.userId = SECOND
    expect((await act('send_welcome')).http).toBe(403)
    expect((await act('finish_setup')).http).toBe(403)
  })
})

describe('closing the account of a school’s only admin', () => {
  const close = async (body: object) => {
    const answer = await changeUser(ask(body), { params: Promise.resolve({ userId: HEAD }) })
    return { http: answer.status, ...(await answer.json()) }
  }
  const statusOf = async () => (await run('select status from users where id = $1', [HEAD]))[0].status
  beforeEach(async () => {
    await person(HEAD, 'head@hilltop.test')
    await person(SECOND, 'second@hilltop.test')
    await run(`insert into institutions (id, name, slug, created_by) values ($1, 'Hilltop', 'hilltop', $3), ($2, 'Valley', 'valley', $3)`, [id(60), id(61), HEAD])
    await run(`insert into institution_members (institution_id, user_id, role, status) values ($1, $3, 'institution_admin', 'active'), ($2, $3, 'institution_admin', 'active'), ($2, $4, 'institution_admin', 'active')`, [id(60), id(61), HEAD, SECOND])
  })

  it.each(['suspend', 'deactivate', 'delete'])('%s: asks first, naming only the schools left without one', async (action) => {
    expect(await close({ action, reason: 'x' })).toMatchObject({ http: 409, schools: ['Hilltop'] })
    expect(await statusOf()).toBe('active')
    expect(await close({ action, reason: 'x', confirmed: true })).toMatchObject({ http: 200, success: true })
    expect(await statusOf()).not.toBe('active')
    expect((await close({ action: 'activate' })).http).toBe(200)
  })

  it('another admin with a closed account does not count as one', async () => {
    await run(`update users set status = 'suspended' where id = $1`, [SECOND])
    expect((await close({ action: 'suspend' })).schools).toEqual(['Hilltop', 'Valley'])
  })

  it('does not ask about anybody else', async () => {
    await run(`insert into institution_members (institution_id, user_id, role, status) values ($1, $2, 'institution_admin', 'active')`, [id(60), SECOND])
    expect((await close({ action: 'suspend' })).http).toBe(200)
  })
})
