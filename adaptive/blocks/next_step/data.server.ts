import { today, type Facts } from '@/adaptive/blocks/facts.server'
import { cohortRows } from '@/adaptive/blocks/my_cohorts/data.server'
import { initials } from '@/lib/instructor-home/plain'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { load as loadWaiting } from '@/adaptive/blocks/waiting_requests/data.server'

/** The one thing that needs them now. The sentence is made where it is shown, in the organisation's words. */
export type NextStep =
  | { kind: 'waiting'; cohort: string; name: string; people: number; since: string | null; elsewhere: number; initials: string[] }
  | { kind: 'facilitator'; cohort: string; name: string; starts: string | null }
  | { kind: 'programme' }
  | { kind: 'courses'; program: string; name: string }
  | { kind: 'cohort' }
  | { kind: 'learners'; cohort: string; name: string }
  | { kind: 'quiet'; cohort: string; name: string; learned: number; places: number }
  | { kind: 'good'; learned: number; learners: number }

const SOON = 14 * 86_400_000
const FACES = 6

/** Only the letters leave the server. Without them the step is as useful. */
async function initialsOf(facts: Facts, cohort: string): Promise<string[]> {
  const first = (await facts.waiting()).filter(({ cohort_id }) => cohort_id === cohort).slice(0, FACES)
  const { data } = await supabaseAdmin.from('users').select('id, full_name').in('id', first.map(({ user_id }) => user_id))
  return (data ?? []).map(({ full_name }) => initials(full_name ?? '')).filter(Boolean)
}

/** In this order: people who are kept waiting, then what stops a cohort from starting, then how it is going. */
export async function load(facts: Facts): Promise<NextStep> {
  const [waiting, programs] = await Promise.all([loadWaiting(facts), facts.programs()])
  if (waiting[0]) {
    const { id, name, people, since } = waiting[0]
    const initials = await initialsOf(facts, id)
    return { kind: 'waiting', cohort: id, name, people, since, elsewhere: waiting.slice(1).reduce((sum, one) => sum + one.people, 0), initials }
  }
  if (programs.length === 0) return { kind: 'programme' }
  const [rows, courses] = await Promise.all([cohortRows(facts), facts.courses()])
  const bare = programs.find(({ id, status }) => status !== 'completed' && !courses.some(({ program_id }) => program_id === id))
  if (rows.length === 0) return bare ? { kind: 'courses', program: bare.id, name: bare.name } : { kind: 'cohort' }

  const soon = today(facts.now + SOON)
  const unled = rows.find((row) => row.noFacilitator && row.places > 0 && (!row.starts || row.starts <= soon))
  const empty = rows.find((row) => row.places === 0)
  if (empty && rows.every((row) => row.places === 0)) return { kind: 'learners', cohort: empty.id, name: empty.name }
  if (unled) return { kind: 'facilitator', cohort: unled.id, name: unled.name, starts: unled.starts }
  if (bare) return { kind: 'courses', program: bare.id, name: bare.name }

  const running = rows.filter((row) => !row.starts && row.places >= 3)
  const quietest = [...running].sort((a, b) => a.learned / a.places - b.learned / b.places)[0]
  if (quietest && quietest.learned / quietest.places < 0.5) {
    return { kind: 'quiet', cohort: quietest.id, name: quietest.name, learned: quietest.learned, places: quietest.places }
  }
  const places = await facts.places()
  const learned = await facts.learned()
  return {
    kind: 'good',
    learners: new Set(places.map(({ user_id }) => user_id)).size,
    learned: new Set([...learned].map((pair) => pair.split(':')[1])).size,
  }
}
