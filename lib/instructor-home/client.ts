'use client'
import { useSyncExternalStore } from 'react'
import { useAuth } from '@/hooks/useAuth'
import { ALREADY_ANSWERED, COURSE_REFUSED } from '@/lib/api-refusals'
import { authFetch } from '@/lib/auth-fetch'
import type { CourseList, HomeSelected, Inbox, InstructorHome, LearnerDetail, LessonDetail } from './types'

/**
 * The browser's copy of the instructor's data, in two parts that load and fail
 * apart: the course list (menu, search, Courses page) and one course's register
 * (the home page). A request for a register brings the list with it.
 *
 * The last register of each course is kept in memory, so coming back to it is
 * instant while a fresh one is fetched behind it. That copy is only ever shown
 * through a lost connection or a server fault. The moment the server says this
 * person may not see a course, its learners are gone from memory and from the
 * page, whatever happens to the next request.
 *
 * Nothing is written to the browser's storage but the id of the last chosen
 * course.
 */

/**
 * A "no" from the server.
 *
 *   person  signed out, or the account is closed: nothing may stay
 *   course  this one course is not theirs, or is not there
 */
export type Refusal = 'person' | 'course'

/**
 * Which "no" this is, or null for an answer that is not one. A 403 without the
 * course code is taken as being about the person: clearing too much is safe.
 */
async function refusalIn(res: Response): Promise<Refusal | null> {
  if (res.status === 401) return 'person'
  if (res.status !== 403) return null
  const body = await res.json().catch(() => null)
  return body?.code === COURSE_REFUSED ? 'course' : 'person'
}

type Status = 'loading' | 'ready' | 'failed' | 'denied'

export interface HomeSnapshot {
  /** Whose data this is. */
  person: string | null
  courses: CourseList['courses'] | null
  questions: CourseList['questions']
  setup: CourseList['setup']
  listStatus: Status
  /** The register on screen. Null with status "ready": this person has no course. */
  selected: HomeSelected | null
  /** A course that was asked for and has not arrived yet. */
  opening: string | null
  status: Status
  /**
   * How many refusals there have been. A page that holds records of its own
   * (the questions) starts again from nothing each time this goes up.
   */
  refusals: number
}

const EMPTY: HomeSnapshot = {
  person: null,
  courses: null,
  questions: null,
  setup: null,
  listStatus: 'loading',
  selected: null,
  opening: null,
  status: 'loading',
  refusals: 0,
}
/** Moving between pages inside this time does not ask the server again. */
const FRESH_MS = 15_000
const REMEMBER = 'sabitek-instructor-course'

interface Deps {
  request: (path: string) => Promise<Response>
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
}

