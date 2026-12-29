/** Rows the database hands back in one answer, at most (the Supabase default). */
export const PAGE_SIZE = 1000

interface PageAnswer<Row> {
  data: Row[] | null
  error: { message: string } | null
}

/**
 * Every row of a query, however many there are.
 *
 * One request returns at most 1000 rows, without saying that it stopped there,
 * so a figure counted from the rows quietly stays at 1000. A failed query
 * hands back no rows, which counts as 0. Here the rest is asked for, and a
 * failure is thrown, so a figure is either right or not shown.
 *
 * The query must have a fixed order (end it with the id), or a row can move
 * between pages.
 */
export async function readAll<Row>(
  page: (from: number, to: number) => PromiseLike<PageAnswer<Row>>
): Promise<Row[]> {
  const rows: Row[] = []
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE_SIZE) return rows
  }
}

/** The number from a count query. Throws when the query failed. */
export function readCount(answer: { count: number | null; error: { message: string } | null }): number {
  if (answer.error || answer.count === null) {
    throw new Error(answer.error?.message || 'Count query returned no count')
  }
  return answer.count
}
