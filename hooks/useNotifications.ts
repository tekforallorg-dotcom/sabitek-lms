'use client'
import { useCallback, useEffect, useState } from 'react'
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

/**
 * The signed-in person's latest notifications. Read once on arrival and again
 * each time the list is opened. Shared by the header bell and the shell's.
 */
export function useNotifications(open: boolean) {
  const { user } = useAuth()
  const [items, setItems] = useState<Notification[]>([])
  const [failed, setFailed] = useState(false)

  const refresh = useCallback(async () => {
    if (!user) return
    try {
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(15)
      setItems(error ? [] : (data as Notification[]) || [])
      setFailed(!!error)
    } catch {
      setItems([])
      setFailed(true)
    }
  }, [user])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the reply arrives
    refresh()
  }, [refresh])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the reply arrives
    if (open) refresh()
  }, [open, refresh])

  const markAllRead = async () => {
    try {
      await supabase.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null)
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

  return { user, items, failed, unread: items.filter((n) => !n.read_at).length, markAllRead, markOneRead }
}
