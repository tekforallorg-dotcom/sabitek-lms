import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderPage, type Drawn } from './render-page'

/** The bell as it is drawn, with a database that answers when the test lets it. */
interface Notice { id: string; user_id: string; type: string; title: string; body: string | null; href: string | null; read_at: string | null; created_at: string }
interface Asked {
  kind: 'read' | 'write' | 'count'
  columns: string
  filters: string[]
  limit: number | null
  answer: (data: unknown) => void
  fail: () => void
  lose: () => void
}
const tab = vi.hoisted(() => {
  const heard: Record<string, ((e: unknown) => void)[]> = {}
  Object.assign(globalThis, {
    document: {
      addEventListener: (name: string, listener: (e: unknown) => void) => (heard[name] ??= []).push(listener),
      removeEventListener: (name: string, listener: (e: unknown) => void) => void (heard[name] = (heard[name] ?? []).filter((one) => one !== listener)),
    },
  })
  return { who: null as null | { id: string }, listeners: new Set<() => void>(), asked: [] as Asked[], heard }
})
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => {
      const asked: Asked = { kind: 'read', columns: '', filters: [], limit: null, answer: () => {}, fail: () => {}, lose: () => {} }
      const query: Record<string, unknown> = {
        select: (columns: string, options?: { count?: string; head?: boolean }) => ((asked.columns = columns), options?.count === 'exact' && options.head && (asked.kind = 'count'), query),
        update: (row: unknown) => ((asked.kind = 'write'), (asked.columns = JSON.stringify(row)), query),
        limit: (n: number) => ((asked.limit = n), query),
        order: () => query,
        then: (...then: [(a: unknown) => unknown, (e: unknown) => unknown]) => {
          tab.asked.push(asked)
          return new Promise((resolve, reject) => {
            asked.answer = (data) => resolve(asked.kind === 'count' ? { data: null, count: data, error: null } : { data, count: null, error: null })
            asked.fail = () => resolve({ data: null, count: null, error: { message: 'timeout' } })
            asked.lose = () => reject(new TypeError('no connection'))
          }).then(...then)
        },
      }
      for (const name of ['eq', 'is', 'or']) query[name] = (...about: unknown[]) => (asked.filters.push([name, ...about].map(String).join(' ')), query)
      return query
    },
  },
}))
vi.mock('@/hooks/useAuth', async () => {
  const { useSyncExternalStore } = await import('react')
  const follow = (listener: () => void) => (tab.listeners.add(listener), () => void tab.listeners.delete(listener))
  return { useAuth: () => ({ user: useSyncExternalStore(follow, () => tab.who) }) }
})
vi.mock('next/link', () => ({ default: 'a' }))

import NotificationBell from '@/components/layout/NotificationBell'

const signIn = (id: string | null) => {
  tab.who = id ? { id } : null
  tab.listeners.forEach((listener) => listener())
}
const LONG = `Dear all,\n\nWe meet on Monday at 10.\n${'Bring your notes. '.repeat(40)}\n<b>Not bold</b> & the end.`
const notice = (n: number, over: Partial<Notice> = {}): Notice => ({
  id: `n${n}`, user_id: 'amina', type: 'announcement', title: `Announcement: Course ${n}`, body: LONG, href: '/dashboard', read_at: '2026-12-01T00:00:00Z',
  created_at: new Date(Date.parse('2026-12-20T10:00:00Z') - n * 3_600_000).toISOString(), ...over,
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 15))
let page: ReturnType<typeof renderPage>
const text = () => page.text()
const shows = (...parts: string[]) => vi.waitFor(() => { for (const part of parts) expect(text()).toContain(part) })
const next = async (): Promise<Asked> => {
  await vi.waitFor(() => expect(tab.asked.length).toBeGreaterThan(0))
  return tab.asked.shift()!
}
const bell = () => page.all().find((n) => String(n.props['aria-label']).startsWith('Notifications'))!
const rowOf = (words: string): Drawn => page.all().find((n) => (n.type === 'button' || n.type === 'a') && page.textOf(n).includes(words))!
const click = (one: Drawn) => one.props.onClick!()
const openWith = async (notices: Notice[], unread = notices.filter((n) => !n.read_at).length) => {
  signIn('amina')
  page = renderPage(createElement(NotificationBell))
  ;(await next()).answer(unread)
  click(bell())
  ;(await next()).answer(notices)
  await settle()
}

beforeEach(() => void (tab.asked = []))
afterEach(() => {
  page.close()
  signIn(null)
})

