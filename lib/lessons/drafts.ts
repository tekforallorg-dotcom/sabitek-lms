import { hasLeft } from '@/lib/leave'
import type { SavedNote } from '@/lib/lessons/notes'

/**
 * Work a pupil has not handed in or saved yet, kept on this computer so that
 * opening another lesson, or reloading, does not lose it. It is removed once
 * the work is saved.
 *
 * Kept under the pupil's id, so one pupil is never shown another's. Signing out
 * empties the browser's storage, and so does somebody else signing in after a
 * pupil who forgot to (lib/leave.ts).
 */
export interface QuizDraft {
  answers: Record<string, number>
  /** The quiz these were chosen from: see quizVersion in lib/quizzes/sanitize.ts. */
  version: string
  /** They were sent and no result came back. The id they were sent under. */
  sent?: string
}

export interface NotesDraft {
  text: string
  /** The saved note this was written from; null when there was none. */
  seen: SavedNote | null
}

const keyOf = (kind: 'quiz' | 'notes', userId: string, lessonId: string) => `sabitek:${kind}:${userId}:${lessonId}`

function read(key: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) window.localStorage.removeItem(key)
    // Somebody has just signed out here: nothing of theirs is put back.
    else if (!hasLeft()) window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // No storage, or none left. The work is still on the page.
  }
}

export function quizDraft(userId: string, lessonId: string): QuizDraft | null {
  const draft = read(keyOf('quiz', userId, lessonId)) as QuizDraft | null
  return draft && typeof draft === 'object' && typeof draft.version === 'string' && draft.answers && typeof draft.answers === 'object'
    ? draft
    : null
}

export function keepQuizDraft(userId: string, lessonId: string, draft: QuizDraft | null): void {
  write(keyOf('quiz', userId, lessonId), draft && Object.keys(draft.answers).length > 0 ? draft : null)
}

/**
 * The answers sent under this id have been dealt with. What was chosen since, in
 * another tab or after the lesson was opened again, is newer and stays.
 */
export function dropSentQuizDraft(userId: string, lessonId: string, sent: string): void {
  if (quizDraft(userId, lessonId)?.sent === sent) keepQuizDraft(userId, lessonId, null)
}

/*
 * Notes are kept for each tab, because two tabs can have the same lesson open.
 * A tab remembers its name through a reload, and holds a lock with that name for
 * as long as it is open: what a closed tab left can be told from what another
 * one is still writing.
 */
const TAB = 'sabitek:tab'
let tab: Promise<string> | null = null

function thisTab(): Promise<string> {
  tab ??= (async () => {
    let name = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
    try {
      name = window.sessionStorage.getItem(TAB) ?? name
    } catch {
      // No storage: nothing is kept either.
    }
    // A duplicated tab brings the name of the one it was made from.
    if (!(await hold(name))) {
      name = `${name}-${Math.random().toString(36).slice(2, 8)}`
      await hold(name)
    }
    try {
      if (!hasLeft()) window.sessionStorage.setItem(TAB, name)
    } catch {
      // As above.
    }
    return name
  })()
  return tab
}

/** False when another tab has it. True where the browser has no locks. */
function hold(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!navigator.locks) return resolve(true)
    navigator.locks
      .request(`${TAB}:${name}`, { ifAvailable: true }, (lock) => {
        resolve(!!lock)
        return lock ? new Promise<void>(() => {}) : undefined
      })
      .catch(() => resolve(true))
  })
}

async function openTabs(): Promise<Set<string>> {
  const held = (await navigator.locks?.query().catch(() => null))?.held ?? []
  return new Set(held.map((lock) => lock.name ?? ''))
}

function asNotesDraft(value: unknown): NotesDraft | null {
  // As it was kept before it said what it was written from.
  if (typeof value === 'string') return { text: value, seen: null }
  const draft = value as NotesDraft | null
  return draft && typeof draft === 'object' && typeof draft.text === 'string' ? { text: draft.text, seen: draft.seen ?? null } : null
}

/** What this page writes its notes to. Opened with the lesson, so that typing never waits. */
export interface NotesDrafts {
  /** What was typed here and not saved, or what a tab that is closed now left behind. */
  found: NotesDraft | null
  read: () => NotesDraft | null
  /** An emptied box is not kept: the notes saved before would never be seen again. */
  keep: (draft: NotesDraft | null) => void
}

export async function openNotesDrafts(userId: string, lessonId: string): Promise<NotesDrafts> {
  const shared = keyOf('notes', userId, lessonId)
  const [name, open] = await Promise.all([thisTab(), openTabs()])
  const mine = `${shared}:${name}`
  const drafts: NotesDrafts = {
    found: null,
    read: () => asNotesDraft(read(mine)),
    keep: (draft) => write(mine, draft?.text.trim() ? { ...draft, at: Date.now() } : null),
  }

  drafts.found = drafts.read()
  if (drafts.found) return drafts
  try {
    const left = Object.keys(window.localStorage)
      .filter((key) => key === shared || (key.startsWith(`${shared}:`) && !open.has(`${TAB}:${key.slice(shared.length + 1)}`)))
      .map((key) => ({ key, value: read(key) as { at?: number } | string | null }))
      .sort((a, b) => (Object(b.value).at ?? 0) - (Object(a.value).at ?? 0))
    drafts.found = asNotesDraft(left[0]?.value)
    // It is this tab's from here on.
    if (drafts.found) {
      drafts.keep(drafts.found)
      write(left[0].key, null)
    }
  } catch {
    // No storage.
  }
  return drafts
}
