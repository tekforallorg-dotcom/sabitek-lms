import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Device } from '@/components/course-builder/device'
import { adopt, itemsWithDrafts, rehome, Work, type Place } from '@/components/course-builder/work'

/**
 * What happens to typed text, whatever happens around it. First a few stories
 * by hand, then thousands of random ones: type, erase, replace, undo, save, a slow answer, a lost
 * one, leave, come back, another tab, an upload, a draft brought back, a tab
 * closed. After every step two things must be true: nothing typed is gone from
 * the pages, the device and the course together, and nothing is there twice.
 */
vi.spyOn(console, 'error').mockImplementation(() => {})
// No two things happen at the same moment: a story goes the same way every time it is told.
let moment = Date.now()
const clock = vi.spyOn(Date, 'now').mockImplementation(() => (moment += 1))
afterAll(() => clock.mockRestore())

interface Form { title: string; text: string }
interface Row { id: string; title: string; text: string; version: number }

/** One computer: what it keeps, and which tabs are open. */
function computer() {
  const kept = new Map<string, string>()
  const open = new Set<string>()
  let tabs = 0
  const world = {
    kept, full: false,
    tab(): Device {
      const tab = `tab${++tabs}`
      const here = new Map<string, string>()
      open.add(tab)
      return {
        tab,
        read: (key) => here.get(key) ?? kept.get(key) ?? null,
        write: (key, text) => {
          // A tab that is gone does nothing any more.
          if (!open.has(tab)) return false
          if (world.full) { here.set(key, text); return false }
          here.delete(key); kept.set(key, text)
          return true
        },
        settle: () => { if (!world.full) for (const [key, text] of here) { kept.set(key, text); here.delete(key) } return here.size === 0 },
        drop: (key) => { if (open.has(tab)) { here.delete(key); kept.delete(key) } },
        keys: () => [...new Set([...here.keys(), ...kept.keys()])],
        look: async () => {},
        isOpen: (one) => open.has(one),
      }
    },
    closed: (device: Device) => { open.delete(device.tab) },
    isOpen: (device: Device) => open.has(device.tab),
    all: () => [...kept.values()].join('\n'),
  }
  return world
}

/** The course, far away. */
function course() {
  const rows = new Map<string, Row>()
  /** Every form that was ever sent: how many rows one of them has made. */
  const made: string[] = []
  const waiting: (() => void)[] = []
  let version = 0
  /** now: answered at once. later: when `answer` is called. lost: it arrives, and nobody hears. never: it does not arrive. */
  const net = { next: 'now' as 'now' | 'later' | 'lost' | 'never' }
  const send = async <R>(act: () => R): Promise<R> => {
    const how = net.next
    net.next = 'now'
    if (how === 'never') throw new Error('offline')
    if (how === 'later') await new Promise<void>((go) => waiting.push(go))
    const result = act()
    if (how === 'lost') throw new Error('the answer was lost')
    return result
  }
  const place: Place<Form, Row> = {
    formOf: ({ title, text }) => ({ title, text }),
    idOf: (row) => row.id,
    faultIn: (form) => (form.title ? null : { where: 'title', message: 'A title' }),
    read: async (id) => rows.get(id) ?? null,
    insert: (id, form) => send(() => {
      if (rows.has(id)) return null
      const row = { id, ...form, version: ++version }
      rows.set(id, row)
      made.push(id)
      return row
    }),
    replace: (row, form) => send(() => {
      const there = rows.get(row.id)
      if (!there || there.version !== row.version) return null
      const next = { ...there, ...form, version: ++version }
      rows.set(row.id, next)
      return next
    }),
  }
  return { rows, made, net, place, waiting, answer: () => waiting.shift()?.(), all: () => JSON.stringify([...rows.values()]) }
}

const START: Form = { title: '', text: '' }
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
type World = { machine: ReturnType<typeof computer>; school: ReturnType<typeof course> }
const world = (): World => ({ machine: computer(), school: course() })
const openWork = ({ school, machine }: World, device: Device, row: Row | null, extra: { user?: string; id?: string } = {}) => {
  /** What was sent arrives all the same; its answer finds nobody when the tab is gone. */
  const heard = async <X,>(ask: () => Promise<X>): Promise<X> => {
    if (!machine.isOpen(device)) return new Promise(() => {})
    try {
      return await ask()
    } finally {
      if (!machine.isOpen(device)) await new Promise(() => {})
    }
  }
  const { read, insert, replace } = school.place
  const place: Place<Form, Row> = { ...school.place, read: (id) => heard(() => read(id)), insert: (id, form) => heard(() => insert(id, form)), replace: (one, form) => heard(() => replace(one, form)) }
  const work = new Work<Form, Row>({
    device, user: extra.user ?? 'ada', course: 'c1', newItem: 'new', itemOf: (id) => `item-${id}`, place, row, id: extra.id, start: START,
    known: (id) => { const there = school.rows.get(id); return there ? school.place.formOf(there) : null },
  })
  work.open()
  return work
}
const begun = async () => {
  const w = world()
  const tab = w.machine.tab()
  const work = openWork(w, tab, null)
  work.type({ title: 'One', text: 'first' })
  expect(await work.save()).toBe('saved')
  return { ...w, tab, work, row: () => w.school.rows.get(work.id)! }
}

