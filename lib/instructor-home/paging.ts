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
 * along, so a row can come twice or not at all. That shows: a page counts a
 * different number of rows than the first one did, or the different ids read do
 * not add up to it. Then everything is read again the slow way, one page after
 * another, each starting after the last id seen, which rows coming and going
 * cannot upset.
 *
 * It throws when a page fails or the ids do not move forward: part of a course
 * must never be drawn as a course.
 */

export const PAGE_ROWS = 1000
const AT_ONCE = 8
/** What the database answers when a page starts past the last row. */
const PAST_THE_END = 'PGRST103'

interface Page<Row> {
  data: Row[] | null
  error: { message: string; code?: string } | null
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
 * the pages read by row number ask for the count with it.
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
    let steady = true
    for (let i = 0; steady && i < starts.length; i += AT_ONCE) {
      const pages = await Promise.all(
        starts.slice(i, i + AT_ONCE).map((from) => build({ count: 'exact' }).order('id').range(from, from + size - 1))
      )
      for (const page of pages) {
        if (page.error?.code === PAST_THE_END) {
          steady = false
          continue
        }
        for (const row of rowsOf(page)) found.set(row.id, row)
        // The pages may each see another moment: one row more or less in any of
        // them, and the ids alone could add up with one of ours missing.
        if (page.count !== total) steady = false
      }
    }
    if (steady && found.size === total) return [...found.values()]
  }

  const all: Row[] = []
  let after = ''
  for (;;) {
    const query = after ? build().gt('id', after) : build()
    const page = rowsOf(await query.order('id').limit(PAGE_ROWS))
    if (page.length === 0) return all
    for (const row of page) {
      if (!(row.id > after)) throw new Error('Reading stopped: the ids do not move forward')
      after = row.id
      all.push(row)
    }
  }
}
