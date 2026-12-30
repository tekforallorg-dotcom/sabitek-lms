/**
 * Read every row of a query.
 *
 * Supabase answers at most 1,000 rows to one request and says nothing about
 * the rest, so 400 learners on a 24-lesson course would quietly lose most of
 * their completions, and a course of 1,001 lessons its last lesson. Every list
 * that can grow is read through here.
 *
 * Fast way first: one page with an exact count, then the other pages together,
 * by row number. Rows added or deleted between those requests move the others
 * along, so a row can come twice or not at all. That shows: the different ids
 * read no longer add up to the count. (The last page reaches past the count, so
 * a row pushed off the end shows as well.) Then everything is read again the
 * slow way, one page after another, each starting after the last id seen, which
 * rows coming and going cannot upset.
 *
 * It throws when a page fails or the ids do not move forward: part of a course
 * must never be drawn as a course.
 */

export const PAGE_ROWS = 1000
const AT_ONCE = 8

interface Page<Row> {
  data: Row[] | null
  error: { message: string } | null
  count?: number | null
}

/** The parts of a Supabase query this needs. */
interface Pageable<Row> extends PromiseLike<Page<Row>> {
  order(column: string): Pageable<Row>
  range(from: number, to: number): Pageable<Row>
  gt(column: string, value: unknown): Pageable<Row>
  limit(count: number): Pageable<Row>
}

/**
 * `query` builds the query afresh for each page. It must select `id`, set no
 * order or limit of its own, and pass its argument to `select` as the options:
 * the first page asks for the count with it.
 */
export async function readAll<Row extends { id: string }>(
  query: (options?: { count: 'exact' }) => PromiseLike<Page<Row>>
): Promise<Row[]> {
  // Supabase's builder. Its own type is too deep to be matched by structure, so
  // the signature asks only for the rows, and these four methods are named here.
  const build = query as (options?: { count: 'exact' }) => Pageable<Row>
  const rowsOf = ({ data, error }: Page<Row>): Row[] => {
    if (error) throw new Error(error.message)
    if (!data) throw new Error('A page came back with neither rows nor an error')
    return data
  }

  const first = await build({ count: 'exact' }).order('id').range(0, PAGE_ROWS - 1)
  const rows = rowsOf(first)
  if (typeof first.count !== 'number') throw new Error('A page came back without its count')
  const total = first.count
  // One answer, so its rows and its count are of the same moment.
  if (total === rows.length) return rows
  // The project may be set to answer fewer rows than were asked for.
  const size = rows.length

  if (size > 0) {
    const starts: number[] = []
    for (let from = size; from <= total; from += size) starts.push(from)
    const found = new Map(rows.map((row) => [row.id, row]))
    for (let i = 0; i < starts.length; i += AT_ONCE) {
      const pages = await Promise.all(
        starts.slice(i, i + AT_ONCE).map((from) => build().order('id').range(from, from + size - 1))
      )
      for (const page of pages) for (const row of rowsOf(page)) found.set(row.id, row)
    }
    if (found.size === total) return [...found.values()]
  }

  const steady: Row[] = []
  let after = ''
  for (;;) {
    const query = after ? build().gt('id', after) : build()
    const page = rowsOf(await query.order('id').limit(PAGE_ROWS))
    if (page.length === 0) return steady
    for (const row of page) {
      if (!(row.id > after)) throw new Error('Reading stopped: the ids do not move forward')
      after = row.id
      steady.push(row)
    }
  }
}