describe('an instructor’s message', () => {
  it('opens in the list: all of it, as plain text with its line breaks, where it is from and when', async () => {
    await openWith([notice(1, { read_at: null })])
    const row = rowOf('Course 1')
    expect([row.type, row.props['aria-expanded']]).toEqual(['button', false])
    click(row)
    await settle()
    expect(rowOf('Course 1').props['aria-expanded']).toBe(true)
    const body = page.all().find((n) => n.props.id === rowOf('Course 1').props['aria-controls'])!
    expect(page.textOf(body)).toBe(LONG)
    expect(String(body.props.className)).toContain('whitespace-pre-wrap')
    expect(page.all().some((n) => n.type === 'b' || 'dangerouslySetInnerHTML' in n.props)).toBe(false)
    expect(page.all().find((n) => n.type === 'time')!.props.dateTime).toBe(notice(1).created_at)
  })

  it('is marked as read when it is opened, and as not read again when that could not be kept', async () => {
    await openWith([notice(1, { read_at: null }), notice(2, { read_at: null })])
    expect(bell().props['aria-label']).toBe('Notifications, 2 unread')
    expect(tab.asked).toEqual([])
    click(rowOf('Course 1'))
    const write = await next()
    expect([write.kind, write.filters]).toEqual(['write', ['eq user_id amina', 'eq id n1']])
    await settle()
    expect(bell().props['aria-label']).toBe('Notifications, 1 unread')
    write.fail()
    await settle()
    expect(bell().props['aria-label']).toBe('Notifications, 2 unread')
  })

  it('goes with all the others by "Mark all read", the ones further down as well', async () => {
    await openWith([notice(1, { read_at: null }), notice(2, { read_at: null })])
    page.press('Mark all read')
    expect((await next()).filters).toEqual(['eq user_id amina', 'is read_at null'])
    await settle()
    expect(bell().props['aria-label']).toBe('Notifications')
  })

  it('leaves the other notices as links', async () => {
    await openWith([notice(1, { type: 'system', title: 'Your course was published', href: '/instructor/courses' }), notice(2, { type: 'system', title: 'Odd', href: 'javascript:alert(1)' })])
    expect([rowOf('published').type, rowOf('published').props.href]).toEqual(['a', '/instructor/courses'])
    expect(rowOf('Odd').props.href).toBe('/dashboard')
  })
})

describe('the number on the bell, with 20 that are not read', () => {
  const all = Array.from({ length: 20 }, (_, i) => notice(i, { read_at: null }))
  const says = () => [bell().props['aria-label'], page.textOf(bell())]
  const older = async () => {
    page.press('Show older')
    ;(await next()).answer(all.slice(15))
    await shows('Course 19')
  }

  it('counts all of them, and goes down by one for each that is read, older ones too', async () => {
    await openWith(all.slice(0, 16), 20)
    expect(says()).toEqual(['Notifications, 20 unread', '9+'])
    await older()
    expect(says()).toEqual(['Notifications, 20 unread', '9+'])
    for (const [read, left] of [[19, 19], [0, 18], [17, 17]]) {
      click(rowOf(`Course ${read}`))
      ;(await next()).answer(null)
      await settle()
      expect(says()).toEqual([`Notifications, ${left} unread`, '9+'])
    }
    // Opened once more: nothing is counted, or taken off, twice.
    click(bell())
    await settle()
    click(bell())
    ;(await next()).answer(all.slice(0, 16).map((n) => (n.id === 'n0' ? { ...n, read_at: 'now' } : n)))
    await settle()
    expect(says()[0]).toBe('Notifications, 17 unread')
  })

  it('is gone after "Mark all read", also for those not shown, and back when that failed', async () => {
    await openWith(all.slice(0, 16), 20)
    page.press('Mark all read')
    const write = await next()
    expect(write.filters).toEqual(['eq user_id amina', 'is read_at null'])
    await settle()
    expect(says()).toEqual(['Notifications', ''])
    write.fail()
    await settle()
    expect(says()).toEqual(['Notifications, 20 unread', '9+'])
  })

  it('can mark as read the ones further down when all that are shown are read', async () => {
    await openWith([...all.slice(0, 15).map((n) => ({ ...n, read_at: 'now' })), all[15]], 5)
    expect(says()).toEqual(['Notifications, 5 unread', '5'])
    page.press('Mark all read')
    expect((await next()).filters).toEqual(['eq user_id amina', 'is read_at null'])
    await settle()
    expect(says()).toEqual(['Notifications', ''])
  })

  it('is right when the count comes after one has been read, and is at least what can be seen without it', async () => {
    signIn('amina')
    page = renderPage(createElement(NotificationBell))
    const count = await next()
    click(bell())
    ;(await next()).answer(all.slice(0, 16))
    await settle()
    expect(says()[0]).toBe('Notifications, 15 unread')
    click(rowOf('Course 3'))
    ;(await next()).answer(null)
    await settle()
    expect(says()[0]).toBe('Notifications, 14 unread')
    count.answer(20)
    await settle()
    expect(says()[0]).toBe('Notifications, 19 unread')
  })

  it('stays gone when the count comes after "Mark all read"', async () => {
    signIn('amina')
    page = renderPage(createElement(NotificationBell))
    const count = await next()
    click(bell())
    ;(await next()).answer(all.slice(0, 16))
    await settle()
    page.press('Mark all read')
    ;(await next()).answer(null)
    count.answer(20)
    await settle()
    expect(says()).toEqual(['Notifications', ''])
  })
})

