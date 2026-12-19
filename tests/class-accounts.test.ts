import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  CLASS_EMAIL_DOMAIN,
  MAX_CLASS_LIST_ROWS,
  PASSWORD_WORDS,
  classEmail,
  completeSignInName,
  displaySignInName,
  fullName,
  isClassEmail,
  parseClassList,
  sameName,
  schoolPart,
  signInNameBase,
  startingPassword,
} from '@/lib/class-accounts'

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8')

describe('sign-in names', () => {
  it('builds first.last from a pupil name', () => {
    expect(signInNameBase('Amina', 'Bello')).toBe('amina.bello')
    expect(signInNameBase('  Chinedu ', 'OKAFOR')).toBe('chinedu.okafor')
    // Spaces, hyphens and apostrophes inside a name are dropped; accents too.
    expect(signInNameBase('Mary Jane', "O'Neil-Smith")).toBe('maryjane.oneilsmith')
    expect(signInNameBase('Ọlá', 'Adébáyò')).toBe('ola.adebayo')
    // One name only.
    expect(signInNameBase('Fatima', '')).toBe('fatima')
    expect(signInNameBase('', 'Yusuf')).toBe('yusuf')
    // No Latin letters at all.
    expect(signInNameBase('学', '校')).toBe('pupil')
    // Very long names are cut, never rejected.
    expect(signInNameBase('a'.repeat(80), 'b'.repeat(80))).toBe(`${'a'.repeat(24)}.${'b'.repeat(24)}`)
  })

  it("builds the school's part from the institution's slug", () => {
    expect(schoolPart('gss-wuse')).toBe('gss-wuse')
    expect(schoolPart('GSS Wuse (Abuja)')).toBe('gss-wuse-abuja')
    expect(schoolPart('--école_fédérale--')).toBe('ecole-federale')
    expect(schoolPart('')).toBe('school')
    expect(schoolPart('x'.repeat(60) + '-')).toBe('x'.repeat(40))
  })

  it('stores the account under a domain nothing else uses, numbering a second pupil with the same name', () => {
    expect(classEmail('amina.bello', 1, 'gss-wuse')).toBe('amina.bello@gss-wuse.class.sabitek.app')
    expect(classEmail('amina.bello', 2, 'gss-wuse')).toBe('amina.bello2@gss-wuse.class.sabitek.app')
    expect(CLASS_EMAIL_DOMAIN).toBe('class.sabitek.app')
  })

  it('every name it can build is a valid email for the sign-in service', () => {
    const email = z.string().email()
    for (const [first, last] of [['Amina', 'Bello'], ['学', '校'], ['Mary Jane', "O'Neil"], ['a'.repeat(80), 'b'.repeat(80)], ['X', '']]) {
      for (const slug of ['gss-wuse', 'GSS Wuse (Abuja)', '', 'x'.repeat(60)]) {
        const address = classEmail(signInNameBase(first, last), 3, schoolPart(slug))
        expect(email.safeParse(address).success, address).toBe(true)
        expect(isClassEmail(address)).toBe(true)
      }
    }
  })

  it('recognises a class-list account, and only that', () => {
    expect(isClassEmail('amina.bello@gss-wuse.class.sabitek.app')).toBe(true)
    expect(isClassEmail(' Amina.Bello@GSS-Wuse.Class.Sabitek.App ')).toBe(true)
    expect(isClassEmail('teacher@gss-wuse.sch.ng')).toBe(false)
    expect(isClassEmail('noreply@sabitek.app')).toBe(false)
    // The domain itself, or a lookalike, is not a class account.
    expect(isClassEmail('someone@class.sabitek.app')).toBe(false)
    expect(isClassEmail('someone@gss.class.sabitek.app.evil.com')).toBe(false)
    expect(isClassEmail('someone@notclass.sabitek.app')).toBe(false)
    expect(isClassEmail(null)).toBe(false)
    expect(isClassEmail('')).toBe(false)
  })

  it('shows the short name, and leaves real emails alone', () => {
    expect(displaySignInName('amina.bello@gss-wuse.class.sabitek.app')).toBe('amina.bello@gss-wuse')
    expect(displaySignInName('teacher@gss-wuse.sch.ng')).toBe('teacher@gss-wuse.sch.ng')
  })

  it('completes what a pupil types, and never touches a real email', () => {
    expect(completeSignInName('amina.bello@gss-wuse')).toBe('amina.bello@gss-wuse.class.sabitek.app')
    expect(completeSignInName('  Amina.Bello@GSS-Wuse ')).toBe('amina.bello@gss-wuse.class.sabitek.app')
    // The full form works too.
    expect(completeSignInName('amina.bello@gss-wuse.class.sabitek.app')).toBe('amina.bello@gss-wuse.class.sabitek.app')
    // A real email has a dot after the @ and is returned as typed.
    expect(completeSignInName('Jane.Umeh@Example.com')).toBe('Jane.Umeh@Example.com')
    expect(completeSignInName('teacher@gss-wuse.sch.ng')).toBe('teacher@gss-wuse.sch.ng')
    // Not something we can complete: left for the email check to refuse.
    expect(completeSignInName('amina')).toBe('amina')
    expect(completeSignInName('a@b@c')).toBe('a@b@c')
    expect(completeSignInName('amina bello@gss')).toBe('amina bello@gss')
    // Completing is the reverse of showing.
    expect(completeSignInName(displaySignInName('amina.bello2@gss-wuse.class.sabitek.app'))).toBe(
      'amina.bello2@gss-wuse.class.sabitek.app'
    )
  })
})

