import type { SupabaseClient } from '@supabase/supabase-js'

/** A note as it was when this page read or saved it. `updated_at` tells one version from another. */
export interface SavedNote {
  id: number
  content: string
  updated_at: string | null
}

/**
 * Both texts, when a note was changed in two places. `before` is what both
 * started from: where each was only added to, what they started from is not
 * repeated.
 */
export function bothNotes(before: string, theirs: string, mine: string): string {
  if (theirs === before || mine.includes(theirs)) return mine
  if (theirs.includes(mine)) return theirs
  const added = before && mine.startsWith(before) && theirs.startsWith(before) ? mine.slice(before.length).trim() : mine
  return `${theirs}\n\n${added}`
}

const COLUMNS = 'id, notes, content, updated_at'
const asNote = (row: { id: number; notes: string | null; content: string | null; updated_at: string | null }): SavedNote => ({
  id: row.id,
  content: row.notes || row.content || '',
  updated_at: row.updated_at,
})

/**
 * Saves a pupil's note, unless it was changed somewhere else since `seen`. Then
 * both texts are saved, and `merged` is true.
 *
 * The version is part of the update itself, so of two saves at the same moment
 * one writes and the other finds out.
 */
export async function saveNote(
  db: SupabaseClient,
  { userId, lessonId, text, seen, signal = new AbortController().signal }: {
    userId: string
    lessonId: string
    text: string
    seen: SavedNote | null
    /** Stops asking when the page has given up. */
    signal?: AbortSignal
  }
): Promise<{ note: SavedNote; merged: boolean } | { error: unknown }> {
  let content = text.trim()
  let version = seen
  let merged = false
  // Each go round means somebody else saved in between.
  for (let attempt = 0; attempt < 4; attempt++) {
    const now = new Date().toISOString()
    if (version) {
      const update = db.from('lesson_notes').update({ notes: content, updated_at: now }).eq('id', version.id).eq('user_id', userId)
      const { data, error } = await (version.updated_at ? update.eq('updated_at', version.updated_at) : update.is('updated_at', null)).select(COLUMNS).abortSignal(signal)
      if (error) return { error }
      if (data.length > 0) return { note: asNote(data[0]), merged }
    } else {
      const { data, error } = await db
        .from('lesson_notes')
        .insert({ user_id: userId, lesson_id: lessonId, content, created_at: now, updated_at: now })
        .select(COLUMNS)
        .abortSignal(signal)
      if (data?.length) return { note: asNote(data[0]), merged }
      // 23505: there is one already, written somewhere else.
      if (error?.code !== '23505') return { error: error ?? 'no answer' }
    }

    const { data: current, error } = await db
      .from('lesson_notes')
      .select(COLUMNS)
      .eq('lesson_id', lessonId)
      .eq('user_id', userId)
      .abortSignal(signal)
      .maybeSingle()
    if (error) return { error }
    version = current ? asNote(current) : null
    if (version) {
      const both = bothNotes(seen?.content ?? '', version.content, text.trim())
      if (both !== text.trim()) merged = true
      if (both === version.content) return { note: version, merged }
      content = both
    }
  }
  return { error: 'the note kept changing' }
}
