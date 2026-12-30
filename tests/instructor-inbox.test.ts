import { describe, expect, it } from 'vitest'
import { createAnswers, createInbox, draftIsSpent, INBOX_PAGE, type Answers, type Sent } from '@/lib/instructor-home/inbox'
import type { Inbox, InboxQuestion } from '@/lib/instructor-home/types'

/**
 * The Questions page against a small database whose requests wait until the
 * test lets each step happen: what a reading sees is decided at one moment and
 * when the page hears of it at another, as on a slow connection.
 */
type Row = InboxQuestion & { removed?: boolean }

function world(count: number) {
  const rows: Row[] = []
  const ask = () => {
    const n = rows.length + 1
    rows.push({
      id: `q${String(n).padStart(4, '0')}`,
      question: `Question ${n}`,
      askedAt: `2026-10-01T09:00:${String(Math.floor(n / 3)).padStart(2, '0')}Z`,
      name: 'Ada',
      course: { id: 'c1', title: 'Basic science' },
      lesson: 'Living things',
      answer: null,
      answeredAt: null,
    })
  }
  for (let i = 0; i < count; i++) ask()
  /** Steps that can happen now, each letting one thing go on. */
  const steps: { what: string; go: (fail?: boolean) => void }[] = []
  const step = (what: string) =>
    new Promise<void>((resolve, reject) =>
      steps.push({ what, go: (fail) => (fail ? reject(new Error('no connection')) : resolve()) })
    )

  const look = (answered: boolean, size: number): Inbox => {
    const there = rows.filter((row) => !row.removed)
    const list = there.filter((row) => (row.answer !== null) === answered)
    if (answered) list.reverse()
    return {
      questions: list.slice(0, size).map((row) => ({ ...row })),
      waiting: there.filter((row) => row.answer === null).length,
      answered: there.filter((row) => row.answer !== null).length,
      more: list.length > size,
    }
  }
  const read = (answered: boolean) => async (size: number) => {
    await step('read')
    const seen = look(answered, size)
    await step('read arrives')
    return seen
  }
  const post = (id: string, text: string) => async (): Promise<Sent> => {
    try {
      await step('save')
    } catch {
      return { kind: 'failed' }
    }
    const row = rows.find((r) => r.id === id)!
    if (row.removed) return { kind: 'failed' }
    const before = row.answer
    if (before === null) Object.assign(row, { answer: text, answeredAt: 'now' })
    try {
      await step('save arrives')
    } catch {
      return { kind: 'failed' }
    }
    return before === null || before === text ? { kind: 'sent', at: 'now' } : { kind: 'too-late', answer: before, at: 'now' }
  }
  const drafts = new Map<string, string>()
  const open = (answers: Answers, answered = false) => {
    const box = createInbox({ read: read(answered), answers, answered, writing: (id) => drafts.has(id) })
    return { ...box, close: box.open() }
  }
  const send = async (answers: Answers, id: string, text: string) => {
    drafts.set(id, text)
    const result = await answers.send(id, text, post(id, text))
    if (draftIsSpent(result!.kind)) drafts.delete(id)
    return result
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  const go = async (what: string, fail = false) => {
    const at = steps.findIndex((s) => s.what === what)
    if (at < 0) throw new Error(`Nothing waits to ${what}: ${steps.map((s) => s.what).join(', ')}`)
    steps.splice(at, 1)[0].go(fail)
    await settle()
  }
  const finish = async () => {
    for (let i = 0; steps.length > 0; i++) {
      if (i > 500) throw new Error('It never stops asking')
      steps.shift()!.go()
      await settle()
    }
  }
  return { rows, ask, steps, open, send, go, finish, settle, drafts }
}
type Box = ReturnType<ReturnType<typeof world>['open']>
const waitingIn = (box: Box) => box.get().inbox!.questions.filter((q) => q.answer === null && !q.gone).map((q) => q.id)
const figures = (box: Box) => [box.get().inbox!.waiting, box.get().inbox!.answered]

/** What the page must come to once everything has arrived. */
function isRight(w: ReturnType<typeof world>, box: Box, answers: Answers, answered: boolean) {
  const there = w.rows.filter((row) => !row.removed)
  const waiting = there.filter((row) => row.answer === null)
  const { inbox, state } = box.get()
  expect(state).toBe('ready')
  expect(figures(box)).toEqual([waiting.length, there.length - waiting.length])
  if (answered) {
    const list = there.filter((row) => row.answer !== null).reverse()
    expect(inbox!.questions.map((q) => q.id)).toEqual(list.slice(0, inbox!.questions.length).map((q) => q.id))
    expect(inbox!.more).toBe(inbox!.questions.length < list.length)
    return
  }
  const shown = waitingIn(box)
  expect(shown).toEqual(waiting.slice(0, shown.length).map((row) => row.id))
  expect(inbox!.more).toBe(shown.length < waiting.length)
  // An answer that is shown is the one that stands, and nothing written is lost.
  for (const question of inbox!.questions.filter((q) => q.answer !== null)) {
    expect(answers.standing(question.id)?.text).toBe(question.answer)
  }
}

describe('the list of questions', () => {
  it('shows an answer at once, where it was written, and takes the figures from the server', async () => {
    const w = world(3)
    const answers = createAnswers()
    const box = w.open(answers)
    await w.finish()
    void w.send(answers, 'q0002', 'Yes')
    await w.settle()
    await w.go('save')
    await w.go('save arrives')
    expect(box.get().inbox!.questions.map((q) => q.answer)).toEqual([null, 'Yes', null])
    expect(figures(box)).toEqual([2, 1])
    await w.finish()
    expect(box.get().inbox!.questions.map((q) => q.answer)).toEqual([null, 'Yes', null])
    isRight(w, box, answers, false)
  })

  it('knows of an answer that was sent from a list that has gone, in either order', async () => {
    for (const order of [['read', 'save', 'read arrives', 'save arrives'], ['save', 'read', 'save arrives', 'read arrives']]) {
      for (const answered of [false, true]) {
        const w = world(1)
        const answers = createAnswers()
        const first = w.open(answers)
        await w.finish()
        void w.send(answers, 'q0001', 'Yes')
        await w.settle()
        first.close()
        const second = w.open(answers, answered)
        for (const what of order) await w.go(what)
        await w.finish()
        isRight(w, second, answers, answered)
        expect(figures(second)).toEqual([0, 1])
      }
    }
  })

  it('keeps a saved answer when more is asked for before the correcting read', async () => {
    // As reproduced in review: 21 waiting, one sent from another list.
    const w = world(21)
    const answers = createAnswers()
    const first = w.open(answers)
    await w.finish()
    void w.send(answers, 'q0001', 'Yes')
    await w.settle()
    first.close()
    const second = w.open(answers)
    await w.go('read')
    await w.go('read arrives')
    await w.go('save')
    await w.go('save arrives')
    second.showMore()
    expect(second.get().more).toBe(true)
    await w.finish()
    expect(figures(second)).toEqual([20, 1])
    expect(second.get().more).toBe(false)
    isRight(w, second, answers, false)
  })

  it('never lets an older read undo a later answer', async () => {
    // As reproduced in review: read before the second answer, heard of after it.
    const w = world(3)
    const answers = createAnswers()
    const box = w.open(answers)
    await w.finish()
    void w.send(answers, 'q0001', 'One')
    await w.settle()
    await w.go('save')
    await w.go('save arrives')
    await w.go('read')
    void w.send(answers, 'q0002', 'Two')
    await w.settle()
    await w.go('save')
    await w.go('save arrives')
    expect(waitingIn(box)).toEqual(['q0003'])
    await w.go('read arrives')
    expect(waitingIn(box)).toEqual(['q0003'])
    await w.finish()
    isRight(w, box, answers, false)
  })

  it('lets go of what was answered elsewhere, far down as well, and keeps what is being written', async () => {
    const w = world(23)
    const answers = createAnswers()
    const box = w.open(answers)
    await w.finish()
    box.showMore()
    await w.finish()
    expect(waitingIn(box)).toHaveLength(23)
    Object.assign(w.rows[21], { answer: 'Theirs', answeredAt: 'now' })
    w.rows[4].removed = true
    w.drafts.set('q0005', 'Half written')
    void w.send(answers, 'q0023', 'Mine')
    await w.settle()
    await w.finish()
    isRight(w, box, answers, false)
    expect(figures(box)).toEqual([20, 2])
    expect(box.get().inbox!.questions.find((q) => q.id === 'q0005')?.gone).toBe(true)
    box.discard('q0005')
    expect(box.get().inbox!.questions.some((q) => q.id === 'q0005')).toBe(false)
  })

  it('shows somebody else’s answer when it was first, and keeps what was written', async () => {
    const w = world(2)
    const answers = createAnswers()
    const box = w.open(answers)
    await w.finish()
    Object.assign(w.rows[0], { answer: 'Theirs', answeredAt: 'now' })
    void w.send(answers, 'q0001', 'Mine')
    await w.settle()
    await w.finish()
    expect(box.get().inbox!.questions[0]).toMatchObject({ answer: 'Theirs', outcome: 'too-late' })
    expect(w.drafts.get('q0001')).toBe('Mine')
    isRight(w, box, answers, false)
  })

  it('says when it could not get the latest, keeps what is shown, and tries again', async () => {
    const w = world(3)
    const answers = createAnswers()
    const box = w.open(answers)
    await w.go('read', true)
    expect(box.get()).toMatchObject({ inbox: null, state: 'failed' })
    box.retry()
    await w.finish()
    void w.send(answers, 'q0001', 'Yes')
    await w.settle()
    await w.go('save')
    await w.go('save arrives')
    await w.go('read', true)
    expect(box.get().state).toBe('failed')
    expect(waitingIn(box)).toEqual(['q0002', 'q0003'])
    box.retry()
    await w.finish()
    isRight(w, box, answers, false)
  })

  it('knows of an answer when the page was left and opened again before it was saved', async () => {
    // As reproduced in review. The answers belong to the visit, not to the page.
    const w = world(2)
    const answers = createAnswers()
    const first = w.open(answers)
    await w.finish()
    void w.send(answers, 'q0001', 'Yes')
    await w.settle()
    first.close()
    const second = w.open(answers)
    await w.go('read')
    await w.go('read arrives')
    expect(answers.isOnTheWay('q0001')).toBe(true)
    await w.finish()
    isRight(w, second, answers, false)
    expect(figures(second)).toEqual([1, 1])
  })

  it('sends one answer at a time to a question, from whichever list', async () => {
    const w = world(1)
    const answers = createAnswers()
    const box = w.open(answers)
    await w.finish()
    void w.send(answers, 'q0001', 'One')
    await w.settle()
    expect(await answers.send('q0001', 'Two', async () => ({ kind: 'sent' }))).toBeNull()
    await w.finish()
    expect(box.get().inbox!.questions[0].answer).toBe('One')
  })

  it('says on every list why an answer did not get through', async () => {
    const w = world(1)
    const answers = createAnswers()
    void answers.send('q0001', 'One', async () => ({ kind: 'failed', reason: 'No connection' }))
    await w.settle()
    expect(answers.problem('q0001')).toBe('No connection')
    void w.send(answers, 'q0001', 'One')
    expect(answers.problem('q0001')).toBeNull()
    await w.settle()
    await w.finish()
  })

  it('does not call a question gone because older ones have come in before it', async () => {
    const w = world(45)
    w.rows.slice(0, 10).forEach((row) => (row.removed = true))
    const answers = createAnswers()
    const box = w.open(answers)
    await w.finish()
    expect(waitingIn(box)).toHaveLength(20)
    w.drafts.set('q0030', 'Half written')
    w.rows.forEach((row) => (row.removed = false))
    box.sync()
    await w.go('read')
    await w.go('read arrives')
    expect(box.get().inbox!.questions.find((q) => q.id === 'q0030')?.gone).toBeUndefined()
    await w.finish()
    expect(waitingIn(box)).toContain('q0030')
    isRight(w, box, answers, false)
  })

  it('goes on to show more after a failure, with one press', async () => {
    const w = world(45)
    const answers = createAnswers()
    const box = w.open(answers)
    await w.finish()
    for (const again of [box.retry, box.showMore]) {
      const shown = waitingIn(box).length
      box.showMore()
      await w.go('read', true)
      expect(box.get()).toMatchObject({ state: 'failed', more: false })
      again()
      expect(box.get().more).toBe(true)
      await w.finish()
      expect(waitingIn(box)).toHaveLength(Math.min(45, shown + 20))
    }
  })

  it('stays as long as it was when nothing has changed', async () => {
    const w = world(45)
    const answers = createAnswers()
    const box = w.open(answers)
    await w.finish()
    box.sync()
    await w.finish()
    expect(waitingIn(box)).toHaveLength(20)
  })

  it('stops when it is closed, and starts again when it is opened again', async () => {
    const w = world(2)
    const answers = createAnswers()
    const box = w.open(answers)
    box.close()
    await w.finish()
    expect(box.get().inbox).toBeNull()
    box.open()
    await w.finish()
    isRight(w, box, answers, false)
  })

  it('comes out right whatever happens in whatever order', async () => {
    // SEED=… tries other orders.
    let seed = Number(process.env.SEED ?? 7)
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const pick = <T,>(list: T[]) => list[Math.floor(random() * list.length)]
    for (let round = 0; round < 3000; round++) {
      // In every other round nobody else does anything. Then it must come out right by itself.
      const others = round % 2 === 0
      const w = world(Math.floor(random() * (2.5 * INBOX_PAGE)))
      const answers = createAnswers()
      let answered = false
      let box = w.open(answers)
      const written = new Map<string, string>()
      for (let turn = 0; turn < 25; turn++) {
        const dice = random()
        const inbox = box.get().inbox
        const free = w.rows.filter((row) => row.answer === null && !row.removed)
        if (dice < 0.5 && w.steps.length) w.steps.splice(Math.floor(random() * w.steps.length), 1)[0].go(random() < 0.1)
        else if (dice < 0.65 && inbox && !answered) {
          const open = inbox.questions.filter((q) => q.answer === null && !q.gone)
          if (open.length) {
            const id = pick(open).id
            if (answers.isOnTheWay(id)) {
              expect(await answers.send(id, 'Twice', async () => ({ kind: 'sent' }))).toBeNull()
            } else {
              written.set(id, `Mine ${turn}`)
              void w.send(answers, id, `Mine ${turn}`)
            }
          }
        } else if (dice < 0.75 && inbox?.more) box.showMore()
        else if (dice < 0.85) {
          box.close()
          answered = random() < 0.4
          box = w.open(answers, answered)
        } else if (dice < 0.9 && others && free.length) Object.assign(pick(free), { answer: 'Theirs', answeredAt: 'now' })
        else if (dice < 0.93 && others && free.length) pick(free).removed = true
        else if (dice < 0.96 && others) {
          const back = w.rows.filter((row) => row.removed)
          if (back.length) pick(back).removed = false
        } else if (dice < 0.98 && others) w.ask()
        else box.retry()
        await w.settle()
        // At every moment: nothing answered from here is asked for again.
        if (box.get().inbox && !answered) {
          expect(waitingIn(box).filter((id) => answers.standing(id))).toEqual([])
          expect(box.get().inbox!.waiting).toBeGreaterThanOrEqual(waitingIn(box).length)
        }
      }
      await w.finish()
      if (others || box.get().state === 'failed') {
        box.retry()
        await w.finish()
      }
      try {
        isRight(w, box, answers, answered)
        // Nothing written is lost: it is saved, or it is still kept.
        for (const [id, text] of written) {
          const row = w.rows.find((r) => r.id === id)!
          expect(row.answer === text || w.drafts.get(id) === text, `what was written to ${id}`).toBe(true)
        }
      } catch (error) {
        throw new Error(`Round ${round}: ${(error as Error).message}`)
      }
    }
  }, 60_000)
})
