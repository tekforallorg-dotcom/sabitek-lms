'use client'
import { useSyncExternalStore } from 'react'
import { useAuth, watchPerson } from '@/hooks/useAuth'
import { ALREADY_ANSWERED, COURSE_REFUSED } from '@/lib/api-refusals'
import { supabase } from '@/lib/supabase'
import type { Delivery, Reach } from './announce'
import { createAnswers } from './inbox'
import type { CourseList, CourseResults, HomeSelected, Inbox, InstructorHome } from './types'

/**
 * The browser's copy of the instructor's data, in two parts that load and fail
 * apart: the course list and one course's learners (the register). A request for
 * a register brings the list with it.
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
   * Goes up at every refusal, and whenever a course leaves the list. A page that
   * holds records of its own (the questions) starts again from nothing each time.
   */
  refusals: number
  /**
   * An answer was sent and what came of it is not known: it can still be saved
   * after the figures were read. They are not to be shown as certain.
   */
  unsure: boolean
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
  unsure: false,
}
const REMEMBER = 'sabitek-instructor-course'
/**
 * An answer that has not been saved this long after we lost touch with it never
 * will be. The server stops working on one after 15 seconds (`maxDuration` in
 * the answer-question route), and the database gives up a write after 8 more.
 */
export const SETTLED_AFTER = 30_000

interface Deps {
  /** Sent as `person`, or not at all: see `fetchAs`. */
  request: (path: string, person: string | null) => Promise<Response>
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
}

