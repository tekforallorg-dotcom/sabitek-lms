/** The most rows a list route hands over at once. The routes refuse to be asked for more. */
export const MOST_PER_PAGE = 100

/**
 * Every row of a list that a route hands over in pages, for a page that shows
 * the whole list or puts it in a file.
 *
 * `load` fetches one page of MOST_PER_PAGE rows and throws when that fails.
 * The answer is the whole list or an error, never part of it: when the list
 * changed so much while it was read that rows are missing, that is an error.
 */
export async function everyPage<Row extends { id: string }>(
  load: (page: number) => Promise<{ rows: Row[]; total: number }>
): Promise<Row[]> {
  const found = new Map<string, Row>()
  for (let page = 1; ; page++) {
    const { rows, total } = await load(page)
    for (const row of rows) found.set(row.id, row)
    if (rows.length > 0 && page * MOST_PER_PAGE < total) continue
    if (found.size < total) throw new Error('The list changed while it was being read')
    return [...found.values()]
  }
}
