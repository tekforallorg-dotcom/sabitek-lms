/** The most rows a list route hands over at once. The routes refuse to be asked for more. */
export const MOST_PER_PAGE = 100

const CHANGED = 'The list changed while it was being read. Try again.'

/**
 * Every row of a list that a route hands over in pages, for a page that shows
 * the whole list or puts it in a file.
 *
 * `load` fetches one page of MOST_PER_PAGE rows and throws when that fails.
 * The answer is the whole list or an error, never part of it. When the list
 * changes between two pages a row can move from the one still to come to the one
 * already read, so any sign of that is an error: another total, a row seen
 * before, or a page that is not the size it should be.
 */
export async function everyPage<Row extends { id: string }>(
  load: (page: number) => Promise<{ rows: Row[]; total: number }>
): Promise<Row[]> {
  const found = new Map<string, Row>()
  let expected: number | null = null
  for (let page = 1; ; page++) {
    const { rows, total } = await load(page)
    expected ??= total
    const after = Math.min(page * MOST_PER_PAGE, expected)
    if (total !== expected || rows.length !== after - found.size) throw new Error(CHANGED)
    for (const row of rows) found.set(row.id, row)
    if (found.size !== after) throw new Error(CHANGED)
    if (after === expected) return [...found.values()]
  }
}
