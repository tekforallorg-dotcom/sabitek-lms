/**
 * How the admin pages work out a figure. Pure helpers, no database access.
 * A figure that cannot be worked out is null, and the page shows a dash.
 */

/** `part` as a whole-number percentage of `whole`, or null when there is no whole. */
export function percentOf(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 100) : null
}

/**
 * How much a running total grew over a period, given the total now and the
 * number added in that period. Null when it started from nothing: there is no
 * percentage for that.
 */
export function growthPercent(totalNow: number, added: number): number | null {
  return percentOf(added, totalNow - added)
}

const dayOf = (value: string | Date) => new Date(value).toISOString().split('T')[0]

/**
 * How many of these moments fall on each day (UTC) from `start` to `end`. Days
 * with none are listed as 0: a chart that skips them draws a line across the
 * gap, as if something had happened there.
 */
export function countPerDay(
  moments: (string | null)[],
  start: Date,
  end: Date
): { date: string; count: number }[] {
  const counts = new Map<string, number>()
  const day = new Date(`${dayOf(start)}T00:00:00.000Z`)
  for (; day <= end; day.setUTCDate(day.getUTCDate() + 1)) counts.set(dayOf(day), 0)
  for (const moment of moments) {
    if (!moment) continue
    const date = dayOf(moment)
    const count = counts.get(date)
    if (count !== undefined) counts.set(date, count + 1)
  }
  return [...counts].map(([date, count]) => ({ date, count }))
}
