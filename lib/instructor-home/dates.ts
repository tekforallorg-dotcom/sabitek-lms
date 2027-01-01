/** Dates as the instructor's pages write them: "Today", "Yesterday", "17 Oct", "17 Oct 2025". */

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

export function shortDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return plainDate(iso, now)
}

export function plainDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  })
}

/** "today", "yesterday" or "on 17 Oct", for the middle of a sentence. */
export function onDate(iso: string, now: Date = new Date()): string {
  const date = shortDate(iso, now)
  return date === 'Today' || date === 'Yesterday' ? date.toLowerCase() : `on ${date}`
}