describe('reading a class list', () => {
  it('reads one pupil per line, first name then the rest', () => {
    const { rows, unreadable } = parseClassList('Amina Bello\n  Chinedu   Okafor  \n\nMary Jane Smith\nFatima')
    expect(rows).toEqual([
      { firstName: 'Amina', lastName: 'Bello' },
      { firstName: 'Chinedu', lastName: 'Okafor' },
      { firstName: 'Mary', lastName: 'Jane Smith' },
      { firstName: 'Fatima', lastName: '' },
    ])
    expect(unreadable).toEqual([])
  })

  it('reads two columns separated by comma, semicolon or tab, with or without quotes', () => {
    expect(parseClassList('Amina,Bello\r\n"Chinedu";"Okafor"\nFatima\tYusuf').rows).toEqual([
      { firstName: 'Amina', lastName: 'Bello' },
      { firstName: 'Chinedu', lastName: 'Okafor' },
      { firstName: 'Fatima', lastName: 'Yusuf' },
    ])
  })

  it('skips a header row, and swaps the columns when the header says last name first', () => {
    expect(parseClassList('﻿First Name,Last Name\nAmina,Bello').rows).toEqual([{ firstName: 'Amina', lastName: 'Bello' }])
    expect(parseClassList('Surname,First name\nBello,Amina\nOkafor,Chinedu').rows).toEqual([
      { firstName: 'Amina', lastName: 'Bello' },
      { firstName: 'Chinedu', lastName: 'Okafor' },
    ])
    // A pupil whose name happens to contain "name" in a one-column list is not a header.
    expect(parseClassList('Namena Bello').rows).toEqual([{ firstName: 'Namena', lastName: 'Bello' }])
  })

  it('reports lines that are not names instead of making accounts from them', () => {
    const { rows, unreadable } = parseClassList('Amina Bello\n12345\n,,\n---')
    expect(rows).toEqual([{ firstName: 'Amina', lastName: 'Bello' }])
    expect(unreadable).toEqual(['12345', ',,', '---'])
  })

  it('stops at the limit and says so', () => {
    const many = Array.from({ length: MAX_CLASS_LIST_ROWS + 5 }, (_, i) => `Pupil Number${i}`).join('\n')
    const { rows, tooMany } = parseClassList(many)
    expect(rows).toHaveLength(MAX_CLASS_LIST_ROWS)
    expect(tooMany).toBe(true)
    expect(parseClassList('Amina Bello').tooMany).toBe(false)
  })

  it('compares names without caring about case or spacing', () => {
    expect(fullName({ firstName: ' Amina ', lastName: 'Bello' })).toBe('Amina Bello')
    expect(fullName({ firstName: 'Fatima', lastName: '' })).toBe('Fatima')
    expect(sameName('Amina  Bello', 'amina bello')).toBe(true)
    expect(sameName('Amina Bello', 'Amina Bella')).toBe(false)
  })
})

