'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useAuth } from '@/hooks/useAuth'
import { supabase } from '@/lib/supabase'
import { shortDate } from '@/lib/instructor-home/dates'
import {
  Bell,
  ChevronDown,
  Medal,
  Megaphone,
  Users,
  GraduationCap,
  Info,
} from 'lucide-react'

type NotificationType =
  | 'badge'
  | 'announcement'
  | 'cohort'
  | 'completion'
  | 'system'

interface Notification {
  id: string
  user_id: string
  type: NotificationType
  title: string
  body: string | null
  href: string | null
  read_at: string | null
  created_at: string
}

const TYPE_META: Record<
  NotificationType,
  { icon: typeof Bell; tile: string; icon_color: string }
> = {
  badge: {
    icon: Medal,
    tile: 'bg-amber-50 border border-amber-100',
    icon_color: 'text-amber-500',
  },
  announcement: {
    icon: Megaphone,
    tile: 'bg-red-50 border border-gray-200',
    icon_color: 'text-red-600',
  },
  cohort: {
    icon: Users,
    tile: 'bg-red-50 border border-gray-200',
    icon_color: 'text-red-600',
  },
  completion: {
    icon: GraduationCap,
    tile: 'bg-green-50 border border-green-100',
    icon_color: 'text-green-500',
  },
  system: {
    icon: Info,
    tile: 'bg-gray-50 border border-gray-100',
    icon_color: 'text-gray-500',
  },
}

const PAGE = 15
const COLUMNS = 'id, user_id, type, title, body, href, read_at, created_at'
const link =
  'min-h-12 text-base font-medium text-red-600 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50 cursor-pointer'

export default function NotificationBell() {
  const { user } = useAuth()
  if (!user) return null
  // Another person starts with an empty bell, and no answer meant for the last one reaches it.
  return <BellOf key={user.id} userId={user.id} />
}

