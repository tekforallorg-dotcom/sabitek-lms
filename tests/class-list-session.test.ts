/**
 * The class-list import as the browser runs it: batches, slips, interruptions,
 * and what happens to one person's passwords when the signed-in person changes.
 * The server is replaced by a pretend one whose answers the test releases by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Call {
  url: string
  body: { pupils: Array<{ first_name: string; last_name: string; key: string }>; allow_same_name?: boolean } | null
  signal: AbortSignal | undefined
  respond: (status: number, body: unknown, headers?: Record<string, string>) => void
  /** The request went out and no answer came back. */
  fail: () => void
  /** The request never left this computer (the session could not be read). */
  failBeforeSending: () => void
}

const server = vi.hoisted(() => ({ calls: [] as Call[], ignoreCancel: false }))

vi.mock('@/lib/auth-fetch', () => ({
  wasNotSent: (error: unknown) => (error as { notSent?: boolean } | null)?.notSent === true,
  authFetch: (url: string, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      const call: Call = {
        url,
        body: init.body ? JSON.parse(String(init.body)) : null,
        signal: init.signal ?? undefined,
        respond: (status, body, headers = {}) =>
          resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })),
        fail: () => reject(new TypeError('Failed to fetch')),
        failBeforeSending: () => reject(Object.assign(new Error('session not read'), { notSent: true })),
      }
      // A cancelled request never delivers an answer, as in a browser. (Switched off in one test, to
      // show that an answer which arrives anyway is still thrown away.)
      if (!server.ignoreCancel) init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      server.calls.push(call)
    }),
}))

import {
  ALREADY_ON_ITS_WAY,
  BATCH,
  addExisting,
  clearSlips,
  setAsideWaiting,
  dropSessions,
  forgetResults,
  forgetReplacedElsewhere,
  importList,
  isUnsafeToLeave,
  leaveOut,
  retryResults,
  sameNameLines,
  markSaved,
  reconcileSlips,
  replacePasswords,
  sessionKey,
  sessionOf,
  signedInPersonChanged,
  slipsAsOf,
  slipsSaved,
  startImport,
  type PendingRow,
} from '@/lib/class-list-session'

const COHORT = 'cohort-1'
let people = 0
/** A fresh person for each test: sessions live for the whole test run. */
const someone = () => `user-${++people}`

const rows = (count: number, prefix = 'Pupil'): PendingRow[] =>
  Array.from({ length: count }, (_, i) => ({ key: `${prefix}-key-${i}`, firstName: prefix, lastName: `Number${i}`, allowSameName: false }))

/** The answer the server gives when it makes every pupil in a request. */
const created = (call: Call) => ({
  results: call.body!.pupils.map((p) => ({
    ...p,
    status: 'created',
    user_id: `id-${p.key}`,
    sign_in_name: `${p.first_name}.${p.last_name}@gss-wuse`.toLowerCase(),
    password: `pw-${p.key}`,
  })),
})

const until = (condition: () => boolean) => vi.waitFor(() => expect(condition()).toBe(true))
/** The attempt a request for a new password was sent under. */
const attemptOf = (call: Call) => (call.body as unknown as { attempt: string }).attempt
const nextCall = async (count: number) => {
  await until(() => server.calls.length >= count)
  return server.calls[count - 1]
}

beforeEach(() => {
  server.calls.length = 0
  server.ignoreCancel = false
})
afterEach(() => {
  vi.useRealTimers()
})

