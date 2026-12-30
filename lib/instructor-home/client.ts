'use client'
import { useSyncExternalStore } from 'react'
import { useAuth } from '@/hooks/useAuth'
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
  const list = { latest: 0, asking: false, at: 0 }
  const register = { latest: 0, asking: false, at: 0 }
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
    set({ ...EMPTY, person, status: 'denied', listStatus: 'denied' })
  }

  /** This course is not theirs, or not there. Its learners go now, not when the next answer comes. */
  function forgetCourse(courseId: string) {
    byCourse.delete(courseId)
    if (remembered() === courseId) remember(null)
    if (snapshot.selected?.course.id === courseId || snapshot.opening === courseId) {
      set({ selected: null, opening: null, status: 'loading' })
      loadRegister(null)
    } else {
      loadList()
    }
  }

  async function loadList(): Promise<void> {
    const mine = ++list.latest
    list.asking = true
    let answer: CourseList | null = null
    let status = 0
    try {
      const res = await request('/api/instructor/courses')
      status = res.status
      if (res.ok) answer = await res.json()
    } catch {
      // Told apart below: no answer.
    }
    if (mine !== list.latest) return
    list.asking = false
    if (status === 401 || status === 403) return forgetAll()
    if (!answer) return set({ listStatus: 'failed' })
    list.at = Date.now()
    set({ ...answer, listStatus: 'ready' })
  }

  async function loadRegister(courseId: string | null): Promise<void> {
    const mine = ++register.latest
    register.asking = true
    let answer: InstructorHome | null = null
    let status = 0
    try {
      const res = await request(`/api/instructor/home${courseId ? `?courseId=${courseId}` : ''}`)
      status = res.status
      if (res.ok) answer = await res.json()
    } catch {
      // Told apart below: no answer.
    }
    if (mine !== register.latest) return
    register.asking = false
    if (status === 401 || (status === 403 && !courseId)) return forgetAll()
    if (courseId && [400, 403, 404].includes(status)) {
      byCourse.delete(courseId)
      remember(null)
      set({ selected: null, opening: null, status: 'loading' })
      return loadRegister(null)
    }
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
      list.latest++
      register.latest++
      list.asking = register.asking = false
      list.at = register.at = 0
      byCourse.clear()
      set({ ...EMPTY, person })
    },
    /** A page that shows this was opened: get it, or a fresh copy behind what is there. */
    need(what: 'list' | 'register') {
      const part = what === 'list' ? list : register
      // The register brings the list, so one request is enough for both.
      if (part.asking || (what === 'list' && register.asking)) return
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
    /** Another request about this course (a record, its questions) was refused. */
    refused(status: number, courseId: string | null) {
      if (status === 401 || !courseId) forgetAll()
      else forgetCourse(courseId)
    },
    /** A question was answered here: the counts follow at once, and the register is asked for again. */
    answered(courseId: string) {
      const known = byCourse.get(courseId)
      const less = (n: number) => Math.max(0, n - 1)
      const fresh = known && { ...known, questions: less(known.questions) }
      if (fresh) byCourse.set(courseId, fresh)
      register.at = 0
      set({
        questions: snapshot.questions === null ? null : less(snapshot.questions),
        ...(fresh && snapshot.selected?.course.id === courseId && { selected: fresh }),
      })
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
  constructor(readonly status: number) {
    super(`The server answered ${status}`)
  }
}

async function ask<T>(path: string, courseId: string | null): Promise<T> {
  const res = await authFetch(path)
  if (res.status === 401 || res.status === 403) homeStore.refused(res.status, courseId)
  if (!res.ok) throw new RequestError(res.status)
  return res.json()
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

/** Send an answer. Null when it was saved, or the reason to show beside it. */
export async function sendAnswer(questionId: string, courseId: string, answer: string): Promise<string | null> {
  try {
    const res = await authFetch('/api/instructor/answer-question', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId, answer }),
    })
    if (res.ok) {
      homeStore.answered(courseId)
      return null
    }
    if (res.status === 401 || res.status === 403) homeStore.refused(res.status, courseId)
    if (res.status === 404) return 'This question has been removed.'
  } catch {
    // No answer from the server.
  }
  return 'Your answer was not sent. It is still here: check your connection and send it again.'
}
