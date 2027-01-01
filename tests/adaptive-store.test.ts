/** Choices about a page, kept: against the live schema in memory, with its privileges. */
import type { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { clientFor, liveDatabase, migration } from './live-schema'

const live = vi.hoisted(() => ({ client: null as any }))
vi.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => live.client.from(t) } }))

import { choices, choose, put, shelf } from '@/adaptive/store.server'

const ADA = '00000000-0000-4000-8000-000000000001'
const KEY = 'a'.repeat(64)
let pg: PGlite

beforeAll(async () => {
  pg = await liveDatabase('20270107')
  await pg.exec(migration('20270107_adaptive.sql'))
  // Run twice by mistake: nothing happens.
  await pg.exec(migration('20270107_adaptive.sql'))
  live.client = clientFor(pg, () => null)
  await pg.query(`insert into signup_passes (email, user_id, purpose, expires_at) values ('ada@sabitek.test', $1, 'institution_application', now() + interval '1 minute')`, [ADA])
  await pg.query(`insert into auth.users (id, email, encrypted_password, raw_user_meta_data) values ($1, 'ada@sabitek.test', 'own', '{"full_name":"Ada"}')`, [ADA])
}, 60_000)
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => void vi.restoreAllMocks())

describe('what somebody chose', () => {
  it('is kept for that page and that role, and can be undone', async () => {
    const first = await choose(ADA, 'home', 'learner', [{ do: 'first', block: 'this_week' }])
    expect(first.before).toBeNull()
    const second = await choose(ADA, 'home', 'learner', [{ do: 'hide', block: 'this_week' }, { do: 'text', to: 'large' }])
    expect(second.before).toEqual(first.now)
    expect((await choices(ADA, null, 'home', 'learner')).person).toEqual({ v: 1, changes: [{ do: 'hide', block: 'this_week' }, { do: 'text', to: 'large' }] })
    expect((await choices(ADA, null, 'home', 'instructor')).person).toBeNull()
    await put(ADA, 'home', 'learner', second.before!)
    expect((await choices(ADA, null, 'home', 'learner')).person).toEqual(first.now)
  })

  it('is the default page when what is saved is not something we wrote', async () => {
    await pg.query(`update adaptive_preferences set preference = '{"v":1,"changes":[{"do":"run","code":"x"}]}' where user_id = $1`, [ADA])
    expect((await choices(ADA, null, 'home', 'learner')).person).toBeNull()
  })

  it('does not wipe a choice it could not read', async () => {
    const real = live.client
    live.client = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }) }) }) }) }) }
    await expect(choose(ADA, 'home', 'learner', [{ do: 'less' }])).rejects.toBeTruthy()
    expect((await choices(ADA, null, 'home', 'learner')).person).toBeNull()
    live.client = real
  })
})

describe('the tables', () => {
  it('keep an answer under a fingerprint only, never under a sentence', async () => {
    await shelf.put(KEY, { changes: [{ do: 'less' }] })
    expect(await shelf.get(KEY)).toEqual({ changes: [{ do: 'less' }] })
    await expect(pg.query(`insert into adaptive_answers (key, answer) values ('hide amina', '{}')`)).rejects.toThrow()
  })

  it.each(['adaptive_preferences', 'adaptive_defaults', 'adaptive_answers'])('%s cannot be read or written from a browser', async (table) => {
    for (const role of ['anon', 'authenticated'])
      for (const right of ['select', 'insert', 'update', 'delete'])
        expect((await pg.query<{ may: boolean }>('select has_table_privilege($1, $2, $3) as may', [role, `public.${table}`, right])).rows[0].may).toBe(false)
  })

  it('go when they are undone', async () => {
    await pg.exec(migration('20270107_adaptive_rollback.sql'))
    expect((await pg.query(`select 1 from pg_class where relname like 'adaptive%'`)).rows).toHaveLength(0)
  })
})
