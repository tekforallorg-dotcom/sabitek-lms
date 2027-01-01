import { hasLeft } from '@/lib/leave'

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

export function notesDraft(userId: string, lessonId: string): string | null {
  const draft = read(keyOf('notes', userId, lessonId))
  return typeof draft === 'string' ? draft : null
}

/** An emptied box is not kept: the notes saved before would never be seen again. */
export function keepNotesDraft(userId: string, lessonId: string, notes: string | null): void {
  write(keyOf('notes', userId, lessonId), notes?.trim() ? notes : null)
}
