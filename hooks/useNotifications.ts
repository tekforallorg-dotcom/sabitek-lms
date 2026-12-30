'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '@/hooks/useAuth'
import { supabase } from '@/lib/supabase'

export type NotificationType = 'badge' | 'announcement' | 'cohort' | 'completion' | 'system'

export interface Notification {
  id: string
  user_id: string
  type: NotificationType
  title: string
  body: string | null
  href: string | null
  read_at: string | null
  created_at: string
}

interface Loaded {
  /** Whose notifications these are. */
  userId: string
  items: Notification[]
  failed: boolean
}

/** The notifications to show for the person signed in now: theirs, or none yet. */
export function notificationsFor(loaded: Loaded | null, userId: string | undefined): Omit<Loaded, 'userId'> {
  return loaded && loaded.userId === userId ? loaded : { items: [], failed: false }
}

/**
 * The signed-in person's latest notifications. Read once on arrival and again
 * each time the list is opened. Shared by the header bell and the shell's.
 *
 * What was read is kept with the id of the person it was read for, and is
 * shown to nobody else: on a shared computer the bell never shows the last
 * person's list, and an answer that arrives after they have left is dropped.
 */
export function useNotifications(open: boolean) {
  const { user } = useAuth()
  const userId = user?.id
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const latest = useRef(0)

  const refresh = useCallback(async () => {
    const mine = ++latest.current
    if (!userId) return
    let items: Notification[] | null = null
    try {
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(15)
      if (!error) items = (data as Notification[]) || []
    } catch {
      // Left as null: not read.
    }
    if (mine === latest.current) setLoaded({ userId, items: items ?? [], failed: !items })
  }, [userId])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    if (open) refresh()
  }, [open, refresh])

  const markAllRead = async () => {
    if (!userId) return
    try {
      await supabase
        .from('notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('user_id', userId)
        .is('read_at', null)
      refresh()
    } catch {
      // The list stays as it is and can be marked again.
    }
  }

  const markOneRead = async (id: string) => {
    try {
      await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id)
    } catch {
      // As above.
    }
  }

  const { items, failed } = notificationsFor(loaded, userId)
  return { user, items, failed, unread: items.filter((n) => !n.read_at).length, markAllRead, markOneRead }
}