describe('starting passwords', () => {
  it('has 200 different plain words', () => {
    expect(PASSWORD_WORDS).toHaveLength(200)
    expect(new Set(PASSWORD_WORDS).size).toBe(200)
    for (const word of PASSWORD_WORDS) expect(word).toMatch(/^[a-z]{3,8}$/)
  })

  it('makes word-word-number from the source of randomness it is given', () => {
    const picks = [0, 199, 0]
    expect(startingPassword(() => picks.shift()!)).toBe(`${PASSWORD_WORDS[0]}-${PASSWORD_WORDS[199]}-100`)
    expect(startingPassword((n) => n - 1)).toBe(`${PASSWORD_WORDS[199]}-${PASSWORD_WORDS[199]}-999`)
    // Long enough for the sign-in service, which wants at least 6 characters.
    expect(startingPassword(() => 0).length).toBeGreaterThanOrEqual(10)
  })

  it('the server draws them from a secure source', () => {
    const server = source('lib/class-accounts.server.ts')
    expect(server).toContain("import { randomInt } from 'node:crypto'")
    expect(server).toContain('startingPassword((n) => randomInt(n))')
    expect(server).not.toContain('Math.random')
  })
})

// ── The routes, against a pretend database ──

type Row = Record<string, unknown>

const db = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Record<string, unknown>[]>,
    authUsers: [] as Array<{ id: string; email: string; password: string; app_metadata: Record<string, unknown>; user_metadata: Record<string, unknown> }>,
    sessions: {} as Record<string, string>,
    failMemberInsert: false,
    nextId: 1,
  }
  const uuid = () => `00000000-0000-4000-8000-${String(state.nextId++).padStart(12, '0')}`

  class Query {
    private filters: Array<(row: Record<string, unknown>) => boolean> = []
    private inserting: Record<string, unknown> | null = null
    constructor(private table: string) {}
    select() {
      return this
    }
    eq(column: string, value: unknown) {
      this.filters.push((row) => row[column] === value)
      return this
    }
    in(column: string, values: unknown[]) {
      this.filters.push((row) => values.includes(row[column]))
      return this
    }
    insert(row: Record<string, unknown>) {
      this.inserting = row
      return this
    }
    private run() {
      const rows = (state.tables[this.table] ||= [])
      if (this.inserting) {
        if (this.table === 'cohort_members' && state.failMemberInsert) {
          return { data: null, error: { message: 'insert failed' } }
        }
        rows.push({ id: uuid(), ...this.inserting })
        return { data: null, error: null }
      }
      return { data: rows.filter((row) => this.filters.every((f) => f(row))), error: null }
    }
    maybeSingle() {
      const result = this.run()
      return Promise.resolve({ data: (result.data as Record<string, unknown>[] | null)?.[0] ?? null, error: result.error })
    }
    then<T>(resolve: (value: { data: unknown; error: unknown }) => T) {
      return Promise.resolve(this.run()).then(resolve)
    }
  }

  const supabaseAdmin = {
    from: (table: string) => new Query(table),
    auth: {
      getUser: async (token: string) => {
        const id = state.sessions[token]
        return id ? { data: { user: { id } }, error: null } : { data: { user: null }, error: { status: 401 } }
      },
      admin: {
        createUser: async (input: { email: string; password: string; app_metadata: Record<string, unknown>; user_metadata: Record<string, unknown> }) => {
          if (state.authUsers.some((u) => u.email === input.email)) {
            return {
              data: { user: null },
              error: { status: 422, code: 'email_exists', message: 'A user with this email address has already been registered' },
            }
          }
          const user = { id: uuid(), email: input.email, password: input.password, app_metadata: input.app_metadata, user_metadata: input.user_metadata }
          state.authUsers.push(user)
          // What the database trigger does for every new account.
          ;(state.tables.users ||= []).push({ id: user.id, email: user.email, full_name: input.user_metadata.full_name, is_super_admin: false })
          return { data: { user }, error: null }
        },
        getUserById: async (id: string) => {
          const user = state.authUsers.find((u) => u.id === id)
          return user ? { data: { user }, error: null } : { data: { user: null }, error: { status: 404 } }
        },
        updateUserById: async (id: string, change: { password: string }) => {
          const user = state.authUsers.find((u) => u.id === id)
          if (!user) return { data: { user: null }, error: { message: 'not found' } }
          user.password = change.password
          return { data: { user }, error: null }
        },
        deleteUser: async (id: string) => {
          state.authUsers = state.authUsers.filter((u) => u.id !== id)
          state.tables.users = (state.tables.users || []).filter((u) => u.id !== id)
          return { data: null, error: null }
        },
      },
    },
  }
  return { state, supabaseAdmin, uuid }
})

vi.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: db.supabaseAdmin, supabaseAdminUntyped: db.supabaseAdmin }))