export function createHomeStore({ request, storage }: Deps) {
  let snapshot = EMPTY
  let person: string | null = null
  // Goes up when somebody signs in or out: a refusal is acted on for as long
  // as the person it was sent to is here, and not after.
  let visit = 0
  /**
   * Every request takes the next number, so any two answers can be told older
   * from newer however they arrive. Both kinds of answer bring a course list,
   * and `listFrom` is the number of the one that is held: a list asked for
   * before it is never used.
   */
  let asked = 0
  let listFrom = 0
  /** When the list that is held arrived. */
  let listAt = -Infinity
  const list = { latest: 0, asking: false }
  /** `about`: the course the latest request named, or null when the server is to choose. */
  const register = { latest: 0, asking: false, about: null as string | null }
  const byCourse = new Map<string, HomeSelected>()
  /** Questions whose last answer may or may not be saved, each with its wait. */
  const doubts = new Map<string, ReturnType<typeof setTimeout>>()
  /** Figures asked for from this number on are certain. */
  let sureFrom = 0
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

  /** A list on its way that will be used when it comes. */
  const listIsComing = () => list.asking && list.latest > listFrom

  /** Nothing on its way may be used, and nothing is held. */
  function empty() {
    listFrom = list.latest = register.latest = ++asked
    listAt = -Infinity
    list.asking = register.asking = false
    byCourse.clear()
    doubts.forEach((wait) => clearTimeout(wait))
    doubts.clear()
    sureFrom = 0
  }

  /** Not signed in any more, or the account is closed: nothing may stay. */
  function forgetAll() {
    empty()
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
    // Any list asked for before this may still have it.
    listFrom = ++asked
    set({
      courses: snapshot.courses?.filter((course) => course.id !== courseId) ?? null,
      // The figures over all courses had this one in them.
      questions: null,
      setup: null,
      listStatus: 'loading',
    })
    const onItsWay = register.asking && (register.about === null || register.about === courseId)
    if (snapshot.selected?.course.id === courseId || snapshot.opening === courseId || onItsWay) {
      set({ selected: null, opening: null, status: 'loading' })
      loadRegister(null)
    } else {
      loadList()
    }
  }

  const isListed = (courseId: string) => !!snapshot.courses?.some((course) => course.id === courseId)

  /** The newest list says which courses are theirs. Nothing is kept about any other. */
  function takeList(answer: CourseList, number: number) {
    listFrom = number
    listAt = Date.now()
    const theirs = new Set(answer.courses.map((course) => course.id))
    for (const id of byCourse.keys()) if (!theirs.has(id)) byCourse.delete(id)
    const last = remembered()
    if (last && !theirs.has(last)) remember(null)
    const lost = snapshot.courses?.some((course) => !theirs.has(course.id))
    set({
      ...answer,
      listStatus: 'ready',
      refusals: snapshot.refusals + (lost ? 1 : 0),
      unsure: snapshot.unsure && number < sureFrom,
    })
  }

  /**
   * The newest list does not have the course on screen, or the one being opened,
   * or it has courses where there were none: another register is asked for.
   */
  function followList() {
    const shown = snapshot.selected?.course.id ?? snapshot.opening
    const first = !shown && snapshot.status === 'ready' && !register.asking && !!snapshot.courses?.length
    if (shown ? isListed(shown) : !first) return
    set({ selected: null, opening: null, status: 'loading' })
    loadRegister(null)
  }

  function refused(refusal: Refusal, courseId: string | null) {
    set({ refusals: snapshot.refusals + 1 })
    if (refusal === 'course' && courseId) forgetCourse(courseId)
    else forgetAll()
  }

  /** `quiet`: nobody asked for it, so nothing is said when it does not come. */
  async function loadList(quiet = false): Promise<void> {
    const mine = (list.latest = ++asked)
    const during = visit
    list.asking = true
    let answer: CourseList | null = null
    let refusal: Refusal | null = null
    try {
      const res = await request('/api/instructor/courses', person)
      if (res.ok) answer = await res.json()
      else refusal = await refusalIn(res)
    } catch {
      // Told apart below: no answer.
    }
    if (during !== visit) return
    if (mine === list.latest) list.asking = false
    // A refusal counts even when something newer has been asked since.
    if (refusal) return refused(refusal, null)
    if (mine < listFrom) return
    if (!answer) {
      if (mine === list.latest && !quiet) set({ listStatus: 'failed' })
      return
    }
    takeList(answer, mine)
    followList()
  }

  async function loadRegister(courseId: string | null): Promise<void> {
    const mine = (register.latest = ++asked)
    const during = visit
    register.asking = true
    register.about = courseId
    let answer: InstructorHome | null = null
    let refusal: Refusal | null = null
    try {
      const res = await request(`/api/instructor/home${courseId ? `?courseId=${courseId}` : ''}`, person)
      if (res.ok) answer = await res.json()
      else refusal = courseId && [400, 404].includes(res.status) ? 'course' : await refusalIn(res)
    } catch {
      // Told apart below: no answer.
    }
    if (during !== visit) return
    if (mine === register.latest) register.asking = false
    if (refusal) return refused(refusal, courseId)
    if (mine !== register.latest) {
      // Another course is wanted by now, but the list that came with this one can still be the newest.
      if (answer && mine > listFrom) {
        takeList({ courses: answer.courses, questions: answer.questions, setup: answer.setup }, mine)
        followList()
      }
      return
    }
    if (!answer) {
      set({ status: 'failed' })
      // The courses load by themselves then: one may have been added or taken away.
      if (!listIsComing()) loadList()
      return
    }
    const { selected, ...newList } = answer
    if (mine > listFrom) {
      takeList(newList, mine)
    } else if (selected && !isListed(selected.course.id)) {
      // A newer list does not have this course any more.
      set({ selected: null, opening: null, status: 'loading' })
      return loadRegister(null)
    }
    if (selected) byCourse.set(selected.course.id, selected)
    set({ selected, opening: null, status: 'ready' })
  }

  /**
   * Ask now: a page that shows this was opened, or "Try again". What is held
   * stays on screen meanwhile. Always asked, even if a request is on its way:
   * that one may be from before a course was changed on another page.
   */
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

  /**
   * An answer to this question was sent. Whether what is held, or on its way,
   * has it already is not known, so the figures are asked for and not guessed:
   * with the register when there is one, because Home's sentence uses it.
   *
   * When it is not known either whether the answer was saved, it can be saved
   * after these figures are read. They are marked, and asked for once more when
   * nothing can change them any longer.
   */
  function recount(questionId: string, known: boolean) {
    clearTimeout(doubts.get(questionId))
    doubts.delete(questionId)
    if (!known) {
      doubts.set(questionId, setTimeout(() => recount(questionId, true), SETTLED_AFTER))
      set({ unsure: true })
    }
    listFrom = ++asked
    sureFrom = doubts.size > 0 ? Infinity : asked
    if (register.asking) loadRegister(register.about)
    else if (snapshot.selected) loadRegister(snapshot.selected.course.id)
    else loadList()
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    /** Goes up at every sign-in and sign-out. An answer from an earlier visit changes nothing. */
    visit: () => visit,
    /** Whoever is signed in, now and at every change. */
    start(userId: string | null) {
      if (userId === person) return
      person = userId
      visit++
      empty()
      set({ ...EMPTY, person, refusals: snapshot.refusals })
    },
    reload,
    /**
     * The list and the figures once more, behind what is on screen. Not in place
     * of one that is waited for, and not when what is held came less than
     * `olderThan` ago.
     */
    refresh(olderThan = 0) {
      if (person && snapshot.courses && !list.asking && Date.now() - listAt >= olderThan) loadList(true)
    },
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
    recount,
  }
}

