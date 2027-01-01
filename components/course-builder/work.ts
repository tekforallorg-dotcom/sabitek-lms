import { useEffect, useSyncExternalStore } from 'react'
import { newId, type Device } from './device'

/**
 * One thing somebody is writing: a lesson, a quiz, a module, the details of a
 * course. Every form of the builder is one of these, so that there is one
 * answer to what happens to typed text, and it is this:
 *
 *   A save that has finished clears what was sent, and nothing else. While the
 *   form differs from what is in the course, it is kept on this device, whole,
 *   until it is saved or somebody deletes it. While something that was sent is
 *   unanswered, the course may have it or not: the form is then kept whenever
 *   it differs from either.
 *
 * It lives longer than the page that shows it: a save or an upload that ends
 * after the page was left still ends here.
 *
 * On the device each form has a place of its own: per person, course, item and
 * opening. Two tabs never write to the same one, and a page never removes what
 * another is writing.
 */

/** The course has something else, for a reason the person can put right. It was not saved. */
export class Refused extends Error {
  constructor(public where: string, message: string) {
    super(message)
  }
}

export interface Fault {
  where: string
  message: string
  question?: number
}

/** How one kind of thing is read and saved. */
export interface Place<T, R> {
  formOf: (row: R) => T
  idOf: (row: R) => string
  read: (id: string) => Promise<R | null>
  /** Null: the id is taken. An id is chosen here, before the first send, so a second try is the same thing and not a second one. */
  insert: (id: string, form: T) => Promise<R | null>
  /** Over this version and no other. Null: it is not there any more. */
  replace: (row: R, form: T) => Promise<R | null>
  /** As it is sent: spaces around a name gone, an empty number the usual one. */
  tidy?: (form: T) => T
  /** What a new one needs first: a lesson its module. */
  prepare?: (form: T) => Promise<T>
  /** Begun and never written: it is filled in, and is nobody's version. */
  isBlank?: (row: R) => boolean
  faultIn?: (form: T) => Fault | null
}

/** A form on the device that is not on this page: a draft that was left, or a version another one took the place of. */
export interface Copy<T> {
  key: string
  form: T
  at: number
  kind: 'draft' | 'kept'
  /** What the course had when it was opened; null: not known. */
  base: T | null
  id: string
  /** Sent, and never answered. The course may have it or not. */
  sent: T[]
  /** The copies it came from: they go when it is saved, as long as they are still what was brought back. */
  from: Origin[]
}

/** A copy, and a mark of what was in it then: a file can still arrive in one that was left. */
type Origin = [key: string, mark: string]

function markOf(form: unknown): string {
  const text = JSON.stringify(form)
  let sum = 0
  for (let i = 0; i < text.length; i++) sum = (Math.imul(sum, 31) + text.charCodeAt(i)) | 0
  return `${text.length}.${sum}`
}
const isFrom = (from: Origin[], copy: Copy<unknown>) => from.some(([key, mark]) => key === copy.key && mark === markOf(copy.form))

export interface Conflict<T, R> {
  /** What is in the course now. Null: it was deleted. */
  now: R | null
  form: T | null
  /** This device has no room to keep the version that would be replaced. */
  noRoom: boolean
}

export type State = 'idle' | 'saving' | 'saved' | 'failed'
/** more: it is saved, and there is something newer on the page. no: it is not saved. */
export type Outcome = 'saved' | 'more' | 'no'

const PREFIX = 'sabitek:work'
const KEPT = 'kept'
const WAIT = 400

/** The same, whatever order the database keeps the parts in. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}

interface Options<T, R> {
  device: Device
  user: string
  course: string
  /** What a new one is called on the device. */
  newItem: string
  /** What one that exists is called. */
  itemOf: (id: string) => string
  place: Place<T, R>
  row: R | null
  /** The id for the first save. */
  id?: string
  /** A new one begins like this. */
  start: T
  /** What the course has under this id, as far as the page knows. */
  known?: (id: string) => T | null
}

