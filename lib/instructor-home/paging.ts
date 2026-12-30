/**
 * Read every row of a query.
 *
 * Supabase answers at most 1,000 rows to one request and says nothing about
 * the rest, so 400 learners on a 24-lesson course would quietly lose most of
 * their completions. This asks for the first page with an exact count, then
 * for all the remaining pages together, a few at a time.
 *
 * The query must be ordered by something unique (its id), or pages can overlap.
 * It throws when any page fails: half a class must never be drawn as a class.
 */

export const PAGE_ROWS = 1000
const AT_ONCE = 8

interface Page<T> {
  data: T[] | null
  error: { message: string } | null
  count?: number | null
}

export async function readAll<T>(
  page: (from: number, to: number, first: boolean) => PromiseLike<Page<T>>
): Promise<T[]> {
  const first = await page(0, PAGE_ROWS - 1, true)
  if (first.error) throw new Error(first.error.message)
  const rows = [...(first.data ?? [])]
  // The project may be set to answer fewer rows than were asked for.
  const size = rows.length
  const total = first.count ?? size
  if (size === 0 || total <= size) return rows

  const starts: number[] = []
  for (let from = size; from < total; from += size) starts.push(from)
  for (let i = 0; i < starts.length; i += AT_ONCE) {
    const pages = await Promise.all(starts.slice(i, i + AT_ONCE).map((from) => page(from, from + size - 1, false)))
    for (const next of pages) {
      if (next.error) throw new Error(next.error.message)
      rows.push(...(next.data ?? []))
    }
  }
  return rows
}
