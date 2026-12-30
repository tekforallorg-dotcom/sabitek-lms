import type { HomeChange } from './types'

/**
 * Recent changes on one course, from rows that are really there: enrolments,
 * lesson completions and unanswered questions.
 *
 * A group that joins together is one line, and so is one learner's work on one
 * day, so a busy morning does not push everything else off the page.
 */

export interface ChangeFacts {
  enrolments: { user: string; at: string }[]
  /** `lesson` is the index in course order. */
  completions: { user: string; lesson: number; at: string }[]
  questions: { user: string; lesson: number; at: string }[]
  nameOf: (user: string) => string
  /**
   * When each learner who has finished met their last requirement. That is a
   * quiz pass as often as a lesson, and can be months after the last lesson.
   */
  finished: Map<string, string>
}

/** The day in Lagos, where the schools are, not wherever the server is. */
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' })
const dayOf = (iso: string) => dayFormat.format(new Date(iso))

export function recentChanges(facts: ChangeFacts, limit = 6): HomeChange[] {
  const changes: HomeChange[] = []

  const joined = new Map<string, { at: string; users: string[] }>()
  for (const { user, at } of facts.enrolments) {
    const day = joined.get(dayOf(at)) ?? { at, users: [] }
    day.users.push(user)
    if (at > day.at) day.at = at
    joined.set(dayOf(at), day)
  }
  for (const { at, users } of joined.values()) {
    changes.push({ kind: 'joined', at, name: facts.nameOf(users[0]), count: users.length })
  }

  for (const [user, at] of facts.finished) changes.push({ kind: 'finished', at, name: facts.nameOf(user) })

  const work = new Map<string, { user: string; at: string; lesson: number; count: number }>()
  for (const { user, lesson, at } of facts.completions) {
    const finishedAt = facts.finished.get(user)
    // The day somebody finished is told once, as finishing.
    if (finishedAt && dayOf(finishedAt) === dayOf(at)) continue
    const key = `${user} ${dayOf(at)}`
    const day = work.get(key) ?? { user, at, lesson, count: 0 }
    day.count++
    if (at >= day.at) {
      day.at = at
      day.lesson = lesson
    }
    work.set(key, day)
  }
  for (const { user, at, lesson, count } of work.values()) {
    changes.push({ kind: 'completed', at, name: facts.nameOf(user), lesson, count })
  }

  for (const { user, lesson, at } of facts.questions) {
    changes.push({ kind: 'asked', at, name: facts.nameOf(user), lesson })
  }

  return changes.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, limit)
}