export class Work<T extends object, R> {
  form: T
  saved: T
  row: R | null
  id: string
  state: State = 'idle'
  fault: Fault | null = null
  conflict: Conflict<T, R> | null = null
  copies: Copy<T>[] = []
  /** Files on their way into it. */
  uploads = 0
  /** Changes when the text comes from somewhere else than the keyboard. */
  page = 0
  tick = 0

  private key: string
  private live = false
  private sent: T[] = []
  private from: Origin[] = []
  /** A version in the course that the next save takes the place of, and that nobody has on the screen. */
  private replaces: T | null = null
  private written: T | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private listeners = new Set<() => void>()

  constructor(private o: Options<T, R>) {
    this.row = o.row
    this.id = o.row ? o.place.idOf(o.row) : o.id ?? newId()
    this.saved = o.row ? o.place.formOf(o.row) : o.start
    this.form = o.row ? this.saved : o.start
    this.key = this.keyFor(o.device.tab)
  }

  get isNew() {
    return !this.row
  }
  /** Something here is not in the course, or may not be: what was sent and not answered can still take its place. */
  get differs() {
    const form = this.tidy(this.form)
    // Once the course is known to have another version, that is the one to compare with, and not the one that was opened.
    return !same(form, this.conflict ? this.conflict.form : this.saved) || this.sent.some((one) => !same(one, form))
  }
  /** Nothing can take the place of the form just now: part of it is on its way. */
  get busy() {
    return this.state === 'saving' || this.uploads > 0
  }
  get unsaved() {
    return this.uploads > 0 || this.differs
  }
  /** All of it, as it is on the page. */
  get onDevice() {
    return this.written === this.form
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  // ── Opening and leaving ──────────────────────────────────────────

  open() {
    if (this.live) return
    this.live = true
    this.move(this.o.device.tab)
    this.list()
    this.o.device.look().then(() => this.list())
  }
  /** The page shows something else. What is not saved waits on the device, and is offered the next time. */
  close() {
    if (!this.live) return
    this.live = false
    this.move(KEPT)
  }
  /** Writes what is waiting to be written. */
  flush() {
    this.write()
    this.changed()
  }
  /** The same without drawing anything: for a page on its way out, which nobody sees any more. */
  write() {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.differs) {
      if (this.written) this.o.device.drop(this.key)
      this.written = null
    } else if (!this.onDevice) {
      this.written = this.o.device.write(this.key, this.draft()) ? this.form : null
    }
  }
  /** Draws it again as it is. */
  refresh() {
    this.changed()
  }
  /** It was deleted, and everything about it goes. */
  discard() {
    clearTimeout(this.timer)
    this.form = this.saved
    this.sent = []
    this.o.device.drop(this.key)
    this.written = null
    for (const copy of this.onThisDevice()) this.o.device.drop(copy.key)
    this.list()
  }

  // ── Typing ───────────────────────────────────────────────────────

  type = (part: Partial<T>) => {
    this.form = { ...this.form, ...part }
    if (this.fault) this.fault = null
    clearTimeout(this.timer)
    // Nobody is looking any more: an upload that ended late.
    if (!this.live) return this.flush()
    this.timer = setTimeout(() => this.flush(), WAIT)
    this.changed()
  }
  uploading = (busy: boolean) => {
    this.uploads = Math.max(0, this.uploads + (busy ? 1 : -1))
    this.changed()
  }
  /** Put in by something else than the page's own fields, which are then drawn again. */
  add = (change: (form: T) => Partial<T>) => {
    this.type(change(this.form))
    this.page += 1
    this.changed()
  }

  // ── Saving ───────────────────────────────────────────────────────

  /** Where another version is in the course by now, this is the word to put mine in its place. */
  async save(): Promise<Outcome> {
    if (this.busy) return 'no'
    return this.conflict && !this.placeOfTheirs() ? 'no' : this.run()
  }

