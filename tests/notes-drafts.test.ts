// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Notes kept on the computer, with several tabs open on the same lesson. */

/** The browser's locks, shared by every tab; a lock goes when its tab does. */
let held: { name: string; tab: object }[]
const old = { id: 1, content: 'one\ntwo', updated_at: 'v1' }

beforeEach(() => {
  held = []
  localStorage.clear()
  sessionStorage.clear()
})

/** `remembers`: the tab's own storage, which a reload keeps and a duplicate copies. */
async function openTab({ remembers = {} as Record<string, string>, locks = true } = {}) {
  const tab = {}
  const enter = () => {
    sessionStorage.clear()
    for (const [key, value] of Object.entries(remembers)) sessionStorage.setItem(key, value)
    vi.stubGlobal('navigator', {
      locks: locks
        ? {
            request: async (name: string, _: unknown, got: (lock: object | null) => unknown) => {
              if (held.some((lock) => lock.name === name)) return got(null)
              held.push({ name, tab })
              return got({ name })
            },
            query: async () => ({ held: [...held] }),
          }
        : undefined,
    })
  }
  vi.resetModules()
  const { openNotesDrafts } = await import('@/lib/lessons/drafts')
  return {
    open: async (pupil = 'ada', lesson = 'l1') => {
      enter()
      const drafts = await openNotesDrafts(pupil, lesson)
      remembers = { ...sessionStorage }
      return drafts
    },
    close: () => {
      held = held.filter((lock) => lock.tab !== tab)
      return remembers
    },
  }
}
const inStorage = () => Object.keys(localStorage)

describe('notes kept on this computer', () => {
  it('say what they were written from, after a reload too', async () => {
    const tab = await openTab()
    ;(await tab.open()).keep({ text: 'one', seen: old })
    const again = await (await openTab({ remembers: tab.close() })).open()
    expect(again.found).toEqual({ text: 'one', seen: old })
    again.keep(null)
    expect(inStorage()).toEqual([])
  })

  it('two tabs each get their own back, whoever typed last', async () => {
    const [a, b] = [await openTab(), await openTab()]
    ;(await a.open()).keep({ text: 'from a', seen: null })
    ;(await b.open()).keep({ text: 'from b', seen: null })
    expect((await (await openTab({ remembers: a.close() })).open()).found?.text).toBe('from a')
    expect((await (await openTab({ remembers: b.close() })).open()).found?.text).toBe('from b')
  })

  it('a new tab, or one that wrote nothing, is not given what another is still writing', async () => {
    const [a, b] = [await openTab(), await openTab()]
    ;(await a.open()).keep({ text: 'from a', seen: null })
    expect((await b.open()).found).toBeNull()
    expect((await (await openTab()).open()).found).toBeNull()
  })

  it('what a closed tab left is taken over by the next one, once', async () => {
    const a = await openTab()
    ;(await a.open()).keep({ text: 'from a', seen: old })
    a.close()
    const next = await openTab()
    expect((await next.open()).found).toEqual({ text: 'from a', seen: old })
    expect((await (await openTab()).open()).found).toBeNull()
    expect(inStorage()).toHaveLength(1)
  })

  it('a duplicated tab writes beside the one it came from', async () => {
    const a = await openTab()
    const first = await a.open()
    first.keep({ text: 'from a', seen: null })
    const copy = await (await openTab({ remembers: { ...sessionStorage } })).open()
    expect(copy.found).toBeNull()
    copy.keep({ text: 'from the copy', seen: null })
    expect(first.read()?.text).toBe('from a')
  })

  it('belong to one pupil and one lesson; what was kept the old way is still found', async () => {
    localStorage.setItem('sabitek:notes:ada:l1', JSON.stringify('kept before'))
    const tab = await openTab()
    expect((await tab.open('bola')).found).toBeNull()
    expect((await tab.open('ada', 'l2')).found).toBeNull()
    expect((await tab.open()).found).toEqual({ text: 'kept before', seen: null })
  })

  it('work in a browser without locks', async () => {
    const a = await openTab({ locks: false })
    ;(await a.open()).keep({ text: 'from a', seen: null })
    expect((await (await openTab({ remembers: a.close(), locks: false })).open()).found?.text).toBe('from a')
    expect((await (await openTab({ locks: false })).open()).found?.text).toBe('from a')
  })
})
