import { today, type Facts } from '@/adaptive/blocks/facts.server'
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

/** In this order: people who are kept waiting, then what stops a cohort from starting, then how it is going. */
export async function load(facts: Facts): Promise<NextStep> {
  const [waiting, { programmes, cohorts, learners, learned }] = await Promise.all([loadWaiting(facts), facts.summary()])
  if (waiting[0]) {
    const { id, name, people, since } = waiting[0]
    return {
      kind: 'waiting', cohort: id, name, people, since,
      elsewhere: waiting.slice(1).reduce((sum, one) => sum + one.people, 0),
      initials: await facts.waitingInitials(id).catch(() => []),
    }
  }
  // What only a manager can do is not put to anybody else.
  const manages = facts.may('managePrograms')
  const bare = programmes.find(({ status, has_courses }) => status !== 'completed' && !has_courses)
  if (manages) {
    if (programmes.length === 0) return { kind: 'programme' }
    if (cohorts.length === 0) return bare ? { kind: 'courses', program: bare.id, name: bare.name } : { kind: 'cohort' }
  }
  const empty = cohorts.find(({ places }) => places === 0)
  if (empty && cohorts.every(({ places }) => places === 0)) return { kind: 'learners', cohort: empty.id, name: empty.name }

  const day = today(facts.now)
  if (manages) {
    const soon = today(facts.now + SOON)
    const unled = cohorts.find(({ led, places, start }) => !led && places > 0 && (!start || start <= soon))
    if (unled) return { kind: 'facilitator', cohort: unled.id, name: unled.name, starts: unled.start && unled.start > day ? unled.start : null }
    if (bare) return { kind: 'courses', program: bare.id, name: bare.name }
  }
  const running = cohorts.filter(({ start, places }) => (!start || start <= day) && places >= 3)
  const quietest = [...running].sort((a, b) => a.learned / a.places - b.learned / b.places)[0]
  if (quietest && quietest.learned / quietest.places < 0.5) {
    return { kind: 'quiet', cohort: quietest.id, name: quietest.name, learned: quietest.learned, places: quietest.places }
  }
  return { kind: 'good', learners, learned }
}
