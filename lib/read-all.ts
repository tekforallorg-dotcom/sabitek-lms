/** Rows asked for at a time. The database may hand back fewer. */
export const PAGE_SIZE = 1000

/** How many ids go into one `in (...)` filter: they travel in the address, which has a length limit. */
export const ID_BATCH = 100

/** Batches asked for at the same moment. */
const BATCHES_AT_ONCE = 5

/** Sorts before every id the database makes. */
const BEFORE_FIRST = '00000000-0000-0000-0000-000000000000'

interface PageAnswer<Row> {
  data: Row[] | null
  error: { message: string } | null
}

/** The parts of a Supabase query the paging needs. */
interface Pageable {
  gt(column: string, value: unknown): this
  order(column: string): this
  limit(count: number): this
}

/**
 * Every row of a query, however many there are.
 *
 * One request returns at most 1000 rows (or fewer, if the project says so),
 * without saying that it stopped there, so a figure counted from the rows
 * quietly stays at that number. A failed query hands back no rows, which
 * counts as 0. Here the rest is asked for, and a failure is thrown, so a
 * figure is either right or not shown.
 *
 * Each page starts after the last id seen, not at a row number, so rows added
 * or deleted meanwhile never make another row count twice or go missing. Only
 * an empty page ends it. Rows added during the read may or may not be in it, so
 * a figure read while people are enrolling can be off by those who enrolled then.
 * `query` is called once per page, must select `id` (a uuid) and must not set
 * its own order or limit.
 */
export async function readAll<Row extends { id: string }>(
  query: () => Pageable & PromiseLike<PageAnswer<Row>>
): Promise<Row[]> {
  const rows: Row[] = []
  let after = BEFORE_FIRST
  for (;;) {
    const { data, error } = await query().gt('id', after).order('id').limit(PAGE_SIZE)
    if (error) throw new Error(error.message)
    if (!data) throw new Error('Query returned neither rows nor an error')
    if (data.length === 0) return rows
    const last = data[data.length - 1].id
    if (!(last > after)) throw new Error('Reading stopped: a page did not move past the one before it')
    for (const row of data) rows.push(row)
    after = last
  }
}

/** The list without repeats, cut into batches that fit in one filter. */
export function inBatches(ids: string[]): string[][] {
  const unique = [...new Set(ids)]
  const batches: string[][] = []
  for (let i = 0; i < unique.length; i += ID_BATCH) batches.push(unique.slice(i, i + ID_BATCH))
  return batches
}

/** Every row for a list of ids of any length. No ids, no request. */
export async function readAllIn<Row extends { id: string }>(
  ids: string[],
  query: (batch: string[]) => Pageable & PromiseLike<PageAnswer<Row>>
): Promise<Row[]> {
  const batches = inBatches(ids)
  const rows: Row[] = []
  for (let i = 0; i < batches.length; i += BATCHES_AT_ONCE) {
    const answers = await Promise.all(
      batches.slice(i, i + BATCHES_AT_ONCE).map((batch) => readAll(() => query(batch)))
    )
    for (const answer of answers) for (const row of answer) rows.push(row)
  }
  return rows
}

/**
 * A list that is short by its nature (one person's enrolments, the courses of a
 * programme): one request, and proof that it is all of it. The query asks for
 * `count: 'exact'`, so the database says how many rows there are beside those it
 * sent, whatever limit it was set to. Fewer sent than there are is a failed
 * read, and so is not being told.
 */
export function allOf<Row>(answer: { data: Row[] | null; count: number | null; error: { message: string } | null }): Row[] {
  if (answer.error || !answer.data) throw new Error(answer.error?.message ?? 'Query returned neither rows nor an error')
  if (answer.count === null || answer.data.length < answer.count) throw new Error(`Only ${answer.data.length} of ${answer.count ?? 'an unknown number of'} rows came`)
  return answer.data
}
/** The same for a list inside a row: `rows:table(...)` beside `all_rows:table(count)`. */
export const allInside = <Row>(rows: Row[], all: { count: number }[]): Row[] => allOf({ data: rows, count: all[0]?.count ?? null, error: null })

/** The number from a count query. Throws when the query failed. */
export function readCount(answer: { count: number | null; error: { message: string } | null }): number {
  if (answer.error || answer.count === null) {
    throw new Error(answer.error?.message || 'Count query returned no count')
  }
  return answer.count
}