describe('one thing somebody is writing', () => {
  it('what was typed while it was being saved stays, and is said to be newer', async () => {
    const { work, school, row } = await begun()
    work.type({ text: 'second' })
    school.net.next = 'later'
    const saving = work.save()
    await settle()
    work.type({ text: 'second and third' })
    school.answer()
    expect(await saving).toBe('more')
    expect(work.form.text).toBe('second and third')
    expect(work.unsaved).toBe(true)
    expect(row().text).toBe('second')
    expect(await work.save()).toBe('saved')
    expect(row().text).toBe('second and third')
  })

  it('what was put back while something else was being saved is not lost when that arrives', async () => {
    const { work, school, machine, tab, row } = await begun()
    work.type({ text: 'second' })
    school.net.next = 'later'
    void work.save()
    await settle()
    // Undone: as it was before, and as the page still thinks the course is.
    work.type({ text: 'first' })
    work.flush()
    expect(work.unsaved).toBe(true)
    // The tab is closed, and only then the save arrives.
    work.write()
    machine.closed(tab)
    school.answer()
    await settle()
    expect(row().text).toBe('second')
    const again = openWork({ machine, school }, machine.tab(), row())
    expect(again.copies.map((copy) => copy.form.text)).toContain('first')
  })

  it('nor when the next page is opened before it arrives', async () => {
    const { work, school, machine, tab, row } = await begun()
    work.type({ text: 'second' })
    school.net.next = 'lost'
    await work.save()
    const landed = row()
    school.rows.set(work.id, { ...landed, text: 'first', version: 1 })
    work.type({ text: 'first' })
    work.flush()
    machine.closed(tab)
    // The course still says "first" here, so there is nothing to offer. It is not thrown away for that.
    openWork({ machine, school }, machine.tab(), row()).close()
    school.rows.set(work.id, landed)
    expect(openWork({ machine, school }, machine.tab(), row()).copies.map((copy) => copy.form.text)).toContain('first')
  })

  it('left while it is being saved, only what was sent is cleared', async () => {
    const { work, school, machine, tab, row } = await begun()
    work.type({ text: 'second' })
    school.net.next = 'later'
    const saving = work.save()
    await settle()
    work.type({ text: 'second and third' })
    work.close()
    school.answer()
    await saving
    const again = openWork({ machine, school }, tab, row())
    expect(again.form.text).toBe('second')
    expect(again.copies.map((copy) => copy.form.text)).toEqual(['second and third'])
  })

  it("one tab's save leaves another tab's draft alone", async () => {
    const { work, school, machine, row } = await begun()
    const other = openWork({ machine, school }, machine.tab(), row())
    work.type({ text: 'written in the first' })
    work.flush()
    // Still being written: not offered, and not touched.
    other.type({ text: 'written in the second' })
    await other.save()
    expect(other.copies).toEqual([])
    expect(machine.all()).toContain('written in the first')
  })

  it('a draft that was brought back stays on the device until it is saved', async () => {
    const { work, school, machine, tab, row } = await begun()
    work.type({ text: 'unsaved' })
    work.flush()
    machine.closed(tab)
    const second = machine.tab()
    const again = openWork({ machine, school }, second, row())
    again.bringBack(again.copies[0])
    expect(again.form.text).toBe('unsaved')
    // Closed by force: no page says goodbye.
    machine.closed(second)
    const third = openWork({ machine, school }, machine.tab(), row())
    expect(third.copies.map((copy) => copy.form.text)).toEqual(['unsaved'])
    third.bringBack(third.copies[0])
    await third.save()
    expect(third.copies).toEqual([])
    expect(machine.kept.size).toBe(0)
  })

  it('a draft written over an older version does not silently replace the newer one', async () => {
    const { work, school, machine, tab, row } = await begun()
    work.type({ text: 'mine' })
    work.close()
    const other = openWork({ machine, school }, machine.tab(), row())
    other.type({ text: 'theirs' })
    await other.save()
    const again = openWork({ machine, school }, tab, row())
    again.bringBack(again.copies[0])
    await again.save()
    expect(row().text).toBe('mine')
    expect(again.copies.map((copy) => copy.form.text)).toEqual(['theirs'])
  })

  it('two tabs making the same first one: one of it, and both versions', async () => {
    const w = world()
    const [a, b] = [openWork(w, w.machine.tab(), null, { id: 'same' }), openWork(w, w.machine.tab(), null, { id: 'same' })]
    a.type({ title: 'A', text: 'from a' })
    b.type({ title: 'B', text: 'from b' })
    w.school.net.next = 'later'
    const first = a.save()
    await settle()
    w.school.net.next = 'later'
    const second = b.save()
    await settle()
    w.school.answer()
    w.school.answer()
    expect([await first, await second]).toEqual(['saved', 'no'])
    expect(w.school.made).toEqual(['same'])
    expect(b.conflict?.form?.text).toBe('from a')
    expect(await b.save()).toBe('saved')
    expect(b.copies.map((copy) => copy.form.text)).toEqual(['from a'])
  })

  it('a new one whose answer was lost is found again after the page was closed', async () => {
    const w = world()
    const tab = w.machine.tab()
    const work = openWork(w, tab, null)
    work.type({ title: 'New', text: 'sent' })
    w.school.net.next = 'lost'
    expect(await work.save()).toBe('no')
    expect(work.state).toBe('failed')
    work.type({ text: 'sent, and more' })
    work.flush()
    w.machine.closed(tab)
    const again = openWork(w, w.machine.tab(), null)
    again.bringBack(again.copies[0])
    expect(await again.save()).toBe('saved')
    expect(w.school.rows.size).toBe(1)
    expect([...w.school.rows.values()][0].text).toBe('sent, and more')
  })

  it('a file on its way counts as unsaved, and arrives in the draft when the page was left', async () => {
    const { work, school, machine, tab, row } = await begun()
    work.uploading(true)
    expect(work.unsaved).toBe(true)
    expect(await work.save()).toBe('no')
    work.close()
    work.add((form) => ({ text: `${form.text} [picture]` }))
    work.uploading(false)
    const again = openWork({ machine, school }, tab, row())
    expect(again.copies.map((copy) => copy.form.text)).toEqual(['first [picture]'])
  })

  it('says it is on this device only when all of it is', async () => {
    const { work, machine } = await begun()
    work.type({ title: 'Another title' })
    expect(work.onDevice).toBe(false)
    work.flush()
    expect(work.onDevice).toBe(true)
    expect(machine.all()).toContain('Another title')
    machine.full = true
    work.type({ title: 'A longer title' })
    work.flush()
    expect(work.onDevice).toBe(false)
  })

  it('without room, nothing takes the place of another version unasked', async () => {
    const { work, school, machine, row } = await begun()
    const other = openWork({ machine, school }, machine.tab(), row())
    other.type({ text: 'theirs' })
    await other.save()
    work.type({ text: 'mine' })
    machine.full = true
    await work.save()
    expect(await work.save()).toBe('no')
    expect(work.conflict?.noRoom).toBe(true)
    expect(row().text).toBe('theirs')
    expect(work.takeTheirs()).toBe(false)
    expect(work.form.text).toBe('mine')
    expect(await work.save()).toBe('saved')
  })

  it("is never offered to somebody else, and a deleted one's draft is offered as a new one", async () => {
    const { work, school, machine, tab, row } = await begun()
    work.type({ text: 'private' })
    work.close()
    expect(openWork({ machine, school }, tab, row(), { user: 'bola' }).copies).toEqual([])
    expect(itemsWithDrafts(tab, 'ada', 'c1')).toEqual(new Set([`item-${work.id}`]))
    school.rows.delete(work.id)
    rehome(tab, 'ada', 'c1', (item) => item.startsWith('item-'), 'new')
    const fresh = openWork({ machine, school }, tab, null)
    expect(fresh.copies.map((copy) => copy.form.text)).toEqual(['private'])
    fresh.bringBack(fresh.copies[0])
    expect(await fresh.save()).toBe('saved')
    expect(school.rows.size).toBe(1)
  })

  it('takes over a draft from before', () => {
    const w = world()
    const tab = w.machine.tab()
    adopt(tab, 'ada', 'c1', 'new', { title: '', text: 'from last week' }, 5)
    expect(openWork(w, tab, null).copies.map((copy) => copy.form.text)).toEqual(['from last week'])
  })
})