  private async run(): Promise<Outcome> {
    const typed = this.form
    this.fault = this.o.place.faultIn?.(this.form) ?? null
    if (this.fault) {
      this.changed()
      return 'no'
    }
    if (this.replaces && !this.keep(this.replaces) && !this.conflict?.noRoom) {
      this.conflict = { now: this.row, form: this.replaces, noRoom: true }
      this.changed()
      return 'no'
    }
    this.state = 'saving'
    this.conflict = null
    this.changed()
    try {
      const { place } = this.o
      let form = this.tidy(typed)
      if (!this.row && place.prepare) form = await place.prepare(form)

      let done = this.row ? await this.send(form, () => place.replace(this.row!, form)) : null
      if (!done) {
        let now = await place.read(this.id)
        if (!now && this.row) return this.disagree(null)
        if (!now) {
          done = await this.send(form, () => place.insert(this.id, form))
          // Taken: by this same save, whose answer was lost, or by another tab.
          if (!done) now = await place.read(this.id)
          else if (!same(place.formOf(done), form)) [now, done] = [done, null]
        }
        if (!done && now) {
          const theirs = place.formOf(now)
          // The same in every part: it is this save, and word of it was lost.
          if (same(theirs, form)) done = now
          // An earlier save of this page whose answer never came, or a beginning nobody wrote in.
          else if (place.isBlank?.(now) || this.sent.some((one) => same(one, theirs))) done = await this.send(form, () => place.replace(now, form))
          if (!done) return this.disagree(await place.read(this.id))
        }
        if (!done) throw new Error('It is neither saved nor there')
      }
      return this.finish(done, typed, form)
    } catch (error) {
      if (error instanceof Refused) {
        this.state = 'idle'
        this.fault = { where: error.where, message: error.message }
      } else {
        console.error('Error saving:', error)
        this.state = 'failed'
      }
      this.written = null
      this.flush()
      return 'no'
    }
  }

  /** Noted before it goes, and crossed out when an answer comes: also for whoever opens this draft later. */
  private async send(form: T, go: () => Promise<R | null>): Promise<R | null> {
    this.sent.push(form)
    this.written = null
    this.flush()
    try {
      const answer = await go()
      this.sent = this.sent.filter((one) => one !== form)
      return answer
    } catch (error) {
      if (error instanceof Refused) this.sent = this.sent.filter((one) => one !== form)
      throw error
    }
  }

  private finish(row: R, typed: T, sent: T): Outcome {
    const { device, place } = this.o
    this.row = row
    this.id = place.idOf(row)
    this.saved = place.formOf(row)
    this.sent = []
    this.replaces = null
    this.state = 'saved'
    // What was sent is now what the course has. What was typed since stays.
    const since = this.form
    this.form = { ...since }
    for (const field of Object.keys(this.saved) as (keyof T)[]) {
      if (since[field] === typed[field] && same(this.saved[field], sent[field])) this.form[field] = this.saved[field]
    }

    for (const copy of this.onThisDevice()) if (same(copy.form, this.saved) && isSettled(copy)) device.drop(copy.key)
    for (const copy of this.cameFrom()) device.drop(copy.key)
    this.from = []
    this.move(this.live ? device.tab : KEPT)
    this.list()
    return this.unsaved ? 'more' : 'saved'
  }

  /** Not saved: what is in the course is not what was opened. */
  private disagree(now: R | null): Outcome {
    this.state = 'idle'
    this.conflict = { now, form: now && this.o.place.formOf(now), noRoom: false }
    this.flush()
    return 'no'
  }

  // ── Two versions ─────────────────────────────────────────────────

  /** Mine takes the place of the other one, which is kept first. False: there is no room for it, and the person is told before it goes. */
  private placeOfTheirs(): boolean {
    const { now, form, noRoom } = this.conflict!
    if (!now || !form) {
      // Deleted elsewhere: the same text, as a new one. It goes by the old id, which is free now,
      // so that two pages that both bring it back make one and not two.
      this.row = null
      this.saved = this.o.start
      this.sent = []
      this.move(this.live ? this.o.device.tab : KEPT)
      return true
    }
    // From here on mine is a version of what is there: also on the device.
    this.turnInto(now)
    if (!this.keep(form) && !noRoom) {
      this.conflict = { now, form, noRoom: true }
      this.changed()
      return false
    }
    this.saved = form
    this.replaces = null
    return true
  }