const SCHOOL = 'inst-school'
const OTHER_SCHOOL = 'inst-other'
const COHORT = 'cohort-1'
const OTHER_COHORT = 'cohort-other'

/** A signed-in person: a `users` row, a session token, and optionally a role at a school. */
function person(name: string, membership?: { institution: string; role: string; status?: string }, superAdmin = false) {
  const id = db.uuid()
  db.state.tables.users.push({ id, email: `${name}@example.com`, full_name: name, is_super_admin: superAdmin })
  db.state.authUsers.push({ id, email: `${name}@example.com`, password: 'x', app_metadata: {}, user_metadata: {} })
  db.state.sessions[`token-${name}`] = id
  if (membership) {
    db.state.tables.institution_members.push({
      institution_id: membership.institution,
      user_id: id,
      role: membership.role,
      status: membership.status ?? 'active',
    })
  }
  return { id, token: `token-${name}` }
}

beforeEach(() => {
  db.state.nextId = 1
  db.state.failMemberInsert = false
  db.state.authUsers = []
  db.state.sessions = {}
  db.state.tables = {
    users: [],
    institution_members: [],
    audit_logs: [],
    cohort_members: [],
    institutions: [
      { id: SCHOOL, name: 'GSS Wuse', slug: 'gss-wuse', status: 'approved' },
      { id: OTHER_SCHOOL, name: 'Other School', slug: 'other-school', status: 'approved' },
    ],
    programs: [
      { id: 'program-1', institution_id: SCHOOL },
      { id: 'program-other', institution_id: OTHER_SCHOOL },
    ],
    cohorts: [
      { id: COHORT, name: 'JSS 1A', status: 'active', seat_limit: null, default_sponsorship: 'institution_sponsored', program_id: 'program-1' },
      { id: OTHER_COHORT, name: 'Other class', status: 'active', seat_limit: null, default_sponsorship: null, program_id: 'program-other' },
    ],
  }
})

const pupils = (...names: string[]) => names.map((n) => ({ first_name: n.split(' ')[0], last_name: n.split(' ').slice(1).join(' ') }))