export function createHomeStore({ request, storage }: Deps) {
  let snapshot = EMPTY
  let person: string | null = null
  // Goes up when somebody signs in or out: a refusal is acted on for as long
  // as the person it was sent to is here, and not after.
  let visit = 0
  const list = { latest: 0, asking: false, at: 0 }
  /** `about`: the course the latest request named, or null when the server is to choose. */
  const register = { latest: 0, asking: false, at: 0, about: null as string | null }
  const byCourse = new Map<string, HomeSelected>()
  const listeners = new Set<() => void>()

  const set = (next: Partial<HomeSnapshot>) => {
    snapshot = { ...snapshot, ...next }
    listeners.forEach((listener) => listener())
  }

  // The id is stored with the person's own, so a shared computer does not open
  // one teacher's course for another.
  const remembered = (): string | null => {
    try {
      const [who, course] = (storage()?.getItem(REMEMBER) ?? '').split(' ')
      return who === person && course ? course : null
    } catch {
      return null
    }
  }
  const remember = (course: string | null) => {
    try {
      if (course) storage()?.setItem(REMEMBER, `${person} ${course}`)
      else storage()?.removeItem(REMEMBER)
    } catch {
      // Private browsing: the choice lasts until reload.
    }
  }

  /** Not signed in any more, or the account is closed: nothing may stay. */
  function forgetAll() {
    list.latest++
    register.latest++
    list.asking = register.asking = false
    byCourse.clear()
    set({ ...EMPTY, person, refusals: snapshot.refusals, status: 'denied', listStatus: 'denied' })
  }

  /**
   * This course is not theirs, or not there. Its learners go now, not when the
   * next answer comes. Another course that is on screen stays as it is.
   *
   * A register on its way was allowed before this refusal and may be about this
   * very course: by name, or because the server was left to choose. It is not
   * waited for, or it would bring the learners back.
   */
  function forgetCourse(courseId: string) {
    byCourse.delete(courseId)
    if (remembered() === courseId) remember(null)
    const onItsWay = register.asking && (register.about === null || register.about === courseId)
    if (snapshot.selected?.course.id === courseId || snapshot.opening === courseId || onItsWay) {
      set({ selected: null, opening: null, status: 'loading' })
      loadRegister(null)
    } else if (!register.asking) {
      // The menu and the search should stop offering it.
      loadList()
    }
  }

  function refused(refusal: Refusal, courseId: string | null) {
    set({ refusals: snapshot.refusals + 1 })
    if (refusal === 'course' && courseId) forgetCourse(courseId)
    else forgetAll()
  }

  async function loadList(): Promise<void> {
    const mine = ++list.latest
    const during = visit
    list.asking = true
    let answer: CourseList | null = null
    let refusal: Refusal | null = null
    try {
      const res = await request('/api/instructor/courses')
      if (res.ok) answer = await res.json()
      else refusal = await refusalIn(res)
    } catch {
      // Told apart below: no answer.
    }
    // A refusal counts even when something newer has been asked since.
    if (refusal && during === visit) return refused(refusal, null)
    if (mine !== list.latest) return
    list.asking = false
    if (!answer) return set({ listStatus: 'failed' })
    list.at = Date.now()
    set({ ...answer, listStatus: 'ready' })
  }

  async function loadRegister(courseId: string | null): Promise<void> {
    const mine = ++register.latest
    const during = visit
    register.asking = true
    register.about = courseId
    let answer: InstructorHome | null = null
    let refusal: Refusal | null = null
    try {
      const res = await request(`/api/instructor/home${courseId ? `?courseId=${courseId}` : ''}`)
      if (res.ok) answer = await res.json()
      else refusal = courseId && [400, 404].includes(res.status) ? 'course' : await refusalIn(res)
    } catch {
      // Told apart below: no answer.
    }
    if (mine === register.latest) register.asking = false
    if (refusal && during === visit) return refused(refusal, courseId)
    if (mine !== register.latest) return
    if (!answer) return set({ status: 'failed' })
    const { selected, ...rest } = answer
    if (selected) byCourse.set(selected.course.id, selected)
    register.at = list.at = Date.now()
    // It carries a newer list than any request still on its way.
    list.latest++
    list.asking = false
    set({ ...rest, listStatus: 'ready', selected, opening: null, status: 'ready' })
  }

  /** Ask now: "Try again", or something on the page has changed. */
  function reload(what: 'list' | 'register') {
    if (!person) return
    if (what === 'list') {
      if (snapshot.listStatus !== 'ready') set({ listStatus: 'loading' })
      loadList()
    } else {
      if (snapshot.status !== 'ready') set({ status: 'loading' })
      loadRegister(snapshot.opening ?? snapshot.selected?.course.id ?? remembered())
    }
  }

  /** Whatever is on its way was counted before the change that calls this: ask again. */
  function askAgainForWhatIsComing() {
    register.at = 0
    if (register.asking) loadRegister(register.about)
    else if (list.asking) loadList()
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    /** Called by the shell with whoever is signed in. */
    start(userId: string | null) {
      if (userId === person) return
      person = userId
      visit++
      list.latest++
      register.latest++
      list.asking = register.asking = false
      list.at = register.at = 0
      byCourse.clear()
      set({ ...EMPTY, person, refusals: snapshot.refusals })
    },
    /** A page that shows this was opened: get it, or a fresh copy behind what is there. */
    need(what: 'list' | 'register') {
      const part = what === 'list' ? list : register
      if (part.asking) return
      // A register on its way brings the list with it, but it can fail or be
      // overtaken: that is only worth waiting for when there is a list already.
      if (what === 'list' && register.asking && snapshot.courses) return
      if (Date.now() - part.at > FRESH_MS) reload(what)
    },
    reload,
    /** Show another course: at once if it was open before, and fresh either way. */
    choose(courseId: string) {
      if (snapshot.selected?.course.id === courseId && !snapshot.opening) return
      remember(courseId)
      const known = byCourse.get(courseId)
      set(
        known
          ? { selected: known, opening: null, status: 'ready' }
          : { selected: null, opening: courseId, status: 'loading' }
      )
      loadRegister(courseId)
    },
    /** Another request (a record, the questions, an answer) was refused. */
    refused,
    /** A question was answered here: the counts follow at once, and the register is asked for again. */
    answered(courseId: string) {
      const known = byCourse.get(courseId)
      const less = (n: number) => Math.max(0, n - 1)
      const fresh = known && { ...known, questions: less(known.questions) }
      if (fresh) byCourse.set(courseId, fresh)
      set({
        questions: snapshot.questions === null ? null : less(snapshot.questions),
        ...(fresh && snapshot.selected?.course.id === courseId && { selected: fresh }),
      })
      askAgainForWhatIsComing()
    },
    /**
     * Somebody else had answered already. Whether the counts here are from
     * before or after that is not known, so they are asked for, not guessed:
     * with the register when there is one, because Home's sentence uses it.
     */
    recount() {
      register.at = 0
      if (register.asking) loadRegister(register.about)
      else if (snapshot.selected) loadRegister(snapshot.selected.course.id)
      else loadList()
    },
  }
}

