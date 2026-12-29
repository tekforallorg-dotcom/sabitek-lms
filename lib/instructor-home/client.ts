'use client'
import { useSyncExternalStore } from 'react'
import { useAuth } from '@/hooks/useAuth'
import { authFetch } from '@/lib/auth-fetch'
import type { InstructorHome, LearnerDetail, LessonDetail } from './types'

/**
 * The browser's copy of the instructor's home data.
 *
 * One request serves the menu's question count, the search, the course list and
 * the home page. The last answer for each course is kept in memory, so coming
 * back to a page is instant while a fresh answer is fetched behind it. It is
 * gone on reload and dropped as soon as somebody else signs in: learners'
 * records are never written to the browser's storage. Only the id of the last
 * chosen course is.
 */

export interface HomeSnapshot {
  /** Whose data this is. */
  person: string | null
  home: InstructorHome | null
  /** A course that was asked for and has not arrived yet. */
  opening: string | null
  status: 'loading' | 'ready' | 'failed'
}

const EMPTY: HomeSnapshot = { person: null, home: null, opening: null, status: 'loading' }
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
  let latest = 0
  let asking = false
  let loadedAt = 0
  const byCourse = new Map<string, InstructorHome>()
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

  async function load(courseId: string | null): Promise<void> {
    const mine = ++latest
    asking = true
    const failed = () => {
      if (mine !== latest) return
      asking = false
      set({ status: 'failed' })
    }
    try {
      const res = await request(`/api/instructor/home${courseId ? `?courseId=${courseId}` : ''}`)
      if (mine !== latest) return
      if (courseId && (res.status === 400 || res.status === 403 || res.status === 404)) {
        // The remembered course was deleted or handed to somebody else.
        byCourse.delete(courseId)
        remember(null)
        return load(null)
      }
      if (!res.ok) return failed()
      const home = (await res.json()) as InstructorHome
      if (mine !== latest) return
      asking = false
      loadedAt = Date.now()
      if (home.selected) byCourse.set(home.selected.course.id, home)
      set({ home, opening: null, status: 'ready' })
    } catch {
      failed()
    }
  }

  function reload() {
    if (!person) return
    if (snapshot.status === 'failed') set({ status: 'loading' })
    load(snapshot.opening ?? snapshot.home?.selected?.course.id ?? remembered())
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
      latest++
      asking = false
      byCourse.clear()
      set({ ...EMPTY, person })
      if (userId) load(remembered())
    },
    /** Show another course: at once if it was open before, and fresh either way. */
    choose(courseId: string) {
      if (snapshot.home?.selected?.course.id === courseId && !snapshot.opening) return
      remember(courseId)
      const known = byCourse.get(courseId)
      set(known ? { home: known, opening: null, status: 'ready' } : { opening: courseId, status: 'loading' })
      load(courseId)
    },
    /** A page was opened: fetch a fresh copy behind it, unless we have only just got one. */
    refresh() {
      if (!asking && Date.now() - loadedAt > FRESH_MS) reload()
    },
    /** Ask now: "Try again", or something on the page has changed. */
    reload,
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

async function detail<T>(query: string): Promise<T> {
  const res = await authFetch(`/api/instructor/home/detail?${query}`)
  if (!res.ok) throw new Error(`Detail request answered ${res.status}`)
  return res.json()
}

export const fetchLearner = (courseId: string, learnerId: string) =>
  detail<LearnerDetail>(`courseId=${courseId}&learnerId=${learnerId}`)
export const fetchLesson = (courseId: string, lessonId: string) =>
  detail<LessonDetail>(`courseId=${courseId}&lessonId=${lessonId}`)