  /** The other one takes the place of mine on the page. False: there is no room to keep mine. */
  takeTheirs(anyway = false): boolean {
    const now = this.conflict?.now
    if (!now || this.busy) return true
    this.turnInto(now)
    if (!this.park(anyway)) return false
    this.saved = this.o.place.formOf(now)
    this.show(this.saved)
    return true
  }

  /** It stays on the device until it is saved. False: there is no room to keep what is on the page. */
  bringBack(copy: Copy<T>, anyway = false): boolean {
    if (this.busy) return true
    if (!this.park(anyway)) return false
    this.show(copy.form)
    this.from = [[copy.key, markOf(copy.form)], ...copy.from]
    if (this.row) {
      const known = same(copy.base, this.saved) || copy.sent.some((one) => same(one, this.saved))
      this.replaces = known ? null : this.saved
    } else {
      this.id = copy.id
      // What the course had when this was written is no other person's version.
      this.sent = copy.base && !same(copy.base, this.o.start) ? [...copy.sent, copy.base] : copy.sent
    }
    this.flush()
    this.list()
    return true
  }

  forget(copy: Copy<T>) {
    for (const one of this.onThisDevice()) if (same(one.form, copy.form)) this.o.device.drop(one.key)
    this.list()
  }

  private turnInto(row: R) {
    this.row = row
    this.id = this.o.place.idOf(row)
    this.move(this.live ? this.o.device.tab : KEPT)
  }

  private show(form: T) {
    this.form = form
    this.from = []
    this.sent = []
    this.replaces = null
    this.conflict = null
    this.fault = null
    this.state = 'idle'
    this.page += 1
    this.written = null
    this.o.device.drop(this.key)
    this.list()
  }

  private draft(): string {
    // Written over the version that was opened, or brought in from elsewhere: then it knows nothing of that version.
    const base = this.replaces ? null : this.saved
    return JSON.stringify({ form: this.form, at: Date.now(), kind: 'draft', base, id: this.id, sent: this.sent.slice(-3), from: this.from })
  }
  /** What is on the page and not saved goes to a place of its own. */
  private park(anyway: boolean): boolean {
    if (!this.differs) return true
    return this.o.device.write(this.keyFor(KEPT), this.draft()) || anyway
  }
  /** A version that was in the course. */
  private keep(form: T): boolean {
    if (this.onThisDevice().some((copy) => copy.kind === 'kept' && same(copy.form, form))) return true
    return this.o.device.write(this.keyFor(KEPT), JSON.stringify({ form, at: Date.now(), kind: 'kept', base: null, id: this.id, sent: [], from: [] }))
  }

  // ── On the device ────────────────────────────────────────────────

  private tidy = (form: T) => this.o.place.tidy?.(form) ?? form
  private get shelf() {
    return shelfOf(this.o.user, this.o.course, this.row ? this.o.itemOf(this.id) : this.o.newItem)
  }
  private keyFor(owner: string) {
    return `${this.shelf}${owner}.${newId()}`
  }
  /** To a new place, written there before the old one goes. */
  private move(owner: string) {
    const old = this.key
    this.key = this.keyFor(owner)
    this.written = null
    this.flush()
    // When the device took the new one, or there is nothing to keep. Else the older, shorter one is better than none.
    if (this.written || !this.differs) this.o.device.drop(old)
  }