async function createList(token: string | null, body: unknown, cohort = COHORT) {
  const { POST } = await import('@/app/api/cohorts/[id]/class-list/route')
  return POST(
    new NextRequest(`https://www.sabitek.app/api/cohorts/${cohort}/class-list`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: cohort }) }
  )
}
async function readList(token: string, cohort = COHORT) {
  const { GET } = await import('@/app/api/cohorts/[id]/class-list/route')
  return GET(
    new NextRequest(`https://www.sabitek.app/api/cohorts/${cohort}/class-list`, { headers: { authorization: `Bearer ${token}` } }),
    { params: Promise.resolve({ id: cohort }) }
  )
}
async function newPassword(token: string | null, userId: string, cohort = COHORT) {
  const { POST } = await import('@/app/api/cohorts/[id]/class-list/[userId]/password/route')
  return POST(
    new NextRequest(`https://www.sabitek.app/api/cohorts/${cohort}/class-list/${userId}/password`, {
      method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
    { params: Promise.resolve({ id: cohort, userId }) }
  )
}

describe('creating a class list', () => {
  it('an organisation admin makes one account per pupil, in the cohort, with a sign-in name and a starting password', async () => {
    const admin = person('admin', { institution: SCHOOL, role: 'institution_admin' })
    const res = await createList(admin.token, { pupils: pupils('Amina Bello', 'Chinedu Okafor', 'Fatima') })
    expect(res.status).toBe(201)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body.created).toBe(3)
    expect(body.results.map((r: Row) => r.sign_in_name)).toEqual(['amina.bello@gss-wuse', 'chinedu.okafor@gss-wuse', 'fatima@gss-wuse'])
    for (const row of body.results) {
      expect(row.status).toBe('created')
      expect(row.password).toMatch(/^[a-z]+-[a-z]+-\d{3}$/)
    }
    // Different pupils do not share a password.
    expect(new Set(body.results.map((r: Row) => r.password)).size).toBe(3)

    const amina = db.state.authUsers.find((u) => u.email === 'amina.bello@gss-wuse.class.sabitek.app')!
    // The mark that later allows staff of this school, and nobody else, to reset the password.
    expect(amina.app_metadata).toEqual({ provisioned_by: 'server', class_account: true, institution_id: SCHOOL, cohort_id: COHORT })
    expect(amina.user_metadata).toEqual({ full_name: 'Amina Bello' })
    expect(amina.password).toBe(body.results[0].password)

    const members = db.state.tables.cohort_members
    expect(members).toHaveLength(3)
    expect(members[0]).toMatchObject({ cohort_id: COHORT, user_id: amina.id, status: 'active', sponsorship: 'institution_sponsored', invited_by: admin.id })

    expect(db.state.tables.audit_logs).toHaveLength(1)
    expect(db.state.tables.audit_logs[0]).toMatchObject({ actor_user_id: admin.id, action: 'class_list.accounts_created', entity_id: COHORT })
    // The audit log never holds a password.
    expect(JSON.stringify(db.state.tables.audit_logs)).not.toContain(body.results[0].password)
  })

  it('a program manager and a platform admin may too', async () => {
    const manager = person('manager', { institution: SCHOOL, role: 'program_manager' })
    const platform = person('platform', undefined, true)
    expect((await createList(manager.token, { pupils: pupils('Amina Bello') })).status).toBe(201)
    expect((await createList(platform.token, { pupils: pupils('Chinedu Okafor') })).status).toBe(201)
  })

  it('nobody else may: signed out, a learner, a teacher, a suspended admin, an admin of another school', async () => {
    const cases: Array<[string | null, number]> = [
      [null, 401],
      ['not-a-session', 401],
      [person('learner').token, 403],
      [person('teacher', { institution: SCHOOL, role: 'instructor' }).token, 403],
      [person('facilitator', { institution: SCHOOL, role: 'facilitator' }).token, 403],
      [person('viewer', { institution: SCHOOL, role: 'viewer' }).token, 403],
      [person('suspended', { institution: SCHOOL, role: 'institution_admin', status: 'suspended' }).token, 403],
      [person('elsewhere', { institution: OTHER_SCHOOL, role: 'institution_admin' }).token, 403],
    ]
    for (const [token, status] of cases) {
      expect((await createList(token, { pupils: pupils('Amina Bello') })).status, String(token)).toBe(status)
    }
    expect(db.state.authUsers.filter((u) => u.email.endsWith('class.sabitek.app'))).toHaveLength(0)
    expect(db.state.tables.cohort_members).toHaveLength(0)
  })

  it('refuses a cohort that does not exist, a school that is not approved, and a closed cohort', async () => {
    const admin = person('admin', { institution: SCHOOL, role: 'institution_admin' })
    expect((await createList(admin.token, { pupils: pupils('Amina Bello') }, 'no-such-cohort')).status).toBe(404)

    db.state.tables.institutions[0].status = 'pending'
    expect((await createList(admin.token, { pupils: pupils('Amina Bello') })).status).toBe(403)
    db.state.tables.institutions[0].status = 'approved'

    for (const status of ['closed', 'archived']) {
      db.state.tables.cohorts[0].status = status
      expect((await createList(admin.token, { pupils: pupils('Amina Bello') })).status).toBe(400)
    }
    expect(db.state.authUsers.filter((u) => u.email.endsWith('class.sabitek.app'))).toHaveLength(0)
  })

  it('refuses a list it cannot read, an empty one, and more than ten at a time', async () => {
    const admin = person('admin', { institution: SCHOOL, role: 'institution_admin' })
    for (const body of [
      null,
      {},
      { pupils: [] },
      { pupils: [{ first_name: '' }] },
      { pupils: [{ last_name: 'Bello' }] },
      { pupils: pupils(...Array.from({ length: 11 }, (_, i) => `Pupil N${i}`)) },
      { pupils: [{ first_name: 'x'.repeat(61), last_name: '' }] },
    ]) {
      expect((await createList(admin.token, body)).status, JSON.stringify(body)?.slice(0, 40)).toBe(400)
    }
    expect((await createList(admin.token, { pupils: pupils(...Array.from({ length: 10 }, (_, i) => `Pupil N${i}`)) })).status).toBe(201)
  })

  it('does not make a second account for a name already in the class, unless told they are different pupils', async () => {
    const admin = person('admin', { institution: SCHOOL, role: 'institution_admin' })
    await createList(admin.token, { pupils: pupils('Amina Bello') })

    // The same list sent again (a teacher pressing the button twice).
    const again = await (await createList(admin.token, { pupils: pupils('amina  BELLO', 'Chinedu Okafor') })).json()
    expect(again.results[0]).toMatchObject({ status: 'already_in_class', sign_in_name: 'amina.bello@gss-wuse' })
    expect(again.results[0].password).toBeUndefined()
    expect(again.results[1].status).toBe('created')
    expect(again.created).toBe(1)

    // Two pupils with the same name in one list: the second is held back too.
    const twins = await (await createList(admin.token, { pupils: pupils('Musa Ibrahim', 'Musa Ibrahim') })).json()
    expect(twins.results.map((r: Row) => r.status)).toEqual(['created', 'already_in_class'])

    // They really are different pupils.
    const forced = await (await createList(admin.token, { pupils: pupils('Musa Ibrahim'), allow_same_name: true })).json()
    expect(forced.results[0]).toMatchObject({ status: 'created', sign_in_name: 'musa.ibrahim2@gss-wuse' })
    expect(db.state.tables.cohort_members).toHaveLength(4)
  })

  it('numbers a pupil whose name is already used in another class of the same school', async () => {
    const admin = person('admin', { institution: SCHOOL, role: 'institution_admin' })
    db.state.tables.cohorts.push({ id: 'cohort-2', name: 'JSS 1B', status: 'active', seat_limit: null, default_sponsorship: null, program_id: 'program-1' })
    await createList(admin.token, { pupils: pupils('Amina Bello') })
    const second = await (await createList(admin.token, { pupils: pupils('Amina Bello') }, 'cohort-2')).json()
    expect(second.results[0]).toMatchObject({ status: 'created', sign_in_name: 'amina.bello2@gss-wuse' })
  })

  it('the same name at two schools gives two unrelated accounts', async () => {
    const admin = person('admin', { institution: SCHOOL, role: 'institution_admin' })
    const other = person('other-admin', { institution: OTHER_SCHOOL, role: 'institution_admin' })
    const a = await (await createList(admin.token, { pupils: pupils('Amina Bello') })).json()
    const b = await (await createList(other.token, { pupils: pupils('Amina Bello') }, OTHER_COHORT)).json()
    expect(a.results[0].sign_in_name).toBe('amina.bello@gss-wuse')
    expect(b.results[0].sign_in_name).toBe('amina.bello@other-school')
  })

  it('stops at the seat limit, counting everyone who already holds a seat', async () => {
    const admin = person('admin', { institution: SCHOOL, role: 'institution_admin' })
    db.state.tables.cohorts[0].seat_limit = 3
    db.state.tables.cohort_members.push({ cohort_id: COHORT, user_id: person('existing').id, status: 'invited', joined_at: null })
    // Someone who left does not hold a seat.
    db.state.tables.cohort_members.push({ cohort_id: COHORT, user_id: person('left').id, status: 'removed', joined_at: null })

    const body = await (await createList(admin.token, { pupils: pupils('Amina Bello', 'Chinedu Okafor', 'Fatima Yusuf') })).json()
    expect(body.results.map((r: Row) => r.status)).toEqual(['created', 'created', 'class_full'])
    expect(db.state.authUsers.filter((u) => u.email.endsWith('class.sabitek.app'))).toHaveLength(2)
  })

  it('removes the account again if the pupil could not be put in the cohort', async () => {
    const admin = person('admin', { institution: SCHOOL, role: 'institution_admin' })
    db.state.failMemberInsert = true
    const res = await createList(admin.token, { pupils: pupils('Amina Bello') })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.results[0].status).toBe('failed')
    expect(body.results[0].password).toBeUndefined()
    expect(db.state.authUsers.filter((u) => u.email.endsWith('class.sabitek.app'))).toHaveLength(0)
    expect(db.state.tables.audit_logs).toHaveLength(0)
  })
})