/** A request that has stalled is a lost one: it is not waited for, and it holds nothing up. */
export const GIVE_UP_AFTER = 30_000

/**
 * Sent with the session of the person the answer is for, or not at all. The
 * browser has one session: between somebody signing in and this copy hearing of
 * it, a request made for the last person would carry the new one's.
 */
async function fetchAs(person: string | null, path: string, init: RequestInit = {}, giveUpAfter = GIVE_UP_AFTER): Promise<Response> {
  const limit = new AbortController()
  const tooLong = new Promise<never>((_, reject) =>
    limit.signal.addEventListener('abort', () => reject(new Error('The server took too long')))
  )
  // Not stopped when the answer begins: what is in it can stall as well.
  setTimeout(() => limit.abort(), giveUpAfter)
  const send = async () => {
    const {
      data: { session },
    } = await supabase.auth.getSession()
    if (!session || session.user.id !== person) return new Response(null, { status: 401 })
    // Given up while the session was being renewed: it must not go out after all.
    if (limit.signal.aborted) return tooLong
    const headers = { ...init.headers, Authorization: `Bearer ${session.access_token}` }
    return fetch(path, { ...init, headers, signal: limit.signal })
  }
  return Promise.race([send(), tooLong])
}

export const homeStore = createHomeStore({
  request: (path, person) => fetchAs(person, path),
  storage: () => (typeof window === 'undefined' ? null : window.localStorage),
})
// For the life of the tab, whichever page is open: nothing outlives a sign-out.
if (typeof window !== 'undefined') watchPerson(homeStore.start)

export const FRESH_FOR = 5 * 60_000
/** Coming back to the page sooner than this after the last answer asks for nothing. */
export const RECENT = 60_000

/**
 * For as long as a page that shows the figures is open: they are read again
 * every five minutes it is on screen, and when somebody comes back to it after a
 * minute or more. Whatever changed them (an answer from another tab, one saved
 * after the connection dropped, a new question), no figure stays wrong for
 * longer than that. Not more often: a school shares one connection.
 */
export function keepFresh(refresh: (olderThan?: number) => void = homeStore.refresh, page: Document = document): () => void {
  const look = (olderThan?: number) => {
    if (page.visibilityState === 'visible') refresh(olderThan)
  }
  const back = () => look(RECENT)
  const every = setInterval(() => look(), FRESH_FOR)
  page.addEventListener('visibilitychange', back)
  return () => {
    clearInterval(every)
    page.removeEventListener('visibilitychange', back)
  }
}