/** Small seeded generator: a story that fails can be told again. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

async function story(seed: number, steps: number, fullSometimes: boolean) {
  const random = seeded(seed)
  const pick = <X,>(from: X[]): X => from[Math.floor(random() * from.length)]
  const w = world()
  const { machine, school } = w
  const told: string[] = []
  const typed: string[] = []
  /** Each tab shows one thing. Works that were left can still be saving or waiting for a file. */
  interface Tab { device: Device; work: Work<Form, Row>; before: Form[]; over?: (Form | null)[] }
  const tabs: Tab[] = []
  const left: { device: Device; work: Work<Form, Row> }[] = []
  const files: { device: Device; work: Work<Form, Row>; mark: string }[] = []
  const running: { device: Device; saving: Promise<unknown> }[] = []
  /** What was sent, and no answer has come. */
  const unheard = new Map<Work<Form, Row>, Form[]>()
  const newTab = () => {
    const device = machine.tab()
    tabs.push({ device, before: [], work: openWork(w, device, pick([null, ...school.rows.values()])) })
  }
  newTab()
  const marksIn = (form: Form) => `${form.title}${form.text}`.match(/#\d+#/g)?.map(String) ?? []
  const giveUp = (marks: string[]) => { for (let i = typed.length - 1; i >= 0; i--) if (marks.includes(typed[i])) typed.splice(i, 1) }
  /** Typed over: what is no longer in the form was taken out by the person, and is not looked for any more. */
  /** Saving, or bringing a draft back, says again what was taken out of the text it was written over. Another page may have put that back since. */
  const sayAgain = (form: Form, writtenOver: (Form | null)[]) => {
    const still = marksIn(form)
    giveUp(writtenOver.flatMap((one) => (one ? marksIn(one) : [])).filter((one) => !still.includes(one)))
  }
  const edit = ({ work, before }: Tab, part: Partial<Form>) => {
    const old = work.form
    before.push(old)
    work.type(part)
    const still = marksIn(work.form)
    giveUp(marksIn(old).filter((one) => !still.includes(one)))
  }

  for (let step = 0; step < steps; step++) {
    if (tabs.length === 0) newTab()
    const tab = pick(tabs)
    const { work } = tab
    const mark = `#${step}#`
    // While something is on its way is when things go wrong: half the time it is then or never.
    const act = work.state === 'saving' && random() < 0.5 ? pick(['undo', 'undo', 'replace', 'wait', 'crash', 'switch', 'answer']) : pick(['type', 'type', 'type', 'title', 'erase', 'replace', 'undo', 'undo', 'undo', 'save', 'save', 'save', 'answer', 'answer', 'wait', 'switch', 'switch', 'tab', 'close', 'crash', 'upload', 'arrive', 'bring', 'bring', 'theirs', 'delete', 'full'])
    told.push(act)
    if (act === 'type') { typed.push(mark); edit(tab, { title: work.form.title || 'A', text: work.form.text + mark }) }
    if (act === 'title') { typed.push(mark); edit(tab, { title: work.form.title + mark }) }
    if (act === 'replace') { typed.push(mark); edit(tab, { text: mark }) }
    if (act === 'erase' && marksIn(work.form).length > 0) edit(tab, { text: work.form.text.replace(pick(marksIn(work.form)), '') })
    if (act === 'undo' && tab.before.length > 0) {
      const back = tab.before.splice(Math.floor(random() * tab.before.length)).at(0)!
      const gone = marksIn(work.form).filter((one) => !marksIn(back).includes(one))
      work.type(back)
      giveUp(gone)
      // Wanted again. Not when it is as it was opened, with nothing under way: then nobody did anything here.
      const inCourse = [work.saved, ...(unheard.get(work) ?? [])].every((one) => JSON.stringify(one) === JSON.stringify(back))
      if (inCourse) giveUp(marksIn(back))
      else for (const one of marksIn(back)) if (!typed.includes(one)) typed.push(one)
    }
    if (act === 'save') {
      school.net.next = pick(['now', 'now', 'later', 'later', 'later', 'lost', 'never'])
      sayAgain(work.form, [...tab.before, ...(tab.over ?? []), work.saved])
      const saving = work.save()
      if (work.state === 'saving') unheard.set(work, [...(unheard.get(work) ?? []), work.form])
      // Until it is in the course, or the course has another one, nobody knows what has arrived.
      running.push({ device: tab.device, saving: saving.then(() => { if (work.state !== 'failed') unheard.delete(work) }) })
      await settle()
      school.net.next = 'now'
    }
    if (act === 'answer') school.answer()
    if (act === 'wait') for (const one of tabs) one.work.flush()
    if (act === 'switch') {
      work.close()
      left.push(tab)
      tabs[tabs.indexOf(tab)] = { device: tab.device, before: [], work: openWork(w, tab.device, pick([null, ...school.rows.values()])) }
    }
    if (act === 'tab' && tabs.length < 3) newTab()
    if (act === 'close' || act === 'crash') {
      // The browser asks when there is no room, or a file is on its way; and by force nothing is said at all.
      const all = [...tabs, ...left].filter((one) => one.device === tab.device).map((one) => one.work)
      if (!all.some((one) => one.uploads > 0 || (one.differs && machine.full) )) {
        // pagehide; or a moment after the last key, when it is written anyway.
        all.forEach((one) => one.flush())
        if (tab.device.settle() && !all.some((one) => one.differs && !one.onDevice)) {
          if (act === 'close') work.close()
          machine.closed(tab.device)
          tabs.splice(tabs.indexOf(tab), 1)
        }
      }
    }
    if (act === 'upload' && work.state !== 'saving') { work.uploading(true); files.push({ ...tab, mark }) }
    if (act === 'arrive' && files.length > 0) {
      const [file] = files.splice(Math.floor(random() * files.length), 1)
      typed.push(file.mark)
      file.work.add((form) => ({ text: form.text + file.mark }))
      file.work.uploading(false)
    }
    // The text is drawn anew, and the editor's undo begins again.
    if (act === 'bring' && work.copies.length > 0) {
      const copy = pick(work.copies)
      if (!work.busy) { sayAgain(copy.form, [copy.base, ...copy.sent]); tab.before = []; tab.over = [copy.base, ...copy.sent] }
      work.bringBack(copy)
    }
    if (act === 'theirs' && work.conflict?.now) { if (!work.busy) tab.before = []; work.takeTheirs() }
    if (act === 'delete' && random() < 0.2 && school.rows.size > 1) {
      // Deleted on purpose, with everything in it: no longer looked for. What others typed into it still is.
      const row = pick([...school.rows.values()])
      school.rows.delete(row.id)
      giveUp(marksIn(row))
    }
    if (act === 'full' && fullSometimes) machine.full = !machine.full
    await settle()

    const everywhere = [
      school.all(), machine.all(),
      // A page, and what it holds for the browser while there is no room.
      ...[...tabs, ...left].flatMap(({ device, work }) => [work.form.title, work.form.text, work.conflict?.form?.title, work.conflict?.form?.text, ...device.keys().map((key) => device.read(key))]),
    ].join('\n')
    const gone = typed.filter((one) => !everywhere.includes(one))
    expect(gone, `seed ${seed}, step ${step}: ${told.join(' ')}`).toEqual([])
    const twice = typed.filter((one) => [...school.rows.values()].filter((row) => (row.title + row.text).includes(one)).length > 1)
    expect(twice, `seed ${seed}, step ${step}: ${told.join(' ')}`).toEqual([])
  }

  // In the end every answer comes, every page is left, and what is not in the course can be found by whoever opens it again.
  machine.full = false
  while (school.waiting.length > 0) { school.answer(); await settle() }
  await Promise.all(running.filter(({ device }) => machine.isOpen(device)).map(({ saving }) => saving))
  for (const file of files) file.work.uploading(false)
  for (const { work } of tabs) work.close()
  for (const { work } of left) work.flush()
  for (const { device } of [...tabs, ...left]) { device.settle(); machine.closed(device) }
  const device = machine.tab()
  rehome(device, 'ada', 'c1', (item) => item.startsWith('item-') && !school.rows.has(item.slice(5)), 'new')
  const found = [null, ...school.rows.values()].flatMap((row) => {
    const work = openWork(w, device, row)
    const all = [work.form, ...work.copies.map((copy) => copy.form)]
    work.close()
    return all
  })
  const lost = typed.filter((one) => !found.some((form) => (form.title + form.text).includes(one)))
  expect(lost, `seed ${seed}: kept, and never offered. ${told.join(' ')}`).toEqual([])
}

describe('thousands of stories in random order', () => {
  it('nothing typed is gone, and nothing is there twice', { timeout: 60_000 }, async () => {
    for (let seed = 1; seed <= 1500; seed++) await story(seed, 60, false)
  })
  it('nor when the device is full now and then', { timeout: 60_000 }, async () => {
    for (let seed = 5001; seed <= 6000; seed++) await story(seed, 60, true)
  })
})