describe('importing a class list', () => {
  it('sends ten at a time and puts each batch\'s slips in the session as its answer arrives', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(25))

    const first = await nextCall(1)
    expect(first.url).toBe(`/api/cohorts/${COHORT}/class-list`)
    expect(first.body!.pupils).toHaveLength(BATCH)
    expect(sessionOf(key).progress).toEqual({ done: 0, total: 25 })
    first.respond(201, created(first))

    const second = await nextCall(2)
    // The first ten slips are already there, before the second batch has answered.
    expect(sessionOf(key).slips).toHaveLength(10)
    expect(sessionOf(key).pending).toHaveLength(15)
    expect(sessionOf(key).progress).toEqual({ done: 10, total: 25 })
    second.respond(201, created(second))
    const third = await nextCall(3)
    expect(third.body!.pupils).toHaveLength(5)
    third.respond(201, created(third))

    expect(await done).toEqual({ created: 25 })
    const session = sessionOf(key)
    expect(session.slips).toHaveLength(25)
    expect(session.slips[0]).toEqual({
      name: 'Pupil Number0',
      signInName: 'pupil.number0@gss-wuse',
      password: 'pw-Pupil-key-0',
      userId: 'id-Pupil-key-0',
    })
    expect(session.pending).toEqual([])
    expect(session.progress).toBeNull()
    // A password is in its slip and nowhere else.
    expect(JSON.stringify(session.results)).not.toContain('pw-')
    expect(session.results.every((row) => row.status === 'created')).toBe(true)
  })

  it('a dropped connection stops it with the unanswered pupils still waiting, and carrying on sends them under the same keys', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(20))
    const first = await nextCall(1)
    first.respond(201, created(first))
    const second = await nextCall(2)
    second.fail()
    expect(await done).toEqual({ created: 10 })

    let session = sessionOf(key)
    expect(session.stopped).toBe('The connection dropped.')
    expect(session.pending.map((row) => row.key)).toEqual(second.body!.pupils.map((p) => p.key))
    expect(session.slips).toHaveLength(10)
    expect(isUnsafeToLeave(session)).toBe(true)

    // Carry on. The server had made those ten before the answer was lost: it says so, and changes nothing.
    const again = startImport(key, COHORT, [])
    const third = await nextCall(3)
    expect(third.body!.pupils.map((p) => p.key)).toEqual(second.body!.pupils.map((p) => p.key))
    third.respond(200, {
      results: third.body!.pupils.map((p) => ({ ...p, status: 'already_created', user_id: `id-${p.key}`, sign_in_name: 'x@gss-wuse' })),
    })
    expect(await again).toEqual({ created: 0 })
    session = sessionOf(key)
    expect(session.pending).toEqual([])
    expect(session.slips).toHaveLength(10)
    expect(session.results.filter((row) => row.status === 'already_created')).toHaveLength(10)
  })

  it('waits when the server says "slow down", then sends the same pupils again', async () => {
    vi.useFakeTimers()
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(3))
    await vi.waitFor(() => expect(server.calls).toHaveLength(1))
    server.calls[0].respond(429, { error: 'Too many requests', retryAfter: 4 })
    await vi.waitFor(() => expect(sessionOf(key).progress?.waitSeconds).toBe(4))
    await vi.advanceTimersByTimeAsync(4000)
    await vi.waitFor(() => expect(server.calls).toHaveLength(2))
    expect(server.calls[1].body).toEqual(server.calls[0].body)
    server.calls[1].respond(201, created(server.calls[1]))
    expect(await done).toEqual({ created: 3 })
    expect(sessionOf(key).slips).toHaveLength(3)
  })

  it('a refusal from the server stops it and says why; rows it would not create are kept as results, not lost', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(2))
    const call = await nextCall(1)
    call.respond(403, { error: 'This organisation has not been approved yet' })
    await done
    expect(sessionOf(key).stopped).toBe('This organisation has not been approved yet')
    expect(sessionOf(key).pending).toHaveLength(2)
    // Stopping for good takes them out of the import and keeps them, as read and under the same keys, as
    // pupils who were not added. Nothing is written back into the text box.
    const waiting = sessionOf(key).pending
    expect(setAsideWaiting(key)).toBe(2)
    expect(sessionOf(key).pending).toEqual([])
    expect(sessionOf(key).stopped).toBeNull()
    expect(sessionOf(key).results).toEqual(
      waiting.map((row) => ({ key: row.key, first_name: row.firstName, last_name: row.lastName, status: 'failed' }))
    )
    expect(isUnsafeToLeave(sessionOf(key))).toBe(false)
    // Trying them again, as the page does it, sends the same keys and the same names.
    const again = retryResults(key, COHORT, (row) => row.status === 'failed')
    const retry = await nextCall(2)
    expect(retry.body!.pupils).toEqual(call.body!.pupils)
    retry.respond(201, created(retry))
    expect(await again).toEqual({ created: 2 })
  })

  it('stopping keeps a pupil who was sent and never answered for apart from one never sent, and will not let them be left out', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(13))
    const first = await nextCall(1)
    first.fail()
    await done
    const sentKeys = first.body!.pupils.map((p) => p.key)

    expect(setAsideWaiting(key)).toBe(13)
    const results = sessionOf(key).results
    // The ten that were on their way may have accounts. The three behind them were never sent.
    expect(results.filter((row) => row.status === 'unanswered').map((row) => row.key)).toEqual(sentKeys)
    expect(results.filter((row) => row.status === 'failed')).toHaveLength(3)
    // The key that finds out lives on this page only.
    expect(isUnsafeToLeave(sessionOf(key))).toBe(true)

    // "Leave them out" takes the never-sent pupils off the page, and leaves the unanswered ones.
    leaveOut(key, () => true)
    expect(sessionOf(key).results.map((row) => row.status)).toEqual(Array(10).fill('unanswered'))

    // Checking again sends the same keys. The server had made them: it says so, and nothing is made twice.
    const again = retryResults(key, COHORT, (row) => row.status === 'unanswered')
    const second = await nextCall(2)
    expect(second.body!.pupils.map((p) => p.key)).toEqual(sentKeys)
    second.respond(200, {
      results: second.body!.pupils.map((p) => ({ ...p, status: 'already_created', user_id: `id-${p.key}`, sign_in_name: 'x@gss-wuse' })),
    })
    expect(await again).toEqual({ created: 0 })
    expect(sessionOf(key).results.map((row) => row.status)).toEqual(Array(10).fill('already_created'))
    expect(isUnsafeToLeave(sessionOf(key))).toBe(false)
  })

  it('a refused retry does not make a pupil whose earlier answer was lost look as if she was never added', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(1, 'Amina'))
    ;(await nextCall(1)).fail()
    await done
    setAsideWaiting(key)
    expect(sessionOf(key).results.map((row) => row.status)).toEqual(['unanswered'])

    // Check again, but the cohort has been closed meanwhile: the whole request is refused.
    const again = retryResults(key, COHORT, () => true)
    ;(await nextCall(2)).respond(400, { error: 'This cohort is no longer accepting members' })
    await again
    expect(sessionOf(key).stopped).toBe('This cohort is no longer accepting members')
    setAsideWaiting(key)
    // The refusal says nothing about the first request. She may still have an account.
    expect(sessionOf(key).results.map((row) => row.status)).toEqual(['unanswered'])
    leaveOut(key, () => true)
    expect(sessionOf(key).results.map((row) => row.key)).toEqual(['Amina-key-0'])
  })

  it('the server\'s "failed" for a pupil is not a clear answer: she may have an account, and keeps "different pupils"', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, [{ key: 'amina-2', firstName: 'Amina', lastName: 'Bello', allowSameName: true, sameNameSeen: 'mark-one' }])
    const first = await nextCall(1)
    // "They are different pupils" goes out with how many of that name the teacher was shown.
    expect(first.body).toEqual({ pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'amina-2', same_name_seen: 'mark-one' }], allow_same_name: true })
    first.respond(200, { results: [{ key: 'amina-2', first_name: 'Amina', last_name: 'Bello', status: 'failed' }] })
    await done
    expect(sessionOf(key).results).toEqual([
      { key: 'amina-2', first_name: 'Amina', last_name: 'Bello', status: 'unanswered', allowSameName: true, same_name_mark: 'mark-one' },
    ])
    expect(isUnsafeToLeave(sessionOf(key))).toBe(true)
    leaveOut(key, () => true)
    expect(sessionOf(key).results).toHaveLength(1)

    const again = retryResults(key, COHORT, () => true)
    const second = await nextCall(2)
    expect(second.body).toEqual({ pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'amina-2', same_name_seen: 'mark-one' }], allow_same_name: true })
    second.respond(200, { results: [{ key: 'amina-2', first_name: 'Amina', last_name: 'Bello', status: 'already_created', user_id: 'id-amina-2', sign_in_name: 'amina.bello2@gss-wuse' }] })
    await again
    expect(sessionOf(key).results.map((row) => row.status)).toEqual(['already_created'])
  })

  it('"they are different pupils" is sent with the number the teacher was shown, and is asked again if the class has changed', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, [{ key: 'amina-2', firstName: 'Amina', lastName: 'Bello', allowSameName: false }])
    const first = await nextCall(1)
    expect(first.body).toEqual({ pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'amina-2' }], allow_same_name: false })
    // The class has one Amina Bello.
    first.respond(200, { results: [{ key: 'amina-2', first_name: 'Amina', last_name: 'Bello', status: 'already_in_class', sign_in_name: 'amina.bello@gss-wuse', same_name_count: 1, same_name_mark: 'mark-one' }] })
    await done

    // The teacher says they are different pupils: sent back with the one she was shown.
    const confirmed = retryResults(key, COHORT, (row) => row.status === 'already_in_class', true)
    const second = await nextCall(2)
    expect(second.body).toEqual({ pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'amina-2', same_name_seen: 'mark-one' }], allow_same_name: true })
    // Meanwhile another request added a second Amina. The server does not stretch the confirmation.
    second.respond(200, { results: [{ key: 'amina-2', first_name: 'Amina', last_name: 'Bello', status: 'already_in_class', sign_in_name: null, same_name_count: 2, same_name_mark: 'mark-two' }] })
    await confirmed
    // She is shown the class as it is now, and has NOT kept her confirmation.
    expect(sessionOf(key).results).toEqual([
      { key: 'amina-2', first_name: 'Amina', last_name: 'Bello', status: 'already_in_class', sign_in_name: null, same_name_count: 2, same_name_mark: 'mark-two' },
    ])
    // Confirming again is a decision about two.
    const again = retryResults(key, COHORT, (row) => row.status === 'already_in_class', true)
    const third = await nextCall(3)
    expect(third.body!.pupils).toEqual([{ first_name: 'Amina', last_name: 'Bello', key: 'amina-2', same_name_seen: 'mark-two' }])
    third.respond(201, created(third))
    expect(await again).toEqual({ created: 1 })
  })

  it('a pupil in a new list is never taken for one an earlier list made: she goes out under her own key, and the earlier notice stays', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(1, 'Amina'))
    const first = await nextCall(1)
    first.respond(200, { results: [{ ...first.body!.pupils[0], status: 'already_created', user_id: 'id-amina', sign_in_name: 'amina.number0@gss-wuse' }] })
    await done
    const notice = sessionOf(key).results
    expect(notice.map((row) => row.status)).toEqual(['already_created'])

    // The next list: ten new pupils, then an Amina Number0. She may be the same pupil or another of
    // the same name: the page does not decide. She waits behind the ten under a key of her own.
    let made = 0
    const list = [...rows(10, 'New').map((row) => ({ firstName: row.firstName, lastName: row.lastName })), { firstName: 'Amina', lastName: 'Number0' }]
    const next = importList(key, COHORT, list, () => `new-${++made}`)
    const second = await nextCall(2)
    expect(second.body!.pupils.map((p) => p.key)).toEqual(Array.from({ length: 10 }, (_, i) => `new-${i + 1}`))
    expect(sessionOf(key).pending).toHaveLength(11)
    expect(sessionOf(key).pending[10]).toEqual({ key: 'new-11', firstName: 'Amina', lastName: 'Number0', allowSameName: false })
    // Its first request is lost, and the teacher stops.
    second.fail()
    await next
    setAsideWaiting(key)
    // The earlier pupil's notice is as it was, and the new one, never sent, is "not added" under her own key.
    expect(sessionOf(key).results.filter((row) => row.status === 'already_created')).toEqual(notice)
    expect(sessionOf(key).results.find((row) => row.key === 'new-11')).toEqual({ key: 'new-11', first_name: 'Amina', last_name: 'Number0', status: 'failed' })
    // The earlier pupil cannot be sent again or left out by the buttons for the others.
    leaveOut(key, () => true)
    expect(sessionOf(key).results.filter((row) => row.status === 'already_created')).toEqual(notice)
    expect(await retryResults(key, COHORT, (row) => row.status === 'already_created')).toEqual({ created: 0 })
    expect(server.calls).toHaveLength(2)
    expect(sessionOf(key).pending).toEqual([])
    expect(sessionOf(key).results.filter((row) => row.status === 'already_created')).toEqual(notice)
  })

  it('nothing new is sent while an import is stopped with pupils waiting', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(11))
    ;(await nextCall(1)).fail()
    await done
    setAsideWaiting(key)
    // Check the ten again; that request is lost too, and the import is stopped with them waiting.
    const again = retryResults(key, COHORT, (row) => row.status === 'unanswered')
    ;(await nextCall(2)).fail()
    await again
    expect(sessionOf(key).pending).toHaveLength(10)

    // "Try this pupil again" for the eleventh, and a new list, do nothing until the teacher carries on or stops.
    expect(await retryResults(key, COHORT, (row) => row.status === 'failed')).toEqual({ created: 0 })
    expect(await importList(key, COHORT, [{ firstName: 'Tobi', lastName: 'Alade' }], () => 'new-1')).toEqual({ created: 0 })
    expect(server.calls).toHaveLength(2)
    expect(sessionOf(key).pending).toHaveLength(10)
    expect(sessionOf(key).results.map((row) => row.status)).toEqual(['failed'])
  })

  it('a new password whose answer is lost takes the old slip off the page and keeps asking', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(2))
    const first = await nextCall(1)
    first.respond(201, created(first))
    await done
    markSaved(key, sessionOf(key).slipsRevision)
    expect(isUnsafeToLeave(sessionOf(key))).toBe(false)

    // The teacher replaces the first pupil's password; the connection drops after the server changed it.
    const pupil = { userId: 'id-Pupil-key-0', name: 'Pupil Number0' }
    const lost = replacePasswords(key, COHORT, [pupil])
    const lostCall = await nextCall(2)
    // While it is on its way her old slip is already off the page, so it cannot be printed; it is kept
    // aside, and the slips still on the page are still the saved ones.
    expect(sessionOf(key).slips.map((slip) => slip.userId)).toEqual(['id-Pupil-key-1'])
    expect(sessionOf(key).onHold.map((held) => held.slip.userId)).toEqual(['id-Pupil-key-0'])
    expect(slipsSaved(sessionOf(key))).toBe(true)
    lostCall.fail()
    expect(await lost).toEqual({ made: 0, failure: 'Could not set a new password' })
    let session = sessionOf(key)
    // Her old slip may no longer work: it stays off the page (aside, marked unsure, until the class
    // says which password she has), and she is listed as needing a new password.
    expect(session.onHold.map((held) => [held.slip.userId, held.unsure])).toEqual([['id-Pupil-key-0', true]])
    expect(session.slips.map((slip) => slip.userId)).toEqual(['id-Pupil-key-1'])
    expect(session.passwordUnknown).toEqual([pupil])
    expect(isUnsafeToLeave(session)).toBe(true)

    // A server error leaves it unknown in the same way; a refusal (4xx) changes nothing.
    const other = { userId: 'id-Pupil-key-1', name: 'Pupil Number1' }
    const refused = replacePasswords(key, COHORT, [other])
    const refusedCall = await nextCall(3)
    expect(sessionOf(key).slips).toEqual([])
    refusedCall.respond(403, { error: 'No' })
    await refused
    // Refused outright: the old password still works, so its slip is back, and it is still a saved one.
    // (The first pupil's unsure slip is not brought back by somebody else's refusal.)
    expect(sessionOf(key).slips.map((slip) => slip.userId)).toEqual(['id-Pupil-key-1'])
    expect(sessionOf(key).onHold.map((held) => held.slip.userId)).toEqual(['id-Pupil-key-0'])
    expect(slipsSaved(sessionOf(key))).toBe(true)
    const broke = replacePasswords(key, COHORT, [other])
    const brokeCall = await nextCall(4)
    // A refusal settles its attempt; the next replacement is a new one.
    expect(attemptOf(brokeCall)).not.toBe(attemptOf(refusedCall))
    brokeCall.respond(500, { error: 'Something went wrong' })
    await broke
    session = sessionOf(key)
    expect(session.slips).toEqual([])
    expect(session.passwordUnknown).toEqual([pupil, other])

    // Asking again settles it.
    const again = replacePasswords(key, COHORT, session.passwordUnknown)
    const fifth = await nextCall(5)
    // Each goes out under the SAME attempt as the request whose answer was lost. The server gives one
    // attempt one password, so if that first request is still running and lands later, it sets this one.
    expect(attemptOf(fifth)).toBe(attemptOf(lostCall))
    fifth.respond(200, { sign_in_name: 'pupil.number0@gss-wuse', password: 'new-0' })
    const sixth = await nextCall(6)
    expect(attemptOf(sixth)).toBe(attemptOf(brokeCall))
    sixth.respond(200, { sign_in_name: 'pupil.number1@gss-wuse', password: 'new-1' })
    expect(await again).toEqual({ made: 2, failure: null })
    // Now that an answer has arrived, the next replacement is a NEW attempt with a new password: a
    // teacher replacing a password that got out must not be handed the same one. (If the first request
    // could still be running, the server makes this one wait: it refuses with how long.)
    const third = replacePasswords(key, COHORT, [pupil])
    const seventh = await nextCall(7)
    expect(attemptOf(seventh)).not.toBe(attemptOf(lostCall))
    // (A refusal that does not say how long to wait, which the server never sends: it is simply a refusal.)
    seventh.respond(409, { error: 'A new password for this pupil was asked for a moment ago. Try again in 70 seconds.' })
    expect(await third).toEqual({ made: 0, failure: 'A new password for this pupil was asked for a moment ago. Try again in 70 seconds.' })
    // Refused outright, so this request changed nothing: the slip is back. (Whether it is still good
    // is for the class to say, the next time it is loaded.)
    expect(sessionOf(key).slips.map((slip) => slip.password).sort()).toEqual(['new-0', 'new-1'])
    expect(sessionOf(key).passwordUnknown).toEqual([])
    session = sessionOf(key)
    expect(session.passwordUnknown).toEqual([])
    // One slip each, with the password the server gave.
    expect(session.slips.map((slip) => slip.password).sort()).toEqual(['new-0', 'new-1'])
    expect(session.onHold).toEqual([])
  })

  it('a new list gets new keys; an earlier pupil who may have an account keeps hers, and one known to have none gives way', async () => {
    const key = sessionKey(someone(), COHORT)
    // Two different pupils called Amina Bello (the teacher had said so), and Ada Obi behind them.
    const done = startImport(key, COHORT, [
      { key: 'amina-1', firstName: 'Amina', lastName: 'Bello', allowSameName: true, sameNameSeen: 'mark-one' },
      { key: 'amina-2', firstName: 'Amina', lastName: 'Bello', allowSameName: true, sameNameSeen: 'mark-one' },
      { key: 'ada-1', firstName: 'Ada', lastName: 'Obi', allowSameName: false },
    ])
    const lost = await nextCall(1)
    expect(lost.body!.pupils.map((p) => p.key)).toEqual(['amina-1', 'amina-2'])
    lost.fail()
    await done
    setAsideWaiting(key)
    expect(sessionOf(key).results).toEqual([
      { key: 'amina-1', first_name: 'Amina', last_name: 'Bello', status: 'unanswered', allowSameName: true, same_name_mark: 'mark-one' },
      { key: 'amina-2', first_name: 'Amina', last_name: 'Bello', status: 'unanswered', allowSameName: true, same_name_mark: 'mark-one' },
      { key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'failed' },
    ])

    // The next list has an Amina Bello, an Ada Obi and a new pupil. All three go out under NEW keys,
    // with nothing said about them. The two Aminas who may have accounts stay on the page with
    // their keys. Ada, who was never sent, has no account for certain: the new Ada takes her place.
    let made = 0
    const next = importList(
      key,
      COHORT,
      [{ firstName: 'AMINA', lastName: 'bello' }, { firstName: 'ada', lastName: 'OBI' }, { firstName: 'Tobi', lastName: 'Alade' }],
      () => `new-${++made}`
    )
    const all = await nextCall(2)
    expect(all.body).toEqual({
      pupils: [
        { first_name: 'AMINA', last_name: 'bello', key: 'new-1' },
        { first_name: 'ada', last_name: 'OBI', key: 'new-2' },
        { first_name: 'Tobi', last_name: 'Alade', key: 'new-3' },
      ],
      allow_same_name: false,
    })
    // One of the earlier Aminas had been made by the request whose answer was lost. The server finds
    // her by NAME and asks; it is not for a key to say the pasted Amina is that pupil.
    const inClass = { user_id: 'id-amina-1', sign_in_name: 'amina.bello@gss-wuse', in_this_class: true }
    all.respond(201, {
      results: [
        { key: 'new-1', first_name: 'AMINA', last_name: 'bello', status: 'already_in_class', sign_in_name: 'amina.bello@gss-wuse', same_name_count: 1, same_name_mark: 'mark-two', matches: [inClass] },
        ...created(all).results.filter((row) => row.key !== 'new-1'),
      ],
    })
    expect(await next).toEqual({ created: 2 })
    const status = () => Object.fromEntries(sessionOf(key).results.map((row) => [row.key, row.status]))
    expect(status()).toEqual({ 'amina-1': 'unanswered', 'amina-2': 'unanswered', 'new-1': 'already_in_class', 'new-2': 'created', 'new-3': 'created' })

    // Another list with the same name in it, before the question was answered: the unanswered
    // question gives way to the new row (which will be asked the same), and nothing else moves.
    const third = importList(key, COHORT, [{ firstName: 'Amina', lastName: 'Bello' }], () => `new-${++made}`)
    const again = await nextCall(3)
    expect(again.body).toEqual({ pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'new-4' }], allow_same_name: false })
    again.respond(200, {
      results: [{ key: 'new-4', first_name: 'Amina', last_name: 'Bello', status: 'already_in_class', sign_in_name: 'amina.bello@gss-wuse', same_name_count: 1, same_name_mark: 'mark-two', matches: [inClass] }],
    })
    expect(await third).toEqual({ created: 0 })
    expect(status()).toEqual({ 'amina-1': 'unanswered', 'amina-2': 'unanswered', 'new-4': 'already_in_class' })

    // "Check again" on an earlier Amina is the explicit retry: her own key, and what was said about her.
    const fourth = retryResults(key, COHORT, (row) => row.key === 'amina-2', false)
    const second = await nextCall(4)
    expect(second.body).toEqual({ pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'amina-2', same_name_seen: 'mark-one' }], allow_same_name: true })
    second.respond(201, created(second))
    expect(await fourth).toEqual({ created: 1 })
    expect(sessionOf(key).slips.map((slip) => slip.userId)).toEqual(['id-new-2', 'id-new-3', 'id-amina-2'])
  })

  it('a second pupil of the same name, pasted after the first one\'s answer was lost, is never given the first one\'s account', async () => {
    const key = sessionKey(someone(), COHORT)
    // The server makes Amina Bello's account, and the answer is lost. The teacher stops the import.
    const done = startImport(key, COHORT, [{ key: 'first-amina', firstName: 'Amina', lastName: 'Bello', allowSameName: false }])
    ;(await nextCall(1)).fail()
    await done
    setAsideWaiting(key)
    expect(sessionOf(key).results).toEqual([{ key: 'first-amina', first_name: 'Amina', last_name: 'Bello', status: 'unanswered' }])
    // She finds Amina in the class below and gives her a password there (the roster, not this import).
    const fromRoster = replacePasswords(key, COHORT, [{ userId: 'id-first-amina', name: 'Amina Bello' }])
    ;(await nextCall(2)).respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'pw-first', revision: 1 })
    expect(await fromRoster).toEqual({ made: 1, failure: null })
    expect(sessionOf(key).slips.map((slip) => [slip.userId, slip.signInName])).toEqual([['id-first-amina', 'amina.bello@gss-wuse']])
    // Later she pastes ANOTHER Amina Bello into the same class.
    const next = importList(key, COHORT, [{ firstName: 'Amina', lastName: 'Bello' }], () => 'second-amina')
    const sent = await nextCall(3)
    // Under a key of her own: the server cannot answer "already created" for the first pupil's key,
    // so the page cannot offer to replace the first pupil's password for the second.
    expect(sent.body).toEqual({ pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'second-amina' }], allow_same_name: false })
    const firstPupil = { user_id: 'id-first-amina', sign_in_name: 'amina.bello@gss-wuse', in_this_class: true }
    sent.respond(200, {
      results: [{ key: 'second-amina', first_name: 'Amina', last_name: 'Bello', status: 'already_in_class', sign_in_name: 'amina.bello@gss-wuse', same_name_count: 1, same_name_mark: 'mark-first', matches: [firstPupil] }],
    })
    await next
    // The teacher is shown the first pupil and asked; the first pupil's own row is still there.
    expect(sessionOf(key).results.map((row) => [row.key, row.status])).toEqual([
      ['first-amina', 'unanswered'],
      ['second-amina', 'already_in_class'],
    ])
    expect(sessionOf(key).results.filter((row) => row.status === 'already_created')).toEqual([])
    // "They are different pupils": a new account, for the second pupil, on the teacher's word about the first.
    const confirmed = retryResults(key, COHORT, (row) => row.key === 'second-amina', true)
    const forced = await nextCall(4)
    expect(forced.body).toEqual({ pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'second-amina', same_name_seen: 'mark-first' }], allow_same_name: true })
    // The second pupil gets an account and a sign-in name of her own.
    forced.respond(201, {
      results: [{ key: 'second-amina', first_name: 'Amina', last_name: 'Bello', status: 'created', user_id: 'id-second-amina', sign_in_name: 'amina.bello2@gss-wuse', password: 'pw-second', revision: 0 }],
    })
    expect(await confirmed).toEqual({ created: 1 })
    const bothSlips = [
      ['id-first-amina', 'amina.bello@gss-wuse', 'pw-first'],
      ['id-second-amina', 'amina.bello2@gss-wuse', 'pw-second'],
    ]
    expect(sessionOf(key).slips.map((slip) => [slip.userId, slip.signInName, slip.password])).toEqual(bothSlips)
    // The first pupil is still to be checked, under her own key. She was made earlier, and her slip is
    // on this page already: nothing more is offered for her, least of all another password, which
    // would stop the slip in the teacher's hand from working.
    const checking = retryResults(key, COHORT, (row) => row.status === 'unanswered')
    const check = await nextCall(5)
    expect(check.body).toEqual({ pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'first-amina' }], allow_same_name: false })
    check.respond(200, { results: [{ key: 'first-amina', first_name: 'Amina', last_name: 'Bello', status: 'already_created', user_id: 'id-first-amina', sign_in_name: 'amina.bello@gss-wuse' }] })
    await checking
    expect(sessionOf(key).results.map((row) => [row.key, row.status])).toEqual([['second-amina', 'created']])
    expect(sessionOf(key).slips.map((slip) => [slip.userId, slip.signInName, slip.password])).toEqual(bothSlips)
    expect(server.calls).toHaveLength(5)
  })

  it('a pupil made earlier with NO slip on this page is still offered a password; the notice goes by the ACCOUNT, not the name', async () => {
    const key = sessionKey(someone(), COHORT)
    // Two different pupils called Ada Obi, both made earlier, neither with a slip here.
    const done = startImport(key, COHORT, [
      { key: 'ada-1', firstName: 'Ada', lastName: 'Obi', allowSameName: false },
      { key: 'ada-2', firstName: 'Ada', lastName: 'Obi', allowSameName: false },
    ])
    const first = await nextCall(1)
    first.respond(200, {
      results: [
        { key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'already_created', user_id: 'id-ada-1', sign_in_name: 'ada.obi@gss-wuse' },
        { key: 'ada-2', first_name: 'Ada', last_name: 'Obi', status: 'already_created', user_id: 'id-ada-2', sign_in_name: 'ada.obi2@gss-wuse' },
      ],
    })
    await done
    expect(sessionOf(key).results.map((row) => row.key)).toEqual(['ada-1', 'ada-2'])
    // The teacher uses "New password" beside the FIRST Ada in the class below, not the button on the notice.
    const fromRoster = replacePasswords(key, COHORT, [{ userId: 'id-ada-1', name: 'Ada Obi' }])
    ;(await nextCall(2)).respond(200, { sign_in_name: 'ada.obi@gss-wuse', password: 'pw-ada-1', revision: 1 })
    await fromRoster
    // She has a slip here now. The notice is about the second Ada alone, who still has none.
    expect(sessionOf(key).slips).toEqual([{ name: 'Ada Obi', signInName: 'ada.obi@gss-wuse', password: 'pw-ada-1', userId: 'id-ada-1', revision: 1 }])
    expect(sessionOf(key).results).toEqual([
      { key: 'ada-2', first_name: 'Ada', last_name: 'Obi', status: 'already_created', user_id: 'id-ada-2', sign_in_name: 'ada.obi2@gss-wuse' },
    ])
  })

  it('a slip that comes back to the page (its replacement was refused) takes the "no password here" notice with it', async () => {
    const key = sessionKey(someone(), COHORT)
    // Ada's import answer is lost; the teacher stops, and gives her a password from the class below.
    const done = startImport(key, COHORT, [{ key: 'ada-1', firstName: 'Ada', lastName: 'Obi', allowSameName: false }])
    ;(await nextCall(1)).fail()
    await done
    setAsideWaiting(key)
    const fromRoster = replacePasswords(key, COHORT, [{ userId: 'id-ada-1', name: 'Ada Obi' }])
    ;(await nextCall(2)).respond(200, { sign_in_name: 'ada.obi@gss-wuse', password: 'pw-ada', revision: 1 })
    await fromRoster
    // Another replacement for her is asked for: her slip is set aside while it is out.
    const second = replacePasswords(key, COHORT, [{ userId: 'id-ada-1', name: 'Ada Obi' }])
    const out = await nextCall(3)
    expect(sessionOf(key).slips).toEqual([])
    // Meanwhile the import row is checked: she was made earlier, and no slip is on the page just now.
    const checking = retryResults(key, COHORT, (row) => row.status === 'unanswered')
    const check = await nextCall(4)
    check.respond(200, { results: [{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'already_created', user_id: 'id-ada-1', sign_in_name: 'ada.obi@gss-wuse' }] })
    await checking
    expect(sessionOf(key).results.map((row) => row.status)).toEqual(['already_created'])
    // The replacement is refused outright: nothing changed, so her slip comes back, and with it on
    // the page she is no longer said to have no password here.
    out.respond(403, { error: 'Only class-list accounts can be given a new password here' })
    await second
    expect(sessionOf(key).slips.map((slip) => slip.password)).toEqual(['pw-ada'])
    expect(sessionOf(key).results).toEqual([])
  })

  it('one request never mixes "same names are different pupils" with pupils that were not confirmed as such', async () => {
    const key = sessionKey(someone(), COHORT)
    const mixed = [...rows(2, 'Plain'), { ...rows(1, 'Forced')[0], allowSameName: true }]
    const done = startImport(key, COHORT, mixed)
    const first = await nextCall(1)
    expect(first.body).toMatchObject({ allow_same_name: false })
    expect(first.body!.pupils).toHaveLength(2)
    first.respond(201, created(first))
    const second = await nextCall(2)
    expect(second.body).toMatchObject({ allow_same_name: true })
    expect(second.body!.pupils).toHaveLength(1)
    second.respond(201, created(second))
    await done
  })
})