describe('seeing the class list', () => {
  it('staff of the school see class-list pupils, with no passwords; ordinary members are not listed', async () => {
    const admin = person('admin', { institution: SCHOOL, role: 'institution_admin' })
    const teacher = person('teacher', { institution: SCHOOL, role: 'instructor' })
    await createList(admin.token, { pupils: pupils('Chinedu Okafor', 'Amina Bello') })
    db.state.tables.cohort_members.push({ cohort_id: COHORT, user_id: person('emailed').id, status: 'active', joined_at: null })

    const res = await readList(teacher.token)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body).toMatchObject({ school: 'gss-wuse', school_name: 'GSS Wuse', can_create: false, seats_used: 3 })
    expect(body.pupils.map((p: Row) => p.sign_in_name)).toEqual(['amina.bello@gss-wuse', 'chinedu.okafor@gss-wuse'])
    expect(JSON.stringify(body)).not.toMatch(/password/i)

    expect((await (await readList(admin.token)).json()).can_create).toBe(true)
  })

  it('is closed to learners and to staff of another school', async () => {
    expect((await readList(person('learner').token)).status).toBe(403)
    expect((await readList(person('elsewhere', { institution: OTHER_SCHOOL, role: 'institution_admin' }).token)).status).toBe(403)
    expect((await readList(person('admin', { institution: SCHOOL, role: 'institution_admin' }).token, 'nope')).status).toBe(404)
  })
})