export const homeStore = createHomeStore({
  request: (path) => authFetch(path),
  storage: () => (typeof window === 'undefined' ? null : window.localStorage),
})

export function useHome(): HomeSnapshot {
  const { user } = useAuth()
  const snapshot = useSyncExternalStore(homeStore.subscribe, homeStore.getSnapshot, () => EMPTY)
  // Somebody else has just signed in on this tab and the shell has not told the
  // store yet: the last person's learners are not drawn, not even for a moment.
  return user && snapshot.person !== user.id ? EMPTY : snapshot
}

/** The server answered, and it was not the data. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly refusal: Refusal | null
  ) {
    super(`The server answered ${status}`)
  }
}

/** Act on a refusal at once, unless somebody else has signed in since. */
async function act(res: Response, courseId: string | null, asker: string | null): Promise<Refusal | null> {
  const refusal = await refusalIn(res)
  if (refusal && homeStore.getSnapshot().person === asker) homeStore.refused(refusal, courseId)
  return refusal
}

async function ask<T>(path: string, courseId: string | null): Promise<T> {
  const asker = homeStore.getSnapshot().person
  const res = await authFetch(path)
  if (res.ok) return res.json()
  throw new RequestError(res.status, await act(res, courseId, asker))
}

export const fetchLearner = (courseId: string, learnerId: string) =>
  ask<LearnerDetail>(`/api/instructor/home/detail?courseId=${courseId}&learnerId=${learnerId}`, courseId)
export const fetchLesson = (courseId: string, lessonId: string) =>
  ask<LessonDetail>(`/api/instructor/home/detail?courseId=${courseId}&lessonId=${lessonId}`, courseId)

export function fetchInbox(courseId: string | null, answered: boolean, after: string | null) {
  const query = new URLSearchParams()
  if (courseId) query.set('courseId', courseId)
  if (answered) query.set('show', 'answered')
  if (after) query.set('after', after)
  return ask<Inbox>(`/api/instructor/questions?${query}`, courseId)
}

export type AnswerResult =
  | { kind: 'sent'; at: string | null }
  /** Somebody had answered already: this is what stands. */
  | { kind: 'too-late'; answer: string; at: string | null }
  | { kind: 'refused' }
  | { kind: 'failed'; reason: string }

export async function sendAnswer(questionId: string, courseId: string, answer: string): Promise<AnswerResult> {
  const asker = homeStore.getSnapshot().person
  try {
    const res = await authFetch('/api/instructor/answer-question', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId, answer }),
    })
    if (res.ok) {
      homeStore.answered(courseId)
      return { kind: 'sent', at: (await res.json()).answeredAt ?? null }
    }
    if (res.status === 409) {
      const standing = await res.json()
      if (standing.code === ALREADY_ANSWERED) {
        homeStore.recount()
        return { kind: 'too-late', answer: standing.answer, at: standing.answeredAt ?? null }
      }
    }
    if (await act(res, courseId, asker)) return { kind: 'refused' }
    if (res.status === 404) return { kind: 'failed', reason: 'This question has been removed.' }
  } catch {
    // No answer from the server.
  }
  return {
    kind: 'failed',
    reason: 'Your answer was not sent. It is still here: check your connection and send it again.',
  }
}