describe('slips belong to the person who made them', () => {
  it('signing out in the middle of an import cancels its request, sends nothing more, and throws its answer away', async () => {
    const person = someone()
    const key = sessionKey(person, COHORT)
    const done = startImport(key, COHORT, rows(20))
    const first = await nextCall(1)
    first.respond(201, created(first))
    const second = await nextCall(2)
    expect(sessionOf(key).slips).toHaveLength(10)

    signedInPersonChanged(null)
    expect(second.signal?.aborted).toBe(true)
    expect(sessionOf(key).slips).toEqual([])
    expect(sessionOf(key).pending).toEqual([])
    expect(await done).toEqual({ created: 10 })
    expect(server.calls).toHaveLength(2)
    // Nothing of it comes back.
    expect(isUnsafeToLeave(sessionOf(key))).toBe(false)
  })

  it('an answer that arrives after signing out and back in is not written into the new session', async () => {
    const person = someone()
    const key = sessionKey(person, COHORT)
    const old = startImport(key, COHORT, rows(3, 'Old'))
    const first = await nextCall(1)

    // The same person signs out and back in, and starts a new import for the same cohort.
    signedInPersonChanged(null)
    signedInPersonChanged(person)
    const fresh = startImport(key, COHORT, rows(2, 'New'))
    const second = await nextCall(2)
    expect(second.body!.pupils.map((p) => p.first_name)).toEqual(['New', 'New'])

    // The old request was cancelled.
    expect(first.signal?.aborted).toBe(true)
    await old
    expect(sessionOf(key).slips).toEqual([])
    expect(sessionOf(key).pending.map((row) => row.firstName)).toEqual(['New', 'New'])

    second.respond(201, created(second))
    expect(await fresh).toEqual({ created: 2 })
    expect(sessionOf(key).slips.map((slip) => slip.name)).toEqual(['New Number0', 'New Number1'])
    // The old import sent nothing further.
    expect(server.calls).toHaveLength(2)
  })

  it('an answer that arrives although its request was cancelled is still thrown away', async () => {
    server.ignoreCancel = true
    const person = someone()
    const key = sessionKey(person, COHORT)
    const old = startImport(key, COHORT, rows(3, 'Old'))
    const first = await nextCall(1)
    signedInPersonChanged(null)
    signedInPersonChanged(person)
    const fresh = startImport(key, COHORT, rows(2, 'New'))
    const second = await nextCall(2)

    // The old import's answer is delivered in full, passwords and all, after the new session has begun.
    first.respond(201, created(first))
    expect(await old).toEqual({ created: 0 })
    expect(sessionOf(key).slips).toEqual([])
    expect(sessionOf(key).pending.map((row) => row.firstName)).toEqual(['New', 'New'])
    expect(sessionOf(key).progress).toEqual({ done: 0, total: 2 })

    second.respond(201, created(second))
    expect(await fresh).toEqual({ created: 2 })
    expect(sessionOf(key).slips.map((slip) => slip.name)).toEqual(['New Number0', 'New Number1'])
    expect(server.calls).toHaveLength(2)
  })

  it('someone else signing in drops the first person\'s sessions and leaves their own alone', async () => {
    const first = someone()
    const second = someone()
    const firstKey = sessionKey(first, COHORT)
    const secondKey = sessionKey(second, COHORT)
    const one = startImport(firstKey, COHORT, rows(1, 'First'))
    ;(await nextCall(1)).respond(201, created(server.calls[0]))
    await one
    const two = startImport(secondKey, COHORT, rows(1, 'Second'))
    ;(await nextCall(2)).respond(201, created(server.calls[1]))
    await two

    signedInPersonChanged(second)
    expect(sessionOf(firstKey).slips).toEqual([])
    expect(sessionOf(secondKey).slips).toHaveLength(1)
    // The same person's token being renewed changes nothing.
    signedInPersonChanged(second)
    expect(sessionOf(secondKey).slips).toHaveLength(1)
  })

  it('after signing out and back in, a new password still reaches the page', async () => {
    const person = someone()
    const key = sessionKey(person, COHORT)
    // A teacher (who cannot import) replaces a password, signs out, signs back in, and replaces another.
    const before = replacePasswords(key, COHORT, [{ userId: 'pupil-a', name: 'Amina Bello' }])
    ;(await nextCall(1)).respond(200, { user_id: 'pupil-a', sign_in_name: 'amina.bello@gss-wuse', password: 'first-new' })
    expect(await before).toEqual({ made: 1, failure: null })
    signedInPersonChanged(null)
    signedInPersonChanged(person)
    expect(sessionOf(key).slips).toEqual([])

    const after = replacePasswords(key, COHORT, [{ userId: 'pupil-b', name: 'Chinedu Okafor' }])
    const call = await nextCall(2)
    expect(call.url).toBe(`/api/cohorts/${COHORT}/class-list/pupil-b/password`)
    call.respond(200, { user_id: 'pupil-b', sign_in_name: 'chinedu.okafor@gss-wuse', password: 'second-new' })
    expect(await after).toEqual({ made: 1, failure: null })
    expect(sessionOf(key).slips).toEqual([
      { name: 'Chinedu Okafor', signInName: 'chinedu.okafor@gss-wuse', password: 'second-new', userId: 'pupil-b' },
    ])
  })

  it('a run of password replacements stops when its person signs out: it never carries on under whoever signs in next', async () => {
    const person = someone()
    const next = someone()
    const key = sessionKey(person, COHORT)
    const pupils = ['a', 'b', 'c'].map((id) => ({ userId: `pupil-${id}`, name: `Pupil ${id}`, resultKey: `key-${id}` }))
    const done = replacePasswords(key, COHORT, pupils)
    const first = await nextCall(1)
    expect(sessionOf(key).replacingFor).toEqual(['pupil-a', 'pupil-b', 'pupil-c'])
    expect(isUnsafeToLeave(sessionOf(key))).toBe(true)

    // Another member of staff signs in on the same computer while the first answer is still out.
    signedInPersonChanged(next)
    expect(first.signal?.aborted).toBe(true)
    expect(await done).toEqual({ made: 0, failure: 'Could not set a new password' })
    // Pupils b and c were never asked about, under anybody's sign-in.
    expect(server.calls).toHaveLength(1)
    expect(sessionOf(key).slips).toEqual([])
    expect(sessionOf(sessionKey(next, COHORT)).slips).toEqual([])
  })

  it('replacements for pupils whose slips were lost: each slip is kept as it arrives, the first refusal stops the run', async () => {
    const key = sessionKey(someone(), COHORT)
    const done0 = startImport(key, COHORT, rows(3))
    const import0 = await nextCall(1)
    import0.respond(200, {
      results: import0.body!.pupils.map((p) => ({ ...p, status: 'already_created', user_id: `id-${p.key}`, sign_in_name: 'x@gss-wuse' })),
    })
    await done0
    const missing = sessionOf(key).results
    expect(missing).toHaveLength(3)

    const done = replacePasswords(key, COHORT, missing.map((row) => ({ userId: row.user_id!, name: 'A Pupil', resultKey: row.key })))
    ;(await nextCall(2)).respond(200, { sign_in_name: 'one@gss-wuse', password: 'pw-one' })
    await until(() => sessionOf(key).slips.length === 1)
    // The pupil who now has a slip is no longer listed as missing one.
    expect(sessionOf(key).results).toHaveLength(2)
    ;(await nextCall(3)).respond(403, { error: 'Only class-list accounts can be given a new password here' })
    expect(await done).toEqual({ made: 1, failure: 'Only class-list accounts can be given a new password here' })
    expect(server.calls).toHaveLength(3)
    expect(sessionOf(key).slips.map((slip) => slip.password)).toEqual(['pw-one'])
    expect(sessionOf(key).results).toHaveLength(2)
    expect(sessionOf(key).replacingFor).toEqual([])
    forgetResults(key, () => true)
    expect(sessionOf(key).results).toEqual([])
  })

  it('one new password at a time per pupil: a second request for the same pupil is not sent while the first is out', async () => {
    const key = sessionKey(someone(), COHORT)
    const pupilA = { userId: 'pupil-a', name: 'Amina Bello' }
    const first = replacePasswords(key, COHORT, [pupilA])
    const call = await nextCall(1)
    expect(sessionOf(key).replacingFor).toEqual(['pupil-a'])

    // The button pressed again (the panel was taken off screen and came back), and a run that includes her.
    expect(await replacePasswords(key, COHORT, [pupilA])).toEqual({ made: 0, failure: ALREADY_ON_ITS_WAY })
    const run = replacePasswords(key, COHORT, [pupilA, { userId: 'pupil-b', name: 'Chinedu Okafor' }])
    const second = await nextCall(2)
    // Only the other pupil was asked for. Two answers for Amina cannot cross, because there is only one.
    expect(second.url).toContain('/pupil-b/password')
    expect(server.calls.filter((c) => c.url.includes('/pupil-a/'))).toHaveLength(1)

    second.respond(200, { sign_in_name: 'chinedu.okafor@gss-wuse', password: 'for-chinedu' })
    await run
    call.respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'the-one-that-works' })
    expect(await first).toEqual({ made: 1, failure: null })
    expect(sessionOf(key).slips.find((slip) => slip.signInName === 'amina.bello@gss-wuse')!.password).toBe('the-one-that-works')
    expect(sessionOf(key).replacingFor).toEqual([])
    // Once it is in, she can be given another.
    const again = replacePasswords(key, COHORT, [pupilA])
    ;(await nextCall(3)).respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'newer' })
    expect(await again).toEqual({ made: 1, failure: null })
  })

  it('a run that has finished with one pupil does not let go of a later request\'s hold on that pupil', async () => {
    const key = sessionKey(someone(), COHORT)
    const amina = { userId: 'pupil-a', name: 'Amina Bello' }
    const chinedu = { userId: 'pupil-b', name: 'Chinedu Okafor' }
    // The same pupil listed twice is asked for once.
    const batch = replacePasswords(key, COHORT, [amina, chinedu, amina])
    ;(await nextCall(1)).respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'amina-1' })
    const forChinedu = await nextCall(2)
    expect(sessionOf(key).replacingFor).toEqual(['pupil-b'])

    // While Chinedu's is still out, the teacher asks for another password for Amina.
    const second = replacePasswords(key, COHORT, [amina])
    const aminaAgain = await nextCall(3)
    expect(sessionOf(key).replacingFor.sort()).toEqual(['pupil-a', 'pupil-b'])

    // The batch finishes. Amina is still held by the later request: a third one for her is not sent.
    forChinedu.respond(200, { sign_in_name: 'chinedu.okafor@gss-wuse', password: 'chinedu-1' })
    expect(await batch).toEqual({ made: 2, failure: null })
    expect(sessionOf(key).replacingFor).toEqual(['pupil-a'])
    expect(await replacePasswords(key, COHORT, [amina])).toEqual({ made: 0, failure: ALREADY_ON_ITS_WAY })
    expect(server.calls).toHaveLength(3)

    aminaAgain.respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'amina-2' })
    await second
    expect(sessionOf(key).replacingFor).toEqual([])
    expect(sessionOf(key).slips.find((slip) => slip.userId === 'pupil-a')!.password).toBe('amina-2')
  })

  it('a pupil in two of a teacher\'s cohorts: one new password at a time between them, and the older slip is taken away', async () => {
    const person = someone()
    const maths = sessionKey(person, 'cohort-maths')
    const english = sessionKey(person, 'cohort-english')
    const amina = { userId: 'pupil-a', name: 'Amina Bello' }

    const inMaths = replacePasswords(maths, 'cohort-maths', [amina])
    const first = await nextCall(1)
    // The same pupil, the other cohort, while the first is still out: nothing is sent.
    expect(await replacePasswords(english, 'cohort-english', [amina])).toEqual({ made: 0, failure: ALREADY_ON_ITS_WAY })
    expect(server.calls).toHaveLength(1)
    first.respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'from-maths' })
    await inMaths
    markSaved(maths, sessionOf(maths).slipsRevision)
    expect(sessionOf(maths).slips.map((slip) => slip.password)).toEqual(['from-maths'])

    // Later, a new password from the other cohort. The slip in the first cohort no longer works, so it goes.
    const inEnglish = replacePasswords(english, 'cohort-english', [amina])
    ;(await nextCall(2)).respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'from-english' })
    await inEnglish
    expect(sessionOf(english).slips.map((slip) => slip.password)).toEqual(['from-english'])
    expect(sessionOf(maths).slips).toEqual([])
    expect(isUnsafeToLeave(sessionOf(maths))).toBe(false)
    expect(isUnsafeToLeave(sessionOf(english))).toBe(true)

    // Another person's holds are their own. While this teacher has one out for Amina, a colleague's goes out too.
    const mine = replacePasswords(english, 'cohort-english', [amina])
    const mineOut = await nextCall(3)
    const colleague = sessionKey(someone(), 'cohort-maths')
    const theirs = replacePasswords(colleague, 'cohort-maths', [amina])
    const theirsOut = await nextCall(4)
    expect(server.calls).toHaveLength(4)
    theirsOut.respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'from-colleague' })
    await theirs
    // The colleague's new password has not touched this teacher's page. Their own slip is off the page
    // only because their own replacement is on its way (it is kept aside, not thrown away).
    expect(sessionOf(english).slips).toEqual([])
    expect(sessionOf(english).onHold.map((held) => held.slip.password)).toEqual(['from-english'])
    mineOut.respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'from-english-again' })
    await mine
    // And nothing of the colleague's touches this teacher's slips.
    expect(sessionOf(english).slips.map((slip) => slip.password)).toEqual(['from-english-again'])
    expect(sessionOf(colleague).slips.map((slip) => slip.password)).toEqual(['from-colleague'])
  })

  it('a request that never left the computer changed nothing: the slip comes back, and the pupil was not sent', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(1))
    const first = await nextCall(1)
    first.respond(201, created(first))
    await done
    const before = sessionOf(key).slips

    // The sign-in service did not answer while the token was being renewed: nothing was sent.
    const replace = replacePasswords(key, COHORT, [{ userId: 'id-Pupil-key-0', name: 'Pupil Number0' }])
    ;(await nextCall(2)).failBeforeSending()
    expect(await replace).toEqual({ made: 0, failure: 'Could not set a new password' })
    expect(sessionOf(key).slips).toEqual(before)
    expect(sessionOf(key).passwordUnknown).toEqual([])

    // The same for an import: a pupil whose request never went out is "not added", not "may exist".
    const more = startImport(key, COHORT, rows(1, 'Later'))
    ;(await nextCall(3)).failBeforeSending()
    await more
    setAsideWaiting(key)
    expect(sessionOf(key).results.find((row) => row.key === 'Later-key-0')!.status).toBe('failed')
  })

  it('a slip is good only while the class says the pupil still has the password it came with', async () => {
    const person = someone()
    const maths = sessionKey(person, 'cohort-maths')
    const english = sessionKey(person, 'cohort-english')
    // Two pupils made in maths; the server names the attempt each starting password counts as.
    const done = startImport(maths, 'cohort-maths', rows(2))
    const first = await nextCall(1)
    first.respond(201, { results: created(first).results.map((row) => ({ ...row, revision: 0 })) })
    await done
    expect(sessionOf(maths).slips.map((slip) => slip.revision)).toEqual([0, 0])
    // And a slip for the first pupil in english too, from a replacement there.
    const inEnglish = replacePasswords(english, 'cohort-english', [{ userId: 'id-Pupil-key-0', name: 'Pupil Number0' }])
    ;(await nextCall(2)).respond(200, { sign_in_name: 'pupil.number0@gss-wuse', password: 'from-english', revision: 1 })
    await inEnglish
    // (That replacement retired the maths slip for her: it carried the older password.)
    expect(sessionOf(maths).slips.map((slip) => slip.revision)).toEqual([0])
    markSaved(maths, sessionOf(maths).slipsRevision)

    // The class is loaded. A colleague has since given both pupils another password.
    const asOf = slipsAsOf()
    const theClass = [
      { user_id: 'id-Pupil-key-0', current_revision: 2 },
      { user_id: 'id-Pupil-key-1', current_revision: 1 },
    ]
    // While that class was on its way back, this page made a NEW password for the second pupil.
    const newer = replacePasswords(maths, 'cohort-maths', [{ userId: 'id-Pupil-key-1', name: 'Pupil Number1' }])
    ;(await nextCall(3)).respond(200, { sign_in_name: 'pupil.number1@gss-wuse', password: 'newest', revision: 2 })
    await newer

    reconcileSlips(maths, asOf, theClass)
    // The english slip no longer works: gone, and she is named. The slip made after the class was
    // asked for is newer than that class, and stays.
    expect(sessionOf(english).slips).toEqual([])
    expect(sessionOf(english).replacedElsewhere).toEqual(['Pupil Number0 (pupil.number0@gss-wuse)'])
    expect(sessionOf(maths).slips.map((slip) => slip.password)).toEqual(['newest'])
    expect(sessionOf(maths).replacedElsewhere).toEqual([])

    // The next load of the class knows the newest revision: nothing changes.
    reconcileSlips(maths, slipsAsOf(), [{ user_id: 'id-Pupil-key-1', current_revision: 2 }, { user_id: 'someone-else', current_revision: 7 }])
    expect(sessionOf(maths).slips.map((slip) => slip.password)).toEqual(['newest'])
    // One that names NO attempt for her (she changed her password herself) takes the slip away.
    reconcileSlips(maths, slipsAsOf(), [{ user_id: 'id-Pupil-key-1', current_revision: null }])
    expect(sessionOf(maths).slips).toEqual([])
    expect(sessionOf(maths).replacedElsewhere).toEqual(['Pupil Number1 (pupil.number1@gss-wuse)'])
    forgetReplacedElsewhere(maths)
    expect(sessionOf(maths).replacedElsewhere).toEqual([])
  })

  it('a slip the class says is still good comes back, and takes the "no password here" notice with it', async () => {
    const key = sessionKey(someone(), COHORT)
    // Ada's import answer is lost; the teacher stops, and gives her a password from the class below.
    const done = startImport(key, COHORT, [{ key: 'ada-1', firstName: 'Ada', lastName: 'Obi', allowSameName: false }])
    ;(await nextCall(1)).fail()
    await done
    setAsideWaiting(key)
    const fromRoster = replacePasswords(key, COHORT, [{ userId: 'id-ada-1', name: 'Ada Obi' }])
    ;(await nextCall(2)).respond(200, { sign_in_name: 'ada.obi@gss-wuse', password: 'pw-ada', revision: 1 })
    await fromRoster
    // Another replacement for her gets no answer at all: her slip is set aside, and may or may not still work.
    const lost = replacePasswords(key, COHORT, [{ userId: 'id-ada-1', name: 'Ada Obi' }])
    ;(await nextCall(3)).fail()
    await lost
    expect(sessionOf(key).slips).toEqual([])
    expect(sessionOf(key).passwordUnknown.map((one) => one.userId)).toEqual(['id-ada-1'])
    // The import row is checked: she was made earlier, and no slip is on the page just now.
    const checking = retryResults(key, COHORT, (row) => row.status === 'unanswered')
    const check = await nextCall(4)
    check.respond(200, { results: [{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'already_created', user_id: 'id-ada-1', sign_in_name: 'ada.obi@gss-wuse' }] })
    await checking
    expect(sessionOf(key).results.map((row) => row.status)).toEqual(['already_created'])
    // The class is loaded and still names revision 1 for her: the lost replacement never went through.
    // Her slip is back, and with it on the page nothing says she has no password here.
    reconcileSlips(key, slipsAsOf(), [{ user_id: 'id-ada-1', current_revision: 1 }])
    expect(sessionOf(key).slips.map((slip) => [slip.userId, slip.password])).toEqual([['id-ada-1', 'pw-ada']])
    expect(sessionOf(key).results).toEqual([])
    expect(sessionOf(key).passwordUnknown).toEqual([])
  })

  it('a slip set aside for a replacement that got no clear answer comes back if the class says the password never changed', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(2))
    const first = await nextCall(1)
    first.respond(201, { results: created(first).results.map((row) => ({ ...row, revision: 0 })) })
    await done
    markSaved(key, sessionOf(key).slipsRevision)

    // Two replacements, each with no clear answer (the sign-in service refused one; the other's answer was lost).
    const refusedByAuth = replacePasswords(key, COHORT, [{ userId: 'id-Pupil-key-0', name: 'Pupil Number0' }])
    ;(await nextCall(2)).respond(500, { error: 'Could not set a new password. Please try again.' })
    await refusedByAuth
    const lost = replacePasswords(key, COHORT, [{ userId: 'id-Pupil-key-1', name: 'Pupil Number1' }])
    ;(await nextCall(3)).fail()
    await lost
    expect(sessionOf(key).slips).toEqual([])
    expect(sessionOf(key).passwordUnknown.map((one) => one.userId)).toEqual(['id-Pupil-key-0', 'id-Pupil-key-1'])

    // The class is loaded. For the first pupil it still names revision 0: her password never changed,
    // the slip that was set aside is good, and it is back on the page, still a saved one. For the
    // second it names nothing she has a slip for (the change went through): that slip is gone for good.
    reconcileSlips(key, slipsAsOf(), [
      { user_id: 'id-Pupil-key-0', current_revision: 0 },
      { user_id: 'id-Pupil-key-1', current_revision: null },
    ])
    const session = sessionOf(key)
    expect(session.slips.map((slip) => [slip.userId, slip.password])).toEqual([['id-Pupil-key-0', 'pw-Pupil-key-0']])
    expect(session.onHold).toEqual([])
    expect(slipsSaved(session)).toBe(true)
    // Only the second still needs a new password.
    expect(session.passwordUnknown.map((one) => one.userId)).toEqual(['id-Pupil-key-1'])
  })

  it('a slip for a pupil who is no longer in this class cannot be checked here, and does not stay ready', async () => {
    const person = someone()
    const maths = sessionKey(person, 'cohort-maths')
    const english = sessionKey(person, 'cohort-english')
    const done = startImport(maths, 'cohort-maths', rows(2))
    const first = await nextCall(1)
    first.respond(201, { results: created(first).results.map((row) => ({ ...row, revision: 0 })) })
    await done
    // The same person has a slip for another pupil in english.
    const inEnglish = replacePasswords(english, 'cohort-english', [{ userId: 'pupil-e', name: 'Efe Okoro' }])
    ;(await nextCall(2)).respond(200, { sign_in_name: 'efe.okoro@gss-wuse', password: 'english-pw', revision: 1 })
    await inEnglish

    // The maths class is loaded. A colleague has taken the first pupil out of maths (after giving her
    // another password); the class lists only the second.
    reconcileSlips(maths, slipsAsOf(), [{ user_id: 'id-Pupil-key-1', current_revision: 0 }])
    expect(sessionOf(maths).slips.map((slip) => slip.userId)).toEqual(['id-Pupil-key-1'])
    expect(sessionOf(maths).leftClass).toEqual(['Pupil Number0 (pupil.number0@gss-wuse)'])
    expect(sessionOf(maths).replacedElsewhere).toEqual([])
    // The english slip is for a pupil the maths class says nothing about: it is not touched.
    expect(sessionOf(english).slips.map((slip) => slip.password)).toEqual(['english-pw'])
    forgetReplacedElsewhere(maths)
    expect(sessionOf(maths).leftClass).toEqual([])
  })

  it('the same-name question shows, for each name, the number the teacher is confirming against, and where they are', () => {
    expect(
      sameNameLines([
        {
          key: 'a',
          first_name: 'Amina',
          last_name: 'Bello',
          status: 'already_in_class',
          same_name_count: 1,
          matches: [{ user_id: 'u1', sign_in_name: 'amina.bello@gss-wuse', in_this_class: true }],
        },
        {
          key: 'b',
          first_name: 'Chinedu',
          last_name: 'Okafor',
          status: 'already_in_class',
          same_name_count: 2,
          matches: [
            { user_id: 'u2', sign_in_name: 'chinedu.okafor@gss-wuse', in_this_class: true },
            { user_id: 'u3', sign_in_name: 'chinedu.okafor2@gss-wuse', in_this_class: false },
          ],
        },
        {
          key: 'c',
          first_name: 'Ada',
          last_name: 'Obi',
          status: 'already_in_class',
          same_name_count: 1,
          matches: [{ user_id: 'u4', sign_in_name: 'ada.obi@gss-wuse', in_this_class: false }],
        },
        // Someone in the class under this name with their own email address: counted, and not a school account.
        { key: 'd', first_name: 'Zainab', last_name: 'Musa', status: 'already_in_class', same_name_count: 1, matches: [] },
        // One of each: a member here with their own email, and a school account from another class.
        {
          key: 'e',
          first_name: 'Ngozi',
          last_name: 'Eze',
          status: 'already_in_class',
          same_name_count: 2,
          matches: [{ user_id: 'u5', sign_in_name: 'ngozi.eze@gss-wuse', in_this_class: false }],
        },
      ])
    ).toEqual([
      'Amina Bello: 1 person of this name already in this class.',
      'Chinedu Okafor: 2 people of this name already in this class or with a school account from another class.',
      'Ada Obi: 1 person of this name already with a school account from another class.',
      'Zainab Musa: 1 person of this name already in this class.',
      'Ngozi Eze: 2 people of this name already in this class or with a school account from another class.',
    ])
  })

  it('"the same pupil": the account they already have is put in this class, under the pupil\'s own key, and nothing is made', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, [{ key: 'ada-1', firstName: 'Ada', lastName: 'Obi', allowSameName: false }])
    const first = await nextCall(1)
    const elsewhere = { user_id: 'u-ada', sign_in_name: 'ada.obi@gss-wuse', in_this_class: false }
    const here = { user_id: 'u-other', sign_in_name: 'ada.obi2@gss-wuse', in_this_class: true }
    first.respond(200, {
      results: [{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'already_in_class', sign_in_name: null, same_name_count: 2, matches: [elsewhere, here] }],
    })
    await done

    // Only an account the server offered, and one that is not already in this class.
    expect(await addExisting(key, COHORT, 'ada-1', 'u-someone-else')).toEqual({ created: 0 })
    expect(await addExisting(key, COHORT, 'ada-1', 'u-other')).toEqual({ created: 0 })
    expect(server.calls).toHaveLength(1)

    const adding = addExisting(key, COHORT, 'ada-1', 'u-ada')
    const second = await nextCall(2)
    expect(second.body).toEqual({ pupils: [{ first_name: 'Ada', last_name: 'Obi', key: 'ada-1', existing_user_id: 'u-ada' }], allow_same_name: false })
    second.respond(200, { results: [{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'added_existing', user_id: 'u-ada', sign_in_name: 'ada.obi@gss-wuse' }] })
    expect(await adding).toEqual({ created: 0 })
    // Settled: no account was made, so there is no slip, and nothing is owed. The class is looked at again.
    expect(sessionOf(key).results.map((row) => row.status)).toEqual(['added_existing'])
    expect(sessionOf(key).slips).toEqual([])
    expect(isUnsafeToLeave(sessionOf(key))).toBe(false)
    expect(sessionOf(key).rosterRevision).toBeGreaterThan(0)
    // The next list clears it, like an account made.
    const next = importList(key, COHORT, [{ firstName: 'Tobi', lastName: 'Alade' }], () => 'new-1')
    const third = await nextCall(3)
    third.respond(201, created(third))
    await next
    expect(sessionOf(key).results.map((row) => row.key)).toEqual(['new-1'])
  })

  it('"the same pupil", said before an answer was lost, is said again when the pupil is sent again', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, [{ key: 'ada-1', firstName: 'Ada', lastName: 'Obi', allowSameName: false }])
    const first = await nextCall(1)
    const elsewhere = { user_id: 'u-ada', sign_in_name: 'ada.obi@gss-wuse', in_this_class: false }
    first.respond(200, {
      results: [{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'already_in_class', sign_in_name: null, same_name_count: 1, same_name_mark: 'm', matches: [elsewhere] }],
    })
    await done
    const adding = addExisting(key, COHORT, 'ada-1', 'u-ada')
    ;(await nextCall(2)).fail()
    await adding
    setAsideWaiting(key)
    // She may have been added: she cannot be left out, and what the teacher chose is kept with her.
    expect(sessionOf(key).results).toEqual([{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'unanswered', existingUserId: 'u-ada' }])
    const again = retryResults(key, COHORT, (row) => row.status === 'unanswered')
    const third = await nextCall(3)
    expect(third.body).toEqual({ pupils: [{ first_name: 'Ada', last_name: 'Obi', key: 'ada-1', existing_user_id: 'u-ada' }], allow_same_name: false })
    third.respond(200, { results: [{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'added_existing', user_id: 'u-ada', sign_in_name: 'ada.obi@gss-wuse' }] })
    await again
    expect(sessionOf(key).results.map((row) => row.status)).toEqual(['added_existing'])
  })

  it('a fresh list does not inherit "they are different pupils" from an earlier one', async () => {
    const key = sessionKey(someone(), COHORT)
    // The teacher said a second Amina Bello is a different pupil; the class was full.
    const done = startImport(key, COHORT, [{ key: 'amina-2', firstName: 'Amina', lastName: 'Bello', allowSameName: true, sameNameSeen: 'mark-one' }])
    const first = await nextCall(1)
    first.respond(200, { results: [{ key: 'amina-2', first_name: 'Amina', last_name: 'Bello', status: 'class_full' }] })
    await done
    expect(sessionOf(key).results).toEqual([
      { key: 'amina-2', first_name: 'Amina', last_name: 'Bello', status: 'class_full', allowSameName: true, same_name_mark: 'mark-one' },
    ])
    // Later a seat is free, and the teacher pastes a list with "Amina Bello" in it (the first Amina,
    // as it happens). It goes out under a new key, WITHOUT the earlier confirmation, and takes the
    // place of the row that was waiting for a seat (nothing was made under that one).
    const next = importList(key, COHORT, [{ firstName: 'Amina', lastName: 'Bello' }], () => 'new-1')
    const second = await nextCall(2)
    expect(second.body).toEqual({ pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'new-1' }], allow_same_name: false })
    second.respond(200, {
      results: [{ key: 'new-1', first_name: 'Amina', last_name: 'Bello', status: 'already_in_class', sign_in_name: 'amina.bello@gss-wuse', same_name_count: 1, same_name_mark: 'mark-one', matches: [] }],
    })
    await next
    // The teacher is asked, about this list, once.
    expect(sessionOf(key).results.map((row) => [row.key, row.status, row.allowSameName])).toEqual([['new-1', 'already_in_class', undefined]])
    // "Try again" on the SAME outstanding row, by contrast, keeps what was said about it.
    const other = sessionKey(someone(), COHORT)
    const begun = startImport(other, COHORT, [{ key: 'amina-3', firstName: 'Amina', lastName: 'Bello', allowSameName: true, sameNameSeen: 'mark-one' }])
    const third = await nextCall(3)
    third.respond(200, { results: [{ key: 'amina-3', first_name: 'Amina', last_name: 'Bello', status: 'class_full' }] })
    await begun
    const retried = retryResults(other, COHORT, (row) => row.status === 'class_full')
    const fourth = await nextCall(4)
    expect(fourth.body).toEqual({ pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'amina-3', same_name_seen: 'mark-one' }], allow_same_name: true })
    fourth.respond(201, created(fourth))
    await retried
  })

  it('"the same pupil" who has completed the class is not shown as added, and the notice can be read and put away', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, [{ key: 'ada-1', firstName: 'Ada', lastName: 'Obi', allowSameName: false }])
    const first = await nextCall(1)
    const elsewhere = { user_id: 'u-ada', sign_in_name: 'ada.obi@gss-wuse', in_this_class: false }
    first.respond(200, {
      results: [{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'already_in_class', sign_in_name: null, same_name_count: 1, same_name_mark: 'm', matches: [elsewhere] }],
    })
    await done
    const adding = addExisting(key, COHORT, 'ada-1', 'u-ada')
    const second = await nextCall(2)
    second.respond(200, { results: [{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'completed', user_id: 'u-ada', sign_in_name: 'ada.obi@gss-wuse' }] })
    expect(await adding).toEqual({ created: 0 })
    // A clear answer, and not "added": it stays on the page until the teacher has read it.
    expect(sessionOf(key).results).toEqual([{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'completed', user_id: 'u-ada', sign_in_name: 'ada.obi@gss-wuse' }])
    expect(sessionOf(key).slips).toEqual([])
    // It is not sent again by "Check again", and "OK" puts it away.
    expect(await retryResults(key, COHORT, (row) => row.status === 'unanswered')).toEqual({ created: 0 })
    expect(server.calls).toHaveLength(2)
    leaveOut(key, (row) => row.status === 'completed')
    expect(sessionOf(key).results).toEqual([])
  })

  it('"the same pupil" whose account no longer has the name: the choice is dropped and the teacher is asked again', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, [{ key: 'ada-1', firstName: 'Ada', lastName: 'Obi', allowSameName: false }])
    const first = await nextCall(1)
    const elsewhere = { user_id: 'u-ada', sign_in_name: 'ada.obi@gss-wuse', in_this_class: false }
    first.respond(200, {
      results: [{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'already_in_class', sign_in_name: null, same_name_count: 1, same_name_mark: 'm', matches: [elsewhere] }],
    })
    await done
    // The name on that account is changed before the teacher's choice arrives: the server does
    // nothing and says who has the name now. Nobody does.
    const adding = addExisting(key, COHORT, 'ada-1', 'u-ada')
    const second = await nextCall(2)
    expect(second.body!.pupils[0]).toMatchObject({ key: 'ada-1', existing_user_id: 'u-ada' })
    second.respond(200, {
      results: [{ key: 'ada-1', first_name: 'Ada', last_name: 'Obi', status: 'already_in_class', sign_in_name: null, same_name_count: 0, same_name_mark: '', matches: [], stale_match: true }],
    })
    await adding
    const [row] = sessionOf(key).results
    expect(row).toMatchObject({ status: 'already_in_class', stale_match: true, same_name_count: 0 })
    // The choice that can never work is not kept.
    expect(row.existingUserId).toBeUndefined()
    expect(sameNameLines([row])).toEqual([
      'Ada Obi: the account you chose no longer has this name, and nobody else of this name has a school account or a place in this class.',
    ])
    // The teacher finishes: "a different pupil" goes out WITHOUT the account, about the people shown (nobody).
    const confirmed = retryResults(key, COHORT, (one) => one.key === 'ada-1', true)
    const third = await nextCall(3)
    expect(third.body).toEqual({ pupils: [{ first_name: 'Ada', last_name: 'Obi', key: 'ada-1', same_name_seen: '' }], allow_same_name: true })
    third.respond(201, created(third))
    expect(await confirmed).toEqual({ created: 1 })
    // With others of the name still there, the line says both things.
    expect(
      sameNameLines([{ key: 'k', first_name: 'Ada', last_name: 'Obi', status: 'already_in_class', same_name_count: 1, matches: [], stale_match: true }])
    ).toEqual(['Ada Obi: 1 person of this name already in this class. The account you chose no longer has this name.'])
  })

  it('"another password was set a moment ago": the page waits its turn, says so, and then asks as a new attempt', async () => {
    vi.useFakeTimers()
    const key = sessionKey(someone(), COHORT)
    const amina = { userId: 'pupil-a', name: 'Amina Bello' }
    const done = replacePasswords(key, COHORT, [amina])
    const first = await nextCall(1)
    first.respond(409, { error: 'A new password for this pupil was asked for a moment ago. Try again in 3 seconds.', wait_seconds: 3 })
    await vi.waitFor(() => expect(sessionOf(key).passwordWait).toEqual({ name: 'Amina Bello', seconds: 3 }))
    expect(isUnsafeToLeave(sessionOf(key))).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(sessionOf(key).passwordWait).toEqual({ name: 'Amina Bello', seconds: 2 })
    await vi.advanceTimersByTimeAsync(2000)
    const second = await nextCall(2)
    // The attempt that was refused is finished with: this is a new one.
    expect(attemptOf(second)).not.toBe(attemptOf(first))
    expect(sessionOf(key).passwordWait).toBeNull()
    second.respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'after-waiting', revision: 3 })
    expect(await done).toEqual({ made: 1, failure: null })
    // The slip carries the revision the server handed out with the password, not the attempt's id.
    expect(sessionOf(key).slips).toEqual([
      { name: 'Amina Bello', signInName: 'amina.bello@gss-wuse', password: 'after-waiting', userId: 'pupil-a', revision: 3 },
    ])
  })

  it('every panel on the cohort is told when the class on the server has changed', async () => {
    const key = sessionKey(someone(), COHORT)
    expect(sessionOf(key).rosterRevision).toBe(0)
    const done = startImport(key, COHORT, rows(12))
    const first = await nextCall(1)
    first.respond(201, created(first))
    const second = await nextCall(2)
    // After the first batch, before the import has finished: the class already has ten pupils.
    const afterFirst = sessionOf(key).rosterRevision
    expect(afterFirst).toBeGreaterThan(0)
    second.respond(201, created(second))
    await done
    const afterImport = sessionOf(key).rosterRevision
    expect(afterImport).toBeGreaterThan(afterFirst)
    // A replacement, whatever its outcome, also means the class should be looked at again.
    const replace = replacePasswords(key, COHORT, [{ userId: 'id-Pupil-key-0', name: 'Pupil Number0' }])
    ;(await nextCall(3)).respond(403, { error: 'No' })
    await replace
    expect(sessionOf(key).rosterRevision).toBeGreaterThan(afterImport)
  })

  it('a session dropped while a new password is on its way does not leave an old slip to come back elsewhere', async () => {
    const person = someone()
    const maths = sessionKey(person, 'cohort-maths')
    const english = sessionKey(person, 'cohort-english')
    const amina = { userId: 'pupil-a', name: 'Amina Bello' }
    // A slip for her in maths.
    const inMaths = replacePasswords(maths, 'cohort-maths', [amina])
    ;(await nextCall(1)).respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'from-maths' })
    await inMaths

    // A replacement from english is on its way (the maths slip is kept aside) when english is dropped
    // (the server said this person may no longer see that class). The request may have gone through.
    const inEnglish = replacePasswords(english, 'cohort-english', [amina])
    await nextCall(2)
    expect(sessionOf(maths).onHold).toHaveLength(1)
    dropSessions((existing) => existing === english)
    await inEnglish
    expect(sessionOf(maths).onHold).toEqual([])
    expect(sessionOf(maths).slips).toEqual([])

    // A later replacement that is refused has nothing stale to put back.
    const refused = replacePasswords(maths, 'cohort-maths', [amina])
    ;(await nextCall(3)).respond(403, { error: 'No' })
    await refused
    expect(sessionOf(maths).slips).toEqual([])
  })

  it('a lost answer in one cohort is settled by a new password from another, under the same attempt', async () => {
    const person = someone()
    const maths = sessionKey(person, 'cohort-maths')
    const english = sessionKey(person, 'cohort-english')
    const amina = { userId: 'pupil-a', name: 'Amina Bello' }

    const lost = replacePasswords(maths, 'cohort-maths', [amina])
    const lostCall = await nextCall(1)
    lostCall.fail()
    await lost
    expect(sessionOf(maths).passwordUnknown).toEqual([amina])
    expect(isUnsafeToLeave(sessionOf(maths))).toBe(true)

    const inEnglish = replacePasswords(english, 'cohort-english', [amina])
    const second = await nextCall(2)
    expect(attemptOf(second)).toBe(attemptOf(lostCall))
    second.respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'from-english' })
    await inEnglish
    // She has a working password on a slip now. The other cohort's page stops asking for one.
    expect(sessionOf(maths).passwordUnknown).toEqual([])
    expect(isUnsafeToLeave(sessionOf(maths))).toBe(false)
    expect(sessionOf(english).slips.map((slip) => slip.password)).toEqual(['from-english'])
  })

  it('a hold is given back when the session is dropped, so the pupil is not locked for good', async () => {
    const person = someone()
    const key = sessionKey(person, COHORT)
    const amina = { userId: 'pupil-a', name: 'Amina Bello' }
    const first = replacePasswords(key, COHORT, [amina])
    await nextCall(1)
    signedInPersonChanged(null)
    await first
    signedInPersonChanged(person)
    const again = replacePasswords(key, COHORT, [amina])
    ;(await nextCall(2)).respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'after-sign-in' })
    expect(await again).toEqual({ made: 1, failure: null })
  })

  it('no new passwords while an import is sending, and "slow down" is waited out', async () => {
    vi.useFakeTimers()
    const key = sessionKey(someone(), COHORT)
    const importing = startImport(key, COHORT, rows(1))
    await vi.waitFor(() => expect(server.calls).toHaveLength(1))
    expect(await replacePasswords(key, COHORT, [{ userId: 'pupil-a', name: 'Amina Bello' }])).toEqual({
      made: 0,
      failure: 'Wait for the accounts to finish being created.',
    })
    expect(server.calls).toHaveLength(1)
    server.calls[0].respond(201, created(server.calls[0]))
    await importing

    const done = replacePasswords(key, COHORT, [{ userId: 'pupil-a', name: 'Amina Bello' }])
    await vi.waitFor(() => expect(server.calls).toHaveLength(2))
    server.calls[1].respond(429, { error: 'Too many requests', retryAfter: 3 })
    await vi.advanceTimersByTimeAsync(3000)
    await vi.waitFor(() => expect(server.calls).toHaveLength(3))
    server.calls[2].respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'after-waiting' })
    expect(await done).toEqual({ made: 1, failure: null })
  })

  it('dropping one cohort\'s session (the server refused the class list) leaves the same person\'s other cohorts alone', async () => {
    const person = someone()
    const here = sessionKey(person, COHORT)
    const there = sessionKey(person, 'cohort-2')
    const a = startImport(here, COHORT, rows(1, 'Here'))
    ;(await nextCall(1)).respond(201, created(server.calls[0]))
    await a
    const b = startImport(there, 'cohort-2', rows(1, 'There'))
    ;(await nextCall(2)).respond(201, created(server.calls[1]))
    await b
    dropSessions((key) => key === here)
    expect(sessionOf(here).slips).toEqual([])
    expect(sessionOf(there).slips).toHaveLength(1)
  })
})

