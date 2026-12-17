import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const migration = read('supabase/migrations/20261217_pilot_role_lockdown.sql')
const rollback = read('supabase/migrations/20261217_pilot_role_lockdown_rollback.sql')

/**
 * Three ways a learner could give themselves more than a learner should have,
 * each confirmed against the live database on 2026-12-17 and closed by this
 * migration. The behaviour itself was tested as real roles in a rolled-back
 * transaction (see the pull request); these tests keep the file from drifting.
 */
describe('role lockdown before the schools pilot', () => {
  it('an invite link always makes a learner, whatever the sign-up request asks for', () => {
    expect(migration).toMatch(
      /raw_user_meta_data := new\.raw_user_meta_data \|\| jsonb_build_object\('role', 'learner'\)/
    )
    // Still refuses sign-ups with no invite.
    expect(migration).toContain("raise exception 'Sign up is by invite only'")
  })

  it('learners can no longer rewrite their own cohort membership', () => {
    expect(migration).toContain(
      'drop policy if exists "Users can update own membership (limited)" on public.cohort_members;'
    )
  })

  it('no browser code depends on the removed membership rule', () => {
    // Every membership write goes through a server route with the service role.
    for (const path of [
      'app/api/cohorts/join/route.ts',
      'app/api/cohorts/join-by-slug/route.ts',
      'app/api/cohorts/[id]/join/route.ts',
      'app/api/join/[token]/accept/route.ts',
    ]) {
      expect(read(path), path).toContain("from '@/lib/supabase-admin'")
    }
  })

  it('creating a course needs instructor standing, on top of owning the row', () => {
    expect(migration).toMatch(/create policy courses_insert_authors_only on public\.courses\s+as restrictive\s+for insert/)
    expect(migration).toContain('public.can_author_courses((select auth.uid()))')
    expect(migration).toMatch(/security definer\s+set search_path to ''/)
  })

  it('has a rollback that restores each rule', () => {
    expect(rollback).toContain('create policy "Users can update own membership (limited)" on public.cohort_members')
    expect(rollback).toContain('drop policy if exists courses_insert_authors_only on public.courses;')
    expect(rollback).toContain('drop function if exists public.can_author_courses(uuid);')
    expect(rollback).not.toContain("jsonb_build_object('role', 'learner')")
  })
})