  private cameFrom(): Copy<T>[] {
    return this.from.flatMap(([key]) => copyAt<T>(this.o.device, key)).filter((copy) => isFrom(this.from, copy))
  }
  private onThisDevice(): Copy<T>[] {
    return read<T>(this.o.device, this.shelf).filter((copy) => copy.key !== this.key)
  }
  private list() {
    const seen: T[] = [this.form, this.saved]
    this.copies = []
    for (const copy of this.onThisDevice()) {
      // A draft whose save did arrive.
      const arrived = copy.kind === 'draft' && isSettled(copy) && (same(copy.form, this.saved) || (this.isNew && same(copy.form, this.o.known?.(copy.id))))
      if (arrived) this.o.device.drop(copy.key)
      if (arrived || isFrom(this.from, copy) || seen.some((form) => same(form, copy.form))) continue
      seen.push(copy.form)
      this.copies.push(copy)
    }
    this.changed()
  }

  private changed() {
    this.tick += 1
    for (const listener of this.listeners) listener()
  }
}

/** Nothing else it sent is still on its way to take its place. A request does not live longer than some minutes. */
const isSettled = (copy: Copy<unknown>) => copy.sent.every((one) => same(one, copy.form)) || Date.now() - copy.at > 10 * 60_000

const shelfOf = (user: string, course: string, item: string) => `${PREFIX}:${user}:${course}:${item}:`

function copyAt<T>(device: Device, key: string): Copy<T>[] {
  try {
    const copy = JSON.parse(device.read(key) ?? 'null')
    return copy?.form && typeof copy.at === 'number' ? [{ ...copy, key, sent: copy.sent ?? [], from: copy.from ?? [] } as Copy<T>] : []
  } catch {
    return []
  }
}

/** What was left on one shelf, newest first. Not what an open tab is still writing. */
const read = <T>(device: Device, shelf: string): Copy<T>[] =>
  device
    .keys()
    .filter((key) => key.startsWith(shelf) && !device.isOpen(key.slice(shelf.length).split('.')[0]))
    .flatMap((key) => copyAt<T>(device, key))
    .sort((a, b) => b.at - a.at)

const itemsOf = (device: Device, user: string, course: string) => {
  const start = `${PREFIX}:${user}:${course}:`
  return [...new Set(device.keys().flatMap((key) => (key.startsWith(start) ? [key.slice(start.length).split(':')[0]] : [])))]
}

/** The items of a course with a draft nobody is writing in. */
export const itemsWithDrafts = (device: Device, user: string, course: string): Set<string> =>
  new Set(itemsOf(device, user, course).filter((item) => read(device, shelfOf(user, course, item)).some((copy) => copy.kind === 'draft')))

/**
 * What is kept of things that are not in the course any more, which nobody
 * could open: it is offered as a new one. It keeps its id, so one that is there
 * after all is found when it is saved, and not made twice.
 */
export function rehome(device: Device, user: string, course: string, isGone: (item: string) => boolean, newItem: string): void {
  for (const item of itemsOf(device, user, course).filter(isGone)) {
    for (const { key, ...copy } of read(device, shelfOf(user, course, item))) {
      if (device.write(`${shelfOf(user, course, newItem)}${KEPT}.${newId()}`, JSON.stringify({ ...copy, kind: 'draft' }))) device.drop(key)
    }
  }
}

/** Puts a draft from before there was this file where it is found now. */
export function adopt<T>(device: Device, user: string, course: string, item: string, form: T, at: number): boolean {
  return device.write(`${shelfOf(user, course, item)}${KEPT}.${newId()}`, JSON.stringify({ form, at, kind: 'draft', base: null, id: newId(), sent: [], from: [] }))
}

const nothing = () => () => {}

/** Draws the page again when it changes, and opens and closes it with the page. */
export function useWork<T extends object, R>(work: Work<T, R> | null): void {
  useSyncExternalStore(work?.subscribe ?? nothing, () => work?.tick ?? 0, () => 0)
  useEffect(() => {
    if (!work) return
    const hide = () => work.write()
    const look = () => (document.visibilityState === 'hidden' ? work.write() : work.refresh())
    work.open()
    window.addEventListener('pagehide', hide)
    document.addEventListener('visibilitychange', look)
    return () => {
      window.removeEventListener('pagehide', hide)
      document.removeEventListener('visibilitychange', look)
      work.close()
    }
  }, [work])
}