export function useHome(): HomeSnapshot {
  const { user } = useAuth()
  const snapshot = useSyncExternalStore(homeStore.subscribe, homeStore.getSnapshot, () => EMPTY)
  // Never drawn for anybody but the person it was read for.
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

/** Act on a refusal at once, unless somebody has signed in or out since. */
async function act(res: Response, courseId: string | null, visit: number): Promise<Refusal | null> {
  const refusal = await refusalIn(res)
  if (refusal && homeStore.visit() === visit) homeStore.refused(refusal, courseId)
  return refusal
}

async function ask<T>(path: string, courseId: string | null): Promise<T> {
  const visit = homeStore.visit()
  const res = await fetchAs(homeStore.getSnapshot().person, path)
  if (res.ok) return res.json()
  throw new RequestError(res.status, await act(res, courseId, visit))
}

export function fetchInbox(courseId: string | null, answered: boolean, size: number) {
  const query = new URLSearchParams({ size: String(size) })
  if (courseId) query.set('courseId', courseId)
  if (answered) query.set('show', 'answered')
  return ask<Inbox>(`/api/instructor/questions?${query}`, courseId)
}

let sentBy = { visit: -1, answers: createAnswers() }
/** The answers sent since this person signed in. They outlast the page they were sent from. */
export function answersOfThisVisit() {
  if (sentBy.visit !== homeStore.visit()) sentBy = { visit: homeStore.visit(), answers: createAnswers() }
  return sentBy.answers
}

export type AnswerResult =
  | { kind: 'sent'; at: string | null }
  /** Somebody had answered already: this is what stands. */
  | { kind: 'too-late'; answer: string; at: string | null }
  | { kind: 'refused' }
  /** `unsure`: it may be saved all the same, now or in a moment. */
  | { kind: 'failed'; reason: string; unsure: boolean }

export async function sendAnswer(questionId: string, courseId: string, answer: string): Promise<AnswerResult> {
  const visit = homeStore.visit()
  const result = await postAnswer(questionId, courseId, answer, visit)
  // Whatever came of it: an answer can be saved and word of it lost, and the
  // dashboard may be on screen by now with figures from before.
  if (result.kind !== 'refused' && homeStore.visit() === visit) {
    homeStore.recount(questionId, !(result.kind === 'failed' && result.unsure))
  }
  return result
}

async function postAnswer(questionId: string, courseId: string, answer: string, visit: number): Promise<AnswerResult> {
  try {
    const res = await fetchAs(homeStore.getSnapshot().person, '/api/instructor/answer-question', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId, answer }),
    })
    if (res.ok) {
      return { kind: 'sent', at: (await res.json()).answeredAt ?? null }
    }
    if (res.status === 409) {
      const standing = await res.json()
      if (standing.code === ALREADY_ANSWERED) {
        // Sent before, and saved, though word of it never came back.
        if (standing.answer === answer) return { kind: 'sent', at: standing.answeredAt ?? null }
        return { kind: 'too-late', answer: standing.answer, at: standing.answeredAt ?? null }
      }
    }
    if (await act(res, courseId, visit)) return { kind: 'refused' }
    if (res.status === 404) return { kind: 'failed', reason: 'This question has been removed.', unsure: false }
  } catch {
    // No answer from the server.
  }
  return {
    kind: 'failed',
    reason: 'We could not check that your answer was sent. It is still here: check your internet and send it again.',
    unsure: true,
  }
}

/**
 * How one course is going, by its address. Somebody who has signed in since it
 * was asked for gets nothing of it: then it throws, as when it failed.
 */
export async function fetchResults(slug: string): Promise<CourseResults> {
  const visit = homeStore.visit()
  const res = await fetchAs(homeStore.getSnapshot().person, `/api/instructor/course-analytics?slug=${encodeURIComponent(slug)}`)
  const results = res.ok ? ((await res.json()) as CourseResults) : null
  const refusal = res.ok ? null : await refusalIn(res)
  if (homeStore.visit() !== visit) throw new Error('Somebody else is here now')
  if (results) return results
  if (refusal === 'person') homeStore.refused('person', null)
  // What Home holds about a course that is not theirs any more goes as well.
  const held = refusal === 'course' && homeStore.getSnapshot().courses?.find((course) => course.slug === slug)
  if (held) homeStore.refused('course', held.id)
  throw new RequestError(res.status, refusal)
}

/** How many a message to this course would reach. */
export const fetchReach = (courseId: string) => ask<Reach>(`/api/instructor/announce?courseId=${courseId}`, courseId)

/** The server stops after a minute, and says how many are left. */
const SENDING_TAKES = 75_000

export type MessageResult =
  | { kind: 'sent'; delivery: Delivery }
  /** The server said no, and nothing was sent. */
  | { kind: 'not-sent'; reason: string }
  /** Word of it was lost. Sending the same again is safe: nobody gets it twice. */
  | { kind: 'unsure' }

/** One message to everybody on a course. `day`: when this message was first tried. */
export async function sendMessage(courseId: string, message: string, day: string): Promise<MessageResult> {
  const visit = homeStore.visit()
  try {
    const res = await fetchAs(
      homeStore.getSnapshot().person,
      '/api/instructor/announce',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ courseId, message, day }) },
      SENDING_TAKES
    )
    if (res.ok) return { kind: 'sent', delivery: await res.json() }
    if (await act(res.clone(), courseId, visit)) return { kind: 'not-sent', reason: 'It was not sent. This account may not write to this course.' }
    if (res.status < 500) return { kind: 'not-sent', reason: (await res.json()).error ?? 'It was not sent.' }
  } catch {
    // No answer from the server.
  }
  return { kind: 'unsure' }
}
