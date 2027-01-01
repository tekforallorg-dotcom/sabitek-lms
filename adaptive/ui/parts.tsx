import Link from 'next/link'
import type { ReactNode } from 'react'

/** The few pieces every block is made of. A block that needs another look adds it here, for all of them. */

export const mainButton =
  'inline-flex min-h-12 items-center justify-center rounded-full bg-red-600 px-6 text-base font-medium text-white transition-colors hover:bg-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50 cursor-pointer'
export const plainLink =
  'inline-flex min-h-11 items-center text-base font-medium text-red-600 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 cursor-pointer'

/** A heading with its last word in the brand's italic. */
export function Title({ children, id, as: Tag = 'h2', size = 'text-2xl sm:text-3xl' }: { children: string; id?: string; as?: 'h1' | 'h2'; size?: string }) {
  const at = children.lastIndexOf(' ') + 1
  return (
    <Tag id={id} className={`font-medium tracking-tight text-gray-900 ${size}`}>
      {children.slice(0, at)}
      <span className="font-serif italic text-red-600">{children.slice(at)}</span>
    </Tag>
  )
}

/** A block: its heading, and one white card. */
export function Block({ id, title, children, link }: { id: string; title: string; children: ReactNode; link?: { href: string; label: string } }) {
  return (
    <section aria-labelledby={`block-${id}`} className="flex h-full min-w-0 flex-col">
      <div className="mb-2 flex min-h-12 flex-wrap items-center justify-between gap-x-6">
        <Title id={`block-${id}`}>{title}</Title>
        {link && <Link href={link.href} className={plainLink}>{link.label}</Link>}
      </div>
      <div className="flex-1 rounded-xl border border-gray-200 bg-white">{children}</div>
    </section>
  )
}

export const Empty = ({ children }: { children: ReactNode }) => <div className="px-5 py-6 text-base text-gray-600 sm:px-8">{children}</div>

const MOST = 40
const ACROSS = 20

/**
 * One small square for each person, red for those who did it. With more than
 * forty people a square is a share of them, and the sentence beside it has the
 * figures. Somebody who cannot see it hears the sentence.
 */
export function Squares({ of, done, says, later = false }: { of: number; done: number; says: string; later?: boolean }) {
  const shown = Math.min(of, MOST)
  const red = of > MOST ? Math.min(shown, done > 0 ? Math.max(1, Math.round((done / of) * shown)) : 0) : done
  if (shown === 0) return null
  return (
    <div role="img" aria-label={says} className="grid w-full max-w-sm gap-1" style={{ gridTemplateColumns: `repeat(${ACROSS}, minmax(0, 1fr))` }}>
      {Array.from({ length: shown }, (_, i) => (
        <span key={i} className={`aspect-square rounded ${later ? 'border border-gray-400' : i < red ? 'bg-red-600' : 'bg-gray-200'}`} />
      ))}
    </div>
  )
}

/** "15 March", with the year when it is not this one. */
export function dayOf(iso: string, now = new Date()): string {
  const date = new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso)
  const year = date.getUTCFullYear() !== now.getUTCFullYear()
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(year ? { year: 'numeric' } : {}), timeZone: 'Africa/Lagos' })
}

/** "today", "yesterday", "on Monday" within a week, then "on 15 March". */
export function when(iso: string, now = new Date()): string {
  const day = (date: Date) => Math.floor((date.getTime() + 3_600_000) / 86_400_000)
  const ago = day(now) - day(new Date(iso))
  if (ago <= 0) return 'today'
  if (ago === 1) return 'yesterday'
  return `on ${ago < 7 ? new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'Africa/Lagos' }) : dayOf(iso, now)}`
}