function BellOf({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false)
  /** All of this person's that are not read, shown here or not, as the database counts them. Null when that is not known. */
  const [counted, setCounted] = useState<number | null>(null)
  /** Null until they have been read. They are read when the bell is opened. */
  const [items, setItems] = useState<Notification[] | null>(null)
  const [state, setState] = useState<'reading' | 'ready' | 'failed'>('reading')
  const [older, setOlder] = useState<'none' | 'some' | 'reading' | 'failed'>('none')
  /** The announcement whose text is unfolded. */
  const [reading, setReading] = useState<string | null>(null)
  const container = useRef<HTMLDivElement>(null)
  const bell = useRef<HTMLButtonElement>(null)
  // Goes up with every reading and when this person leaves: an answer to an earlier one is dropped.
  const turn = useRef(0)
  /** Read here before the count came: it was asked for first, and has them in it. */
  const readBefore = useRef(0)
  // One that came after the count is among the ones shown. Never fewer than can be seen.
  const unread = Math.max(counted ?? 0, items?.filter((n) => !n.read_at).length ?? 0)

  useEffect(() => {
    const turns = turn
    let gone = false
    // Only the number, for the bell. The notices wait until somebody wants them.
    supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .is('read_at', null)
      .then(
        ({ count, error }) => {
          if (!gone && !error && count !== null) setCounted(Math.max(0, count - readBefore.current))
        },
        () => {
          // No number, and nothing said: the bell still opens.
        }
      )
    return () => {
      gone = true
      turns.current++
    }
  }, [userId])

  /** The newest, or the ones after `last`. */
  const read = useCallback(
    async (last: Notification | null) => {
      const mine = ++turn.current
      if (last) setOlder('reading')
      else setState('reading')
      let rows: Notification[] | null = null
      try {
        let query = supabase.from('notifications').select(COLUMNS).eq('user_id', userId)
        if (last) {
          query = query.or(`created_at.lt."${last.created_at}",and(created_at.eq."${last.created_at}",id.lt.${last.id})`)
        }
        const { data, error } = await query
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          // One more than is shown, to know whether there are older ones.
          .limit(PAGE + 1)
        // Whoever is signed in by now, only this person's are for this bell.
        if (!error && data) rows = (data as Notification[]).filter((n) => n.user_id === userId)
      } catch {
        // No connection: told apart below.
      }
      if (mine !== turn.current) return
      if (!rows) {
        if (last) return setOlder('failed')
        // A reading of older ones that this one took the place of is not waited for any more.
        setOlder((now) => (now === 'reading' ? 'some' : now))
        return setState('failed')
      }
      const shown = rows.slice(0, PAGE)
      setItems((now) => (last ? [...(now ?? []), ...shown] : shown))
      setOlder(rows.length > PAGE ? 'some' : 'none')
      setState('ready')
    },
    [userId]
  )

  const close = (back: boolean) => {
    setOpen(false)
    setReading(null)
    if (back) bell.current?.focus()
  }

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (!container.current?.contains(e.target as Node)) close(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(true)
    }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  /** Shown as read at once, and as unread again when it could not be written down. */
  const markRead = async (one: Notification | 'all') => {
    const ids = new Set((one === 'all' ? (items ?? []) : [one]).filter((n) => !n.read_at).map((n) => n.id))
    // Of "all", some can be further down than is shown.
    if (ids.size === 0 && (one !== 'all' || unread === 0)) return
    const put = (read_at: string | null) => setItems((now) => now && now.map((n) => (ids.has(n.id) ? { ...n, read_at } : n)))
    const at = new Date().toISOString()
    put(at)
    const [countedThen, readThen] = [counted, readBefore.current]
    if (one === 'all') {
      readBefore.current = Infinity
      setCounted((n) => n && 0)
    } else {
      readBefore.current++
      setCounted((n) => n && n - 1)
    }
    const mine = supabase.from('notifications').update({ read_at: at }).eq('user_id', userId)
    // "All" is the older ones as well, shown or not.
    const { error } = await (one === 'all' ? mine.is('read_at', null) : mine.eq('id', one.id)).then(
      (answer) => answer,
      () => ({ error: true })
    )
    if (error) {
      put(null)
      if (one === 'all') {
        readBefore.current = readThen
        setCounted(countedThen)
      } else {
        readBefore.current--
        setCounted((n) => (n === null ? n : n + 1))
      }
    }
  }

  return (
    <div
      className="relative"
      ref={container}
      onBlur={(e) => {
        // Tabbed past the end of it.
        if (open && e.relatedTarget && !container.current?.contains(e.relatedTarget as Node)) close(false)
      }}
    >
      <button
        ref={bell}
        type="button"
        onClick={() => {
          if (open) return close(false)
          setOpen(true)
          read(null)
        }}
        className="relative -mx-1 flex h-12 w-12 items-center justify-center rounded-full text-gray-500 transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-600 cursor-pointer"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
        aria-controls="notifications"
      >
        <Bell className="h-5 w-5" aria-hidden="true" />
        {unread > 0 && (
          <span
            aria-hidden="true"
            className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-medium tabular-nums text-white"
          >
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        // On a phone across the screen: the bell is not at its edge.
        <section
          id="notifications"
          aria-labelledby="notifications-title"
          className="fixed inset-x-2 top-16 z-50 flex max-h-[80vh] flex-col overflow-hidden rounded-xl border border-gray-200 bg-white sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96"
        >
          <div className="flex min-h-12 shrink-0 items-center justify-between gap-4 border-b border-gray-200 px-4">
            <h2 id="notifications-title" className="text-base font-medium text-gray-900">
              Notifications
            </h2>
            {unread > 0 && items && (
              <button type="button" onClick={() => markRead('all')} className={link}>
                Mark all read
              </button>
            )}
          </div>

          <div className="overflow-y-auto">
            {state === 'failed' && (
              <div role="alert" className="border-b border-gray-200 px-4 pb-1 pt-4 text-base text-gray-900 last:border-0">
                {items ? 'These may be out of date. We could not get the latest.' : 'We could not get your notifications.'}
                <br />
                <button type="button" onClick={() => read(null)} className={link}>
                  Try again
                </button>
              </div>
            )}
            {!items && state === 'reading' && (
              <p role="status" className="px-4 py-6 text-base text-gray-600">
                Getting your notifications...
              </p>
            )}
            {items?.length === 0 && state === 'ready' && (
              <p className="px-4 py-6 text-base text-gray-600">Nothing yet. News about your courses comes here.</p>
            )}
            {items && items.length > 0 && (
              <ul className="divide-y divide-gray-200">
                {items.map((n) => (
                  <li key={n.id}>
                    {n.type === 'announcement' ? (
                      <Announcement
                        notice={n}
                        open={reading === n.id}
                        onToggle={() => {
                          setReading(reading === n.id ? null : n.id)
                          markRead(n)
                        }}
                      />
                    ) : (
                      <Link
                        // A page of ours, or home.
                        href={n.href?.startsWith('/') ? n.href : '/dashboard'}
                        onClick={() => {
                          markRead(n)
                          close(false)
                        }}
                        className={row}
                      >
                        <Notice notice={n} />
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {items && older !== 'none' && (
              <div className="border-t border-gray-200 px-4">
                {older === 'failed' && (
                  <p role="alert" className="pt-3 text-base text-gray-900">
                    We could not get the older ones.
                  </p>
                )}
                <button type="button" disabled={older === 'reading'} onClick={() => read(items[items.length - 1])} className={link}>
                  {older === 'reading' ? 'One moment...' : older === 'failed' ? 'Try again' : 'Show older'}
                </button>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  )
}

const row =
  'flex min-h-12 w-full gap-3 px-4 py-3 text-left text-gray-900 transition-colors hover:bg-gray-50 hover:text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600 cursor-pointer'

/** What a row says. `whole`: nothing of it is cut off. */
function Notice({ notice, whole = false }: { notice: Notification; whole?: boolean }) {
  const { icon: Icon, tile, icon_color } = TYPE_META[notice.type] || TYPE_META.system
  return (
    <>
      <span aria-hidden="true" className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${tile}`}>
        <Icon className={`h-4 w-4 ${icon_color}`} />
      </span>
      <span className="block min-w-0 flex-1">
        <span className={`block break-words text-base ${notice.read_at ? '' : 'font-medium'} ${whole ? '' : 'line-clamp-2'}`}>
          {!notice.read_at && (
            <>
              <span aria-hidden="true" className="mr-2 inline-block h-2 w-2 rounded-full bg-red-600 align-middle" />
              <span className="sr-only">Not read: </span>
            </>
          )}
          {notice.title}
        </span>
        {notice.body && !whole && <span className="mt-1 line-clamp-2 break-words text-sm text-gray-600">{notice.body}</span>}
        <span className="mt-1 block text-sm text-gray-600">
          <time dateTime={notice.created_at}>{shortDate(notice.created_at)}</time>
        </span>
      </span>
    </>
  )
}

/** An instructor's message, read here: somebody without an email address has it nowhere else. Plain text, as it was written. */
function Announcement({ notice, open, onToggle }: { notice: Notification; open: boolean; onToggle: () => void }) {
  return (
    <>
      <button type="button" aria-expanded={open} aria-controls={`notice-${notice.id}`} onClick={onToggle} className={row}>
        <Notice notice={notice} whole={open} />
        <ChevronDown aria-hidden="true" className={`mt-1 h-5 w-5 shrink-0 text-gray-500 ${open ? 'rotate-180' : ''}`} />
      </button>
      <div id={`notice-${notice.id}`} hidden={!open} className="whitespace-pre-wrap break-words px-4 pb-5 pl-16 text-base text-gray-900">
        {open && notice.body}
      </div>
    </>
  )
}