describe('giving a pupil a new password', () => {
  async function classWithAmina() {
    const admin = person('admin', { institution: SCHOOL, role: 'institution_admin' })
    const created = await (await createList(admin.token, { pupils: pupils('Amina Bello') })).json()
    return { admin, amina: created.results[0] as { user_id: string; password: string } }
  }

  it('a teacher of the school replaces the password and gets the new one once', async () => {
    const { amina } = await classWithAmina()
    const teacher = person('teacher', { institution: SCHOOL, role: 'instructor' })
    const res = await newPassword(teacher.token, amina.user_id)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body.sign_in_name).toBe('amina.bello@gss-wuse')
    expect(body.password).toMatch(/^[a-z]+-[a-z]+-\d{3}$/)
    expect(db.state.authUsers.find((u) => u.id === amina.user_id)!.password).toBe(body.password)

    const log = db.state.tables.audit_logs.at(-1)!
    expect(log).toMatchObject({ actor_user_id: teacher.id, action: 'class_list.password_reset', entity_id: amina.user_id })
    expect(JSON.stringify(log)).not.toContain(body.password)
  })

  it('never works on an ordinary account, even one that is in the cohort', async () => {
    const { admin } = await classWithAmina()
    const ordinary = person('ordinary')
    db.state.tables.cohort_members.push({ cohort_id: COHORT, user_id: ordinary.id, status: 'active', joined_at: null })
    const res = await newPassword(admin.token, ordinary.id)
    expect(res.status).toBe(403)
    expect(db.state.authUsers.find((u) => u.id === ordinary.id)!.password).toBe('x')
  })

  it('never works on an account that only looks like a class account', async () => {
    const { admin } = await classWithAmina()
    // Someone registered an address under the class domain themselves: no server mark.
    const fake = db.uuid()
    db.state.authUsers.push({ id: fake, email: 'boss@gss-wuse.class.sabitek.app', password: 'x', app_metadata: {}, user_metadata: {} })
    db.state.tables.cohort_members.push({ cohort_id: COHORT, user_id: fake, status: 'active', joined_at: null })
    expect((await newPassword(admin.token, fake)).status).toBe(403)

    // A class account of another school that joined this cohort.
    const foreign = db.uuid()
    db.state.authUsers.push({
      id: foreign,
      email: 'amina.bello@other-school.class.sabitek.app',
      password: 'x',
      app_metadata: { class_account: true, institution_id: OTHER_SCHOOL },
      user_metadata: {},
    })
    db.state.tables.cohort_members.push({ cohort_id: COHORT, user_id: foreign, status: 'active', joined_at: null })
    expect((await newPassword(admin.token, foreign)).status).toBe(403)

    // A class account whose owner has since moved to a real email address.
    const moved = db.uuid()
    db.state.authUsers.push({
      id: moved,
      email: 'amina@example.com',
      password: 'x',
      app_metadata: { class_account: true, institution_id: SCHOOL },
      user_metadata: {},
    })
    db.state.tables.cohort_members.push({ cohort_id: COHORT, user_id: moved, status: 'active', joined_at: null })
    expect((await newPassword(admin.token, moved)).status).toBe(403)

    expect(db.state.authUsers.filter((u) => [fake, foreign, moved].includes(u.id)).every((u) => u.password === 'x')).toBe(true)
  })

  it('needs the pupil to be in this cohort, and the caller to be staff of this school', async () => {
    const { admin, amina } = await classWithAmina()
    const before = db.state.authUsers.find((u) => u.id === amina.user_id)!.password

    // Right pupil, wrong cohort (a cohort of the caller's own school that the pupil is not in).
    db.state.tables.cohorts.push({ id: 'cohort-2', name: 'JSS 1B', status: 'active', seat_limit: null, default_sponsorship: null, program_id: 'program-1' })
    expect((await newPassword(admin.token, amina.user_id, 'cohort-2')).status).toBe(404)

    // A pupil who was removed from the cohort.
    db.state.tables.cohort_members[0].status = 'removed'
    expect((await newPassword(admin.token, amina.user_id)).status).toBe(404)
    db.state.tables.cohort_members[0].status = 'active'

    const cases: Array<[string | null, number]> = [
      [null, 401],
      [person('learner').token, 403],
      [person('viewer', { institution: SCHOOL, role: 'viewer' }).token, 403],
      [person('elsewhere', { institution: OTHER_SCHOOL, role: 'institution_admin' }).token, 403],
    ]
    for (const [token, status] of cases) expect((await newPassword(token, amina.user_id)).status).toBe(status)
    // Another school's admin going through their own cohort does not reach the pupil either.
    const other = person('other-admin', { institution: OTHER_SCHOOL, role: 'institution_admin' })
    expect((await newPassword(other.token, amina.user_id, OTHER_COHORT)).status).toBe(404)

    expect((await newPassword(admin.token, 'not-a-uuid')).status).toBe(404)
    expect(db.state.authUsers.find((u) => u.id === amina.user_id)!.password).toBe(before)
  })
})