describe('leaving the page', () => {
  it('is unsafe while an import runs, while pupils wait, while a password is on its way, and while slips are unsaved', async () => {
    const key = sessionKey(someone(), COHORT)
    expect(isUnsafeToLeave(sessionOf(key))).toBe(false)
    const done = startImport(key, COHORT, rows(1))
    const call = await nextCall(1)
    expect(isUnsafeToLeave(sessionOf(key))).toBe(true)
    call.respond(201, created(call))
    await done
    // Finished, but the slip has not been printed or downloaded.
    expect(slipsSaved(sessionOf(key))).toBe(false)
    expect(isUnsafeToLeave(sessionOf(key))).toBe(true)
    markSaved(key, sessionOf(key).slipsRevision)
    expect(isUnsafeToLeave(sessionOf(key))).toBe(false)
    clearSlips(key)
    expect(sessionOf(key).slips).toEqual([])
    expect(isUnsafeToLeave(sessionOf(key))).toBe(false)
  })

  it('"yes, they printed" covers the slips that were there when printing began, not ones that arrived since', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(20))
    const first = await nextCall(1)
    first.respond(201, created(first))
    const second = await nextCall(2)
    // The teacher prints the first ten while the second batch is still out...
    const printing = sessionOf(key).slipsRevision
    second.respond(201, created(second))
    await done
    expect(sessionOf(key).slips).toHaveLength(20)
    // ...and answers "yes, they printed" after it has arrived.
    markSaved(key, printing)
    expect(slipsSaved(sessionOf(key))).toBe(false)
    expect(isUnsafeToLeave(sessionOf(key))).toBe(true)
    markSaved(key, sessionOf(key).slipsRevision)
    expect(isUnsafeToLeave(sessionOf(key))).toBe(false)
  })

  it('"yes, they printed" for one session\'s slips never covers a later session\'s', async () => {
    const person = someone()
    const key = sessionKey(person, COHORT)
    const first = replacePasswords(key, COHORT, [{ userId: 'pupil-a', name: 'Amina Bello' }])
    ;(await nextCall(1)).respond(200, { sign_in_name: 'amina.bello@gss-wuse', password: 'printed-one' })
    await first
    // The teacher prints this slip. Before they answer the question, the session is dropped
    // (the class list was refused for a moment) and a new one gets its own first slip.
    const printing = sessionOf(key).slipsRevision
    dropSessions((existing) => existing === key)
    const second = replacePasswords(key, COHORT, [{ userId: 'pupil-b', name: 'Chinedu Okafor' }])
    ;(await nextCall(2)).respond(200, { sign_in_name: 'chinedu.okafor@gss-wuse', password: 'never-printed' })
    await second
    expect(sessionOf(key).slipsRevision).not.toBe(printing)

    markSaved(key, printing)
    expect(slipsSaved(sessionOf(key))).toBe(false)
    expect(isUnsafeToLeave(sessionOf(key))).toBe(true)
  })

  it('a new password for a pupil replaces their earlier slip and makes the slips unsaved again', async () => {
    const key = sessionKey(someone(), COHORT)
    const done = startImport(key, COHORT, rows(1))
    const call = await nextCall(1)
    call.respond(201, created(call))
    await done
    markSaved(key, sessionOf(key).slipsRevision)
    const slip = sessionOf(key).slips[0]

    const replaced = replacePasswords(key, COHORT, [{ userId: 'id-Pupil-key-0', name: slip.name }])
    ;(await nextCall(2)).respond(200, { sign_in_name: slip.signInName, password: 'brand-new' })
    await replaced
    expect(sessionOf(key).slips).toEqual([{ ...slip, password: 'brand-new' }])
    expect(slipsSaved(sessionOf(key))).toBe(false)
  })
})
