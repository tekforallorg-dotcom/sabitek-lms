import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { fake, fakeClient, resetFake } from './fake-supabase'

/** The home page only reads points. What gives them is in faster-and-setup-db.test.ts. */

const written = vi.hoisted(() => [] as any[])
const points = vi.hoisted(() => ({ answer: null as any }))
vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    ...fakeClient,
    from: (table: string) => Object.assign(fakeClient.from(table), { upsert: async (rows: any[]) => (written.push(...rows), fake.tables[table].push(...rows), { error: null }) }),
    rpc: async (name: string, args: any) => (name === 'points_since' ? points.answer(args) : { data: null, error: null }),
  },
}))
vi.mock('@/lib/notifications', () => ({ notify: () => {} }))

import { GET as leaderboard } from '@/app/api/gamification/leaderboard/route'
import { GET as summary } from '@/app/api/gamification/summary/route'

const ask = async (route: (request: NextRequest) => Promise<Response>) => (await route(new NextRequest('http://sabitek.test/', { headers: { authorization: 'Bearer t' } }))).json()
const now = new Date().toISOString()

beforeEach(() => {
  resetFake()
  written.length = 0
  fake.userId = 'ada'
  fake.tables = {
    users: [{ id: 'ada', full_name: 'Ada Obi' }, { id: 'bola', full_name: 'Bola Ade' }],
    cohort_members: ['ada', 'bola'].map((user_id) => ({ user_id, cohort_id: 'jss1', status: 'active' })),
    user_progress: [{ user_id: 'ada', lesson_id: 'l1', completed_at: now }],
    quiz_attempts: [{ user_id: 'ada', lesson_id: 'l1', passed: true, score_percentage: 100, created_at: now }],
    xp_events: [{ user_id: 'bola', source: 'lesson_complete', ref_id: 'l1', points: 20, created_at: now }],
  }
})

describe('points on the home page', () => {
  it('are read, and nothing is written', async () => {
    const asked: any[] = []
    points.answer = (args: any) => (asked.push(args), { data: { ada: 50, bola: 70 }, error: null })
    expect((await ask(summary)).weekly_xp).toBe(50)
    expect(await ask(leaderboard)).toMatchObject({
      entries: [{ name: 'Bola A.', xp: 70, rank: 1 }, { name: 'Ada O.', xp: 50, rank: 2, is_me: true }],
      me: { rank: 2, xp: 50 },
    })
    expect(asked.map((a) => a.p_user_ids.length)).toEqual([1, 2])
    expect(written).toEqual([])
  })

  it('a pupil with none yet is still on the board', async () => {
    points.answer = () => ({ data: {}, error: null })
    expect((await ask(summary)).weekly_xp).toBe(0)
    expect((await ask(leaderboard)).me).toEqual({ rank: 1, xp: 0 })
  })

  it('work as before until the migration has been run', async () => {
    points.answer = () => ({ data: null, error: { code: 'PGRST202' } })
    expect((await ask(summary)).weekly_xp).toBe(70)
    expect(written.map((event) => event.source)).toEqual(['lesson_complete', 'quiz_pass', 'quiz_perfect'])
  })

  it('one pass today reaches the daily goal', async () => {
    points.answer = () => ({ data: {}, error: null })
    fake.tables.user_progress = []
    expect((await ask(summary)).today).toEqual({ lessons: 0, quizzes: 1, goal_met: true })
  })
})