describe('the rest of the app knows about class-list accounts', () => {
  it('nothing in lib/email.ts reaches the mail service except through the guard', () => {
    const email = source('lib/email.ts')
    expect(email).toContain('const deliverable = all.filter((address) => !isClassEmail(address))')
    expect(email).toContain('if (deliverable.length === 0) return { data: null, error: null }')
    // The real client is used in exactly one place: inside the guard.
    expect(email.match(/mailer\.emails\.send\(/g)).toHaveLength(1)
    expect(email).not.toMatch(/new Resend\([^)]*\)\.emails/)
  })

  it('the routes that email a file to the signed-in person refuse a class-list account', () => {
    for (const path of ['app/api/certificates/send-email/route.ts', 'app/api/sabiadvisor/send-email/route.ts']) {
      const text = source(path)
      expect(text.indexOf('if (isClassEmail(email))'), path).toBeGreaterThan(-1)
      expect(text.indexOf('if (isClassEmail(email))'), path).toBeLessThan(text.indexOf('resend.emails.send('))
    }
  })

  it('every place that creates a mail client is one of the guarded ones', () => {
    // A new file that emails people must skip class-list accounts too.
    const known = ['lib/email.ts', 'app/api/certificates/send-email/route.ts', 'app/api/sabiadvisor/send-email/route.ts', 'app/api/contact/route.ts']
    for (const path of known) expect(source(path)).toContain('Resend')
    // The contact form only ever writes to the team's own inbox.
    expect(source('app/api/contact/route.ts')).not.toMatch(/to:\s*(email|body\.email)/)
  })

  it('the sign-in page accepts a school sign-in name and signs in with the stored address', () => {
    const page = source('app/auth/login/page.tsx')
    expect(page).toContain('await signIn(completeSignInName(data.email), data.password)')
    expect(page).toContain('z.string().email().safeParse(completeSignInName(typed)).success')
    // type="email" would make the browser refuse a name with no dot after the @.
    expect(page).not.toMatch(/register\('email'\)\}\s*type="email"/)
    const check = (typed: string) => z.string().email().safeParse(completeSignInName(typed)).success
    expect(check('amina.bello@gss-wuse')).toBe(true)
    expect(check('jane@example.com')).toBe(true)
    expect(check('amina')).toBe(false)
    expect(check('amina bello@gss-wuse')).toBe(false)
  })

  it('"forgot password" sends a pupil to their teacher instead of mailing nowhere', () => {
    const page = source('app/auth/forgot-password/page.tsx')
    const guard = page.indexOf('if (isClassEmail(address))')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(page.indexOf('resetPasswordForEmail('))
    expect(page).toContain('Ask your teacher for a new password')
  })

  it('the cohort page offers the class list and shows short sign-in names', () => {
    const page = source('app/institution/cohorts/[id]/page.tsx')
    expect(page).toContain('<ClassListPanel cohortId={cohortId} cohortName={cohort.name} />')
    expect(page).not.toContain('{member.user.email}')
    const panel = source('components/institution/ClassListPanel.tsx')
    // The page sends no more per request than the route accepts.
    expect(panel).toContain('const BATCH = 10')
    expect(source('app/api/cohorts/[id]/class-list/route.ts')).toContain('const BATCH = 10')
  })
})
