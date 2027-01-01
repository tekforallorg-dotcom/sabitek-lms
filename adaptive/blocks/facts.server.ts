import { readAll, readAllIn } from '@/lib/read-all'
import { supabaseAdmin } from '@/lib/supabase-admin'

const DAY = 86_400_000

/**
 * What the blocks of one organisation's page are made from, each read once at
 * most and only when a block on the page needs it. A reading that fails fails
 * the blocks that lean on it and no others.
 */
export function factsOf(institutionId: string, now = Date.now()) {
  const once = <T>(read: () => Promise<T>) => {
    let asked: Promise<T> | undefined
    return () => (asked ??= read())
  }

  const programs = once(async () =>
    (await readAll(() => supabaseAdmin.from('programs').select('id, name, status, start_date, end_date').eq('institution_id', institutionId))).filter(
      ({ status }) => status !== 'archived'
    )
  )
  const cohorts = once(async () => {
    const mine = await programs()
    const nameOf = new Map(mine.map(({ id, name }) => [id, name]))
    const rows = await readAllIn(mine.map(({ id }) => id), (batch) =>
      supabaseAdmin.from('cohorts').select('id, name, status, start_date, end_date, program_id').in('program_id', batch)
    )
    return rows
      .filter(({ status }) => status === 'active' || status === 'draft')
      .map((row) => ({ ...row, program: nameOf.get(row.program_id) ?? '' }))
      // Always the same order: a list that reshuffles has to be read again every time.
      .sort((a, b) => (a.start_date ?? '9').localeCompare(b.start_date ?? '9') || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  })
  const members = once(async () =>
    readAllIn((await cohorts()).map(({ id }) => id), (batch) =>
      supabaseAdmin
        .from('cohort_members')
        .select('id, cohort_id, user_id, status, applied_at, created_at')
        .in('cohort_id', batch)
        .in('status', ['active', 'completed', 'pending_approval'])
    )
  )
  const places = once(async () => (await members()).filter(({ status }) => status !== 'pending_approval'))
  const waiting = once(async () => (await members()).filter(({ status }) => status === 'pending_approval'))
  const courses = once(async () =>
    readAllIn((await programs()).map(({ id }) => id), (batch) =>
      supabaseAdmin.from('program_courses').select('id, program_id, course_id').in('program_id', batch)
    )
  )
  /** The cohorts somebody runs day to day. */
  const withFacilitator = once(async () => {
    const ids = (await cohorts()).map(({ id }) => id)
    const found = new Set<string>()
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await supabaseAdmin.from('cohort_facilitators').select('cohort_id').in('cohort_id', ids.slice(i, i + 100)).limit(1000)
      if (error) throw new Error(error.message)
      for (const { cohort_id } of data) found.add(cohort_id)
    }
    return found
  })
  /** "cohort:person" for everybody who finished a lesson of their own programme in the last seven days. */
  const learned = once(async () => {
    const [all, held, links] = await Promise.all([cohorts(), places(), courses()])
    const since = new Date(now - 7 * DAY).toISOString()
    const done = links.length
      ? await readAllIn(held.map(({ user_id }) => user_id), (batch) =>
          supabaseAdmin.from('user_progress').select('id, user_id, course_id').in('user_id', batch).gte('completed_at', since)
        )
      : []
    const coursesOf = new Map<string, Set<string>>()
    for (const { program_id, course_id } of links) coursesOf.set(program_id, (coursesOf.get(program_id) ?? new Set()).add(course_id))
    const didIn = new Map<string, string[]>()
    for (const { user_id, course_id } of done) didIn.set(user_id, [...(didIn.get(user_id) ?? []), course_id])
    const programOf = new Map(all.map(({ id, program_id }) => [id, program_id]))
    return new Set(
      held
        .filter(({ cohort_id, user_id }) => (didIn.get(user_id) ?? []).some((course) => coursesOf.get(programOf.get(cohort_id)!)?.has(course)))
        .map(({ cohort_id, user_id }) => `${cohort_id}:${user_id}`)
    )
  })
  return { institutionId, now, programs, cohorts, members, places, waiting, courses, withFacilitator, learned }
}
export type Facts = ReturnType<typeof factsOf>

/** Nigerian days: a cohort starts in the morning there, not at midnight in London. */
export const today = (now: number) => new Date(now + 3_600_000).toISOString().slice(0, 10)
