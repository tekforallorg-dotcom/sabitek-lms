'use client'
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useNotifications, type NotificationType } from '@/hooks/useNotifications'
import {
  Bell,
  Medal,
  Megaphone,
  Users,
  GraduationCap,
  Info,
} from 'lucide-react'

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

function relativeTime(iso: string): string {
  const then = new Date(iso)
  const now = new Date()
  const sameDay =
    then.getFullYear() === now.getFullYear() &&
    then.getMonth() === now.getMonth() &&
    then.getDate() === now.getDate()
  if (sameDay) return 'today'
  return then.toLocaleDateString()
}

export default function NotificationBell() {
  const [open, setOpen] = useState(false)
  const { user, items, unread, markAllRead, markOneRead } = useNotifications(open)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [open])

  if (!user) return null

  return (
    <div className="relative" ref={containerRef}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="relative p-2 rounded-full text-gray-500 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
        aria-label="Notifications"
      >
        <Bell className="w-5 h-5" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-xs font-medium flex items-center justify-center tabular-nums">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 z-50 bg-white rounded-xl border border-gray-200 overflow-hidden">
          <span
            className="absolute top-0 inset-x-8 h-px bg-gray-200"
            aria-hidden="true"
          />

          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
            <span className="font-medium text-sm text-gray-900">Notifications</span>
            {unread > 0 && (
              <button
                onClick={markAllRead}
                className="text-xs text-red-600 font-medium hover:text-red-700 transition-colors cursor-pointer"
              >
                Mark all read
              </button>
            )}
          </div>

          {items.length === 0 ? (
            <div className="flex flex-col items-center text-center px-6 py-10">
              <div className="w-12 h-12 rounded-full bg-red-50 border border-gray-200 flex items-center justify-center mb-3">
                <Bell className="w-6 h-6 text-red-200" />
              </div>
              <p className="text-sm text-gray-500">Nothing yet</p>
              <p className="text-xs text-gray-400 mt-1">
                Badges, announcements and cohort updates land here.
              </p>
            </div>
          ) : (
            <div className="max-h-96 overflow-y-auto">
              {items.map((n) => {
                const meta = TYPE_META[n.type] || TYPE_META.system
                const Icon = meta.icon
                const isUnread = !n.read_at
                return (
                  <Link
                    key={n.id}
                    href={n.href || '/dashboard'}
                    onClick={() => {
                      if (isUnread) markOneRead(n.id)
                      setOpen(false)
                    }}
                    className={`flex gap-3 px-4 py-3 border-b border-gray-200 last:border-0 hover:bg-gray-50 transition-colors ${
                      isUnread ? 'bg-gray-50' : ''
                    }`}
                  >
                    <div
                      className={`shrink-0 w-8 h-8 rounded-xl flex items-center justify-center ${meta.tile}`}
                    >
                      <Icon className={`w-4 h-4 ${meta.icon_color}`} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {isUnread && (
                          <span className="shrink-0 w-1.5 h-1.5 rounded-full bg-red-500" aria-hidden="true" />
                        )}
                        <p
                          className={`text-sm font-medium truncate ${
                            isUnread ? 'text-gray-900' : 'text-gray-500'
                          }`}
                        >
                          {n.title}
                        </p>
                      </div>
                      {n.body && (
                        <p className="text-xs text-gray-400 line-clamp-2 mt-1">
                          {n.body}
                        </p>
                      )}
                      <p className="text-xs text-gray-400 mt-1 tabular-nums">
                        {relativeTime(n.created_at)}
                      </p>
                    </div>
                  </Link>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