describe('what it asks for', () => {
  it('asks for one small thing before it is opened, and for no text', async () => {
    signIn('amina')
    page = renderPage(createElement(NotificationBell))
    await settle()
    expect(tab.asked).toHaveLength(1)
    // A count, and not one row.
    expect([tab.asked[0].kind, tab.asked[0].filters]).toEqual(['count', ['eq user_id amina', 'is read_at null']])
  })

  it('shows older ones, after the last that is shown, until there are no more', async () => {
    const all = Array.from({ length: 20 }, (_, i) => notice(i))
    await openWith(all.slice(0, 16))
    await shows('Course 14', 'Show older')
    expect(text()).not.toContain('Course 15')
    page.press('Show older')
    const asked = await next()
    expect(asked.filters).toContain(`or created_at.lt."${all[14].created_at}",and(created_at.eq."${all[14].created_at}",id.lt.n14)`)
    asked.lose()
    await shows('We could not get the older ones.', 'Course 14')
    page.press('Try again')
    ;(await next()).answer(all.slice(15))
    await shows('Course 19', 'Course 0')
    expect(text()).not.toContain('Show older')
  })
})

describe('when they cannot be read', () => {
  it('says so, and never "Nothing yet"; "Try again" gets them', async () => {
    for (const how of ['fail', 'lose'] as const) {
      signIn('amina')
      page = renderPage(createElement(NotificationBell))
      ;(await next())[how]()
      click(bell())
      await shows('Getting your notifications...')
      ;(await next())[how]()
      await shows('We could not get your notifications.')
      expect(text()).not.toContain('Nothing yet')
      page.press('Try again')
      ;(await next()).answer([])
      await shows('Nothing yet')
      page.close()
    }
  })

  it('keeps the ones it has, and says they may be old', async () => {
    await openWith([notice(1)])
    click(bell())
    await settle()
    click(bell())
    ;(await next()).fail()
    await shows('These may be out of date.', 'Course 1')
  })
})

describe('on a shared computer', () => {
  it('nothing of the last person is there when somebody else signs in, open or not', async () => {
    await openWith([notice(1, { title: 'Announcement: Secret', body: 'For Amina', read_at: null })])
    click(rowOf('Secret'))
    await shows('For Amina')
    tab.asked = []
    signIn('bola')
    await settle()
    expect(text()).not.toMatch(/Secret|Amina/)
    expect([bell().props['aria-label'], bell().props['aria-expanded']]).toEqual(['Notifications', false])
  })

  it('no answer meant for the last person is shown to the next, however late', async () => {
    await openWith(Array.from({ length: 16 }, (_, i) => notice(i, { title: `Announcement: Secret ${i}` })))
    page.press('Show older')
    const hers = await next()
    signIn('bola')
    const his = await next()
    expect([his.kind, his.filters]).toEqual(['count', ['eq user_id bola', 'is read_at null']])
    click(bell())
    const list = await next()
    hers.answer([notice(20, { title: 'Announcement: Secret 20', read_at: null })])
    await settle()
    expect(text()).not.toContain('Secret')
    // Nor one that the database sends to the wrong one.
    list.answer([notice(21, { title: 'Announcement: Secret 21', read_at: null }), notice(22, { user_id: 'bola', title: 'Announcement: His own' })])
    await shows('His own')
    expect(text()).not.toContain('Secret')
    expect(bell().props['aria-label']).toBe('Notifications')
  })
})

describe('with the keyboard', () => {
  it('closes with Escape, and the focus goes back to the bell', async () => {
    await openWith([notice(1)])
    const focused = vi.fn()
    bell().focus = focused
    tab.heard.keydown.forEach((listener) => listener({ key: 'Escape' }))
    await settle()
    expect(text()).not.toContain('Course 1')
    expect(focused).toHaveBeenCalled()
  })
})
