'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, KeyRound, Printer, RotateCw, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import SabiLoader from '@/components/ui/SabiLoader'
import { toast } from '@/components/ui/toast'
import { authFetch } from '@/lib/auth-fetch'
import { MAX_CLASS_LIST_ROWS, csvCell, fullName, parseClassList, signInNameBase } from '@/lib/class-accounts'
import { unguessableName } from '@/lib/upload-name'

/** Pupils per request. Must not be more than the route accepts. */
const BATCH = 10
/** How many times in a row one batch waits when the server says "slow down". */
const MAX_WAITS = 3

interface Pupil {
  user_id: string
  full_name: string
  sign_in_name: string
  status: string
  joined_at: string | null
}

interface ClassList {
  school: string
  school_name: string
  can_create: boolean
  seat_limit: number | null
  seats_used: number
  pupils: Pupil[]
}

type RowResult = {
  key: string
  first_name: string
  last_name: string
  status: 'created' | 'already_created' | 'already_in_class' | 'class_full' | 'failed'
  user_id?: string
  sign_in_name?: string | null
  password?: string
  /** The account was made by an earlier attempt; it has a fresh password now. */
  again?: boolean
}

/** A pupil waiting to be sent. `key` stays the same however often the pupil is sent, so no second account is made. */
interface PendingRow {
  key: string
  firstName: string
  lastName: string
  allowSameName: boolean
}

/** A sign-in slip: what a pupil needs to get in. Shown once, then printed or downloaded. */
interface Slip {
  name: string
  signInName: string
  password: string
}

/**
 * One cohort's import, kept outside the component. Starting passwords exist
 * only in the server's answer, so they must not disappear because the panel
 * was taken off the screen (another tab of the page) while accounts were still
 * being made. The import keeps running and its slips are here when the panel
 * comes back. They are gone when the page is reloaded or closed, which the
 * browser is asked to warn about.
 */
interface Session {
  pending: PendingRow[]
  results: RowResult[]
  slips: Slip[]
  /** Slips have been printed or downloaded since the last one was added. */
  saved: boolean
  progress: { done: number; total: number; waitSeconds?: number } | null
  /** Why the import stopped with pupils still waiting. */
  stopped: string | null
}

const EMPTY: Session = { pending: [], results: [], slips: [], saved: true, progress: null, stopped: null }
const sessions = new Map<string, Session>()
const listeners = new Set<() => void>()

const sessionOf = (cohortId: string) => sessions.get(cohortId) ?? EMPTY
function change(cohortId: string, next: (session: Session) => Partial<Session>) {
  const current = sessionOf(cohortId)
  sessions.set(cohortId, { ...current, ...next(current) })
  listeners.forEach((listener) => listener())
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const nameOf = (row: { first_name: string; last_name: string }) =>
  fullName({ firstName: row.first_name, lastName: row.last_name })
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Send the waiting pupils in small batches. Each batch's answer is put on the
 * page at once (slips first), so a failure later never loses passwords
 * already received. When it stops early, the pupils not yet answered stay
 * waiting with their keys, and sending them again cannot make a pupil twice.
 */
async function runImport(cohortId: string): Promise<{ created: number }> {
  if (sessionOf(cohortId).progress) return { created: 0 }
  const total = sessionOf(cohortId).pending.length
  let done = 0
  let created = 0
  let waits = 0
  change(cohortId, () => ({ progress: { done, total }, stopped: null }))
  const stop = (reason: string) => change(cohortId, () => ({ stopped: reason }))

  for (;;) {
    const { pending } = sessionOf(cohortId)
    if (pending.length === 0) break
    // One request carries one answer to "are same names different pupils?".
    const allowSameName = pending[0].allowSameName
    const run = pending.findIndex((row) => row.allowSameName !== allowSameName)
    const batch = pending.slice(0, Math.min(BATCH, run === -1 ? pending.length : run))

    let res: Response
    try {
      res = await authFetch(`/api/cohorts/${cohortId}/class-list`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pupils: batch.map((row) => ({ first_name: row.firstName, last_name: row.lastName, key: row.key })),
          allow_same_name: allowSameName,
        }),
      })
    } catch {
      stop('The connection dropped.')
      break
    }
    const json = await res.json().catch(() => null)

    if (res.status === 429 && waits < MAX_WAITS) {
      // The server asked us to slow down. Wait as long as it said, then send the same pupils again.
      waits++
      const asked = Number(json?.retryAfter ?? res.headers.get('Retry-After') ?? 30)
      const seconds = Math.min(65, Math.max(1, Number.isFinite(asked) ? Math.ceil(asked) : 30))
      for (let left = seconds; left > 0; left--) {
        change(cohortId, () => ({ progress: { done, total, waitSeconds: left } }))
        await sleep(1000)
      }
      change(cohortId, () => ({ progress: { done, total } }))
      continue
    }
    if (!res.ok) {
      stop(json?.error || 'The server refused the class list.')
      break
    }
    waits = 0

    const answers: RowResult[] = Array.isArray(json?.results) ? json.results : []
    const answered = new Set(answers.map((row) => row.key))
    if (answered.size === 0) {
      stop('The server did not answer for these pupils.')
      break
    }
    const fresh: Slip[] = answers
      .filter((row) => row.status === 'created' && row.sign_in_name && row.password)
      .map((row) => ({ name: nameOf(row), signInName: row.sign_in_name as string, password: row.password as string }))
    created += fresh.length
    done += answered.size

    change(cohortId, (session) => ({
      slips: [...session.slips.filter((slip) => !fresh.some((made) => made.signInName === slip.signInName)), ...fresh],
      saved: fresh.length > 0 ? false : session.saved,
      results: [...session.results.filter((row) => !answered.has(row.key)), ...answers],
      pending: session.pending.filter((row) => !answered.has(row.key)),
      progress: { done, total },
    }))
  }

  change(cohortId, () => ({ progress: null }))
  return { created }
}

const primaryBtn = 'bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-colors'
const secondaryBtn = 'bg-white border border-gray-200 hover:bg-white rounded-full shadow-sm'

export default function ClassListPanel({
  cohortId,
  cohortName,
  onChanged,
}: {
  cohortId: string
  cohortName: string
  /** Called after pupils were added, so the page around this panel can load its member list again. */
  onChanged?: () => void
}) {
  const session = useSyncExternalStore(
    subscribe,
    () => sessionOf(cohortId),
    () => EMPTY
  )
  const { pending, results, slips, saved, progress, stopped } = session

  const [list, setList] = useState<ClassList | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [resetting, setResetting] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  /** Bumped to load the list again after pupils are added. */
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion((current) => current + 1), [])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const res = await authFetch(`/api/cohorts/${cohortId}/class-list`)
        const json = await res.json().catch(() => null)
        if (cancelled) return
        if (!res.ok) {
          setLoadError(json?.error || 'Could not load the class list')
          return
        }
        setLoadError(null)
        setList(json as ClassList)
      } catch {
        if (!cancelled) setLoadError('Could not load the class list')
      }
    }
    run()
    return () => {
      cancelled = true
    }
  }, [cohortId, version])

  // Leaving the page loses passwords that were shown only here, and stops an import half-way.
  const unsafeToLeave = !!progress || pending.length > 0 || (slips.length > 0 && !saved)
  useEffect(() => {
    if (!unsafeToLeave) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsafeToLeave])

  const parsed = useMemo(() => parseClassList(text), [text])
  const site = typeof window === 'undefined' ? 'www.sabitek.app' : window.location.host

  const onFile = async (file: File | undefined) => {
    if (!file) return
    if (file.size > 200_000) {
      toast.error('That file is too large. A class list is a short text or CSV file.')
      return
    }
    setText(await file.text())
  }

  const start = async (rows: PendingRow[]) => {
    change(cohortId, (current) => ({ pending: [...current.pending, ...rows] }))
    const { created } = await runImport(cohortId)
    if (created > 0) {
      toast.success(`${created} ${created === 1 ? 'account' : 'accounts'} created`)
      reload()
      onChanged?.()
    }
  }

  const createFromText = () => {
    const rows = parsed.rows.map((row) => ({ ...row, key: unguessableUuid(), allowSameName: false }))
    setText('')
    change(cohortId, () => ({ results: [] }))
    void start(rows)
  }

  /** Send again some pupils that were answered without an account, under the same keys. */
  const sendAgain = (rows: RowResult[], allowSameName: boolean) => {
    const keys = new Set(rows.map((row) => row.key))
    change(cohortId, (current) => ({ results: current.results.filter((row) => !keys.has(row.key)) }))
    void start(rows.map((row) => ({ key: row.key, firstName: row.first_name, lastName: row.last_name, allowSameName })))
  }

  const discardWaiting = () => {
    // Put the names back in the box, so nothing typed is lost.
    setText(pending.map((row) => fullName(row)).join('\n'))
    change(cohortId, () => ({ pending: [], stopped: null }))
    reload()
  }

  const resetPassword = async (pupil: Pupil) => {
    setConfirming(null)
    setResetting(pupil.user_id)
    try {
      const res = await authFetch(`/api/cohorts/${cohortId}/class-list/${pupil.user_id}/password`, { method: 'POST' })
      const json = await res.json().catch(() => null)
      if (!res.ok) {
        toast.error(json?.error || 'Could not set a new password')
        return
      }
      change(cohortId, (current) => ({
        slips: [
          ...current.slips.filter((slip) => slip.signInName !== json.sign_in_name),
          { name: pupil.full_name, signInName: json.sign_in_name, password: json.password },
        ],
        saved: false,
      }))
      toast.success(`New password ready for ${pupil.full_name}`)
    } catch {
      toast.error('Could not set a new password')
    } finally {
      setResetting(null)
    }
  }

  const downloadSlips = () => {
    const lines = [
      ['Name', 'Sign-in name', 'Password', 'Where'].map(csvCell).join(','),
      ...slips.map((slip) => [slip.name, slip.signInName, slip.password, `${site}/auth/login`].map(csvCell).join(',')),
    ]
    const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `class-list-${cohortName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`
    link.click()
    URL.revokeObjectURL(url)
    change(cohortId, () => ({ saved: true }))
  }

  const printSlips = () => {
    window.print()
    change(cohortId, () => ({ saved: true }))
  }

  if (!list && !loadError && slips.length === 0 && pending.length === 0) {
    return (
      <div className="p-10 flex justify-center">
        <SabiLoader size="md" text="Loading the class list..." />
      </div>
    )
  }

  const skipped = results.filter((row) => row.status === 'already_in_class')
  const notMade = results.filter((row) => row.status === 'class_full' || row.status === 'failed')
  const failed = notMade.filter((row) => row.status === 'failed')
  const madeEarlier = results.filter((row) => row.status === 'already_created')
  const madeAgain = results.filter((row) => row.status === 'created' && row.again)
  const seatsLeft = list?.seat_limit == null ? null : Math.max(0, list.seat_limit - list.seats_used)
  const school = list?.school ?? 'your-school'
  const busy = !!progress

  return (
    <div className="p-5 sm:p-6 space-y-6">
      {/* Only the slips are printed. */}
      <style>{`@media print {
        body * { visibility: hidden !important; }
        .class-slips, .class-slips * { visibility: visible !important; }
        .class-slips { display: grid !important; position: absolute; left: 0; top: 0; width: 100%; }
      }`}</style>

      <div>
        <h3 className="font-medium text-gray-900">Class list, for pupils without an email address</h3>
        <p className="text-sm text-gray-600 mt-1">
          Each pupil gets their own account, so their lessons, quizzes and certificates are recorded under their own
          name. They sign in with a name like <span className="font-mono text-gray-900">amina.bello@{school}</span> and
          a starting password you hand to them.
        </p>
      </div>

      {loadError && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex flex-wrap items-center gap-3 text-sm text-amber-800">
          <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0" />
          <span className="flex-1 min-w-0">
            {loadError}
            {slips.length > 0 ? '. The sign-in slips below are not affected.' : ''}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={reload} className={secondaryBtn}>
            <RotateCw className="w-4 h-4 mr-2" />
            Try again
          </Button>
        </div>
      )}

      {busy ? (
        <div className="flex items-center gap-4">
          <SabiLoader size="sm" />
          <span className="text-sm text-gray-700">
            {progress.waitSeconds
              ? `The server asked us to slow down. Carrying on in ${progress.waitSeconds} seconds: ${progress.done} of ${progress.total} done.`
              : `Creating accounts: ${progress.done} of ${progress.total}. Keep this page open.`}
          </span>
        </div>
      ) : pending.length > 0 ? (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-3">
          <p>
            {stopped || 'The import stopped.'} {pending.length} {pending.length === 1 ? 'pupil has' : 'pupils have'} not
            been answered for yet: {pending.slice(0, 8).map((row) => fullName(row)).join(', ')}
            {pending.length > 8 ? '...' : ''}.
          </p>
          <p>
            Carrying on is safe. A pupil whose account was made just before it stopped is not made twice: they get a
            fresh password instead, shown with the other slips.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => void start([])} className={`${primaryBtn} px-4`}>
              Carry on
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={discardWaiting} className={secondaryBtn}>
              Stop here and put these names back in the box
            </Button>
          </div>
        </div>
      ) : list?.can_create ? (
        <div className="space-y-4">
          <div>
            <label htmlFor="class-list-text" className="text-sm font-medium text-gray-700">
              Pupils, one per line
            </label>
            <textarea
              id="class-list-text"
              value={text}
              onChange={(event) => setText(event.target.value)}
              rows={8}
              placeholder={'Amina Bello\nChinedu Okafor\nFatima Yusuf'}
              className="mt-2 w-full rounded-xl border border-gray-200 bg-white p-3 text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-red-600"
            />
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-gray-500">
              <input
                ref={fileInput}
                type="file"
                accept=".csv,.txt,text/csv,text/plain"
                className="hidden"
                onChange={(event) => {
                  onFile(event.target.files?.[0])
                  event.target.value = ''
                }}
              />
              <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()} className={secondaryBtn}>
                <FileSpreadsheet className="w-4 h-4 mr-2" />
                Use a file
              </Button>
              <span>
                First name then last name. A spreadsheet saved as CSV works too: give it a heading row (Surname, First
                name) if it has more than two columns. Up to {MAX_CLASS_LIST_ROWS} pupils.
              </span>
            </div>
          </div>

          {parsed.rows.length > 0 && (
            <div className="rounded-xl border border-gray-200 overflow-hidden">
              <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 text-sm text-gray-700">
                {parsed.rows.length} {parsed.rows.length === 1 ? 'pupil' : 'pupils'} read
                {seatsLeft !== null && ` · ${seatsLeft} ${seatsLeft === 1 ? 'seat' : 'seats'} left in this cohort`}
                <span className="block text-xs text-gray-500 mt-1">
                  Sign-in names are shown as they will be if nobody at the school has that name yet. A second pupil
                  with the same name gets a number, and the slip shows the name to use.
                </span>
              </div>
              <div className="max-h-64 overflow-y-auto divide-y divide-gray-100">
                {parsed.rows.map((row, index) => (
                  <div key={`${index}-${row.firstName}-${row.lastName}`} className="px-4 py-2 flex items-center justify-between gap-4 text-sm">
                    <span className="text-gray-900 truncate">{fullName(row)}</span>
                    <span className="font-mono text-xs text-gray-500 truncate">
                      {signInNameBase(row.firstName, row.lastName)}@{school}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {(parsed.unreadable.length > 0 || parsed.shortened.length > 0 || parsed.tooMany) && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-1">
              {parsed.tooMany && <p>Only the first {MAX_CLASS_LIST_ROWS} pupils were read. Add the rest as a second list.</p>}
              {parsed.unreadable.length > 0 && (
                <p>
                  {parsed.unreadable.length} {parsed.unreadable.length === 1 ? 'line was' : 'lines were'} not read as a
                  name, and no account will be made for {parsed.unreadable.length === 1 ? 'it' : 'them'}:{' '}
                  {parsed.unreadable.slice(0, 5).join(' | ')}
                  {parsed.unreadable.length > 5 ? ' ...' : ''}
                </p>
              )}
              {parsed.shortened.length > 0 && (
                <p>
                  {parsed.shortened.length} {parsed.shortened.length === 1 ? 'name is' : 'names are'} longer than 60
                  characters and will be cut to: {parsed.shortened.slice(0, 3).join(' | ')}
                  {parsed.shortened.length > 3 ? ' ...' : ''}
                </p>
              )}
            </div>
          )}

          <Button type="button" disabled={parsed.rows.length === 0} onClick={createFromText} className={`${primaryBtn} px-5`}>
            <Users className="w-4 h-4 mr-2" />
            Create {parsed.rows.length || ''} {parsed.rows.length === 1 ? 'account' : 'accounts'}
          </Button>
        </div>
      ) : list ? (
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 text-sm text-gray-700">
          Only an organisation admin or program manager can add pupils. You can give a pupil a new password below.
        </div>
      ) : null}

      {skipped.length > 0 && !busy && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-3">
          <p>
            {skipped.length} {skipped.length === 1 ? 'name is' : 'names are'} already in this class, so no second account
            was made: {skipped.map(nameOf).join(', ')}.
          </p>
          <Button type="button" variant="outline" size="sm" className={secondaryBtn} onClick={() => sendAgain(skipped, true)}>
            They are different pupils: create them too
          </Button>
        </div>
      )}

      {notMade.length > 0 && !busy && (
        <div className="bg-red-50 border border-red-100 rounded-xl p-4 text-sm text-red-600 space-y-3">
          <p className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 flex-shrink-0" />
            <span>
              {notMade.length} {notMade.length === 1 ? 'pupil was' : 'pupils were'} not added
              {notMade.some((row) => row.status === 'class_full') ? ' (the cohort has no seats left for some)' : ''}:{' '}
              {notMade.map(nameOf).join(', ')}.
            </span>
          </p>
          {failed.length > 0 && (
            <Button type="button" variant="outline" size="sm" className={secondaryBtn} onClick={() => sendAgain(failed, false)}>
              Try {failed.length === 1 ? 'this pupil' : `these ${failed.length}`} again
            </Button>
          )}
        </div>
      )}

      {(madeEarlier.length > 0 || madeAgain.length > 0) && !busy && (
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 text-sm text-gray-700 space-y-1">
          {madeAgain.length > 0 && (
            <p>
              {madeAgain.length} {madeAgain.length === 1 ? 'pupil had' : 'pupils had'} already been created by an earlier
              attempt, so no second account was made. {madeAgain.length === 1 ? 'They have' : 'They each have'} a fresh
              password in the slips below: {madeAgain.map(nameOf).join(', ')}.
            </p>
          )}
          {madeEarlier.length > 0 && (
            <p>
              {madeEarlier.length} {madeEarlier.length === 1 ? 'pupil was' : 'pupils were'} created earlier and{' '}
              {madeEarlier.length === 1 ? 'has' : 'have'} already signed in, so their password was left alone:{' '}
              {madeEarlier.map(nameOf).join(', ')}. Use &quot;New password&quot; below if one is needed.
            </p>
          )}
        </div>
      )}

      {slips.length > 0 && (
        <div className="rounded-xl border border-gray-200 overflow-hidden">
          <div className="px-4 py-3 bg-green-50 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm text-green-800 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              <span>
                {slips.length} sign-in {slips.length === 1 ? 'slip' : 'slips'} ready. Passwords are shown only now: print
                or download them before you close or reload this page.
              </span>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" onClick={printSlips} className={`${primaryBtn} px-4`}>
                <Printer className="w-4 h-4 mr-2" />
                Print slips
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={downloadSlips} className={secondaryBtn}>
                <Download className="w-4 h-4 mr-2" />
                Download
              </Button>
              {saved && !busy && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => change(cohortId, () => ({ slips: [] }))}
                  className={secondaryBtn}
                >
                  Clear from this page
                </Button>
              )}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-500 border-b border-gray-100">
                  <th className="px-4 py-2 font-medium">Pupil</th>
                  <th className="px-4 py-2 font-medium">Sign-in name</th>
                  <th className="px-4 py-2 font-medium">Password</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {slips.map((slip) => (
                  <tr key={slip.signInName}>
                    <td className="px-4 py-2 text-gray-900">{slip.name}</td>
                    <td className="px-4 py-2 font-mono text-gray-700 whitespace-nowrap">{slip.signInName}</td>
                    <td className="px-4 py-2 font-mono text-gray-700 whitespace-nowrap">{slip.password}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Printed sheet: one slip per pupil, cut along the borders. Hidden on screen. */}
      <div className="class-slips hidden grid-cols-2 gap-0">
        {slips.map((slip) => (
          <div key={slip.signInName} className="border border-gray-400 p-4 break-inside-avoid">
            <p className="text-xs text-gray-600">
              {list?.school_name ? `${list.school_name} · ` : ''}
              {cohortName}
            </p>
            <p className="text-base font-medium text-gray-900 mt-1">{slip.name}</p>
            <p className="text-xs text-gray-600 mt-3">Go to</p>
            <p className="text-sm text-gray-900">{site}/auth/login</p>
            <p className="text-xs text-gray-600 mt-2">Sign-in name</p>
            <p className="font-mono text-sm text-gray-900">{slip.signInName}</p>
            <p className="text-xs text-gray-600 mt-2">Password</p>
            <p className="font-mono text-sm text-gray-900">{slip.password}</p>
          </div>
        ))}
      </div>

      {list && (
        <div>
          <h3 className="font-medium text-gray-900">
            Pupils in this class <span className="text-gray-500">({list.pupils.length})</span>
          </h3>
          {list.pupils.length === 0 ? (
            <p className="text-sm text-gray-500 mt-2">No class-list pupils yet.</p>
          ) : (
            <div className="mt-3 rounded-xl border border-gray-200 divide-y divide-gray-100">
              {list.pupils.map((pupil) => (
                <div key={pupil.user_id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm text-gray-900 truncate">{pupil.full_name}</div>
                    <div className="font-mono text-xs text-gray-500 truncate">{pupil.sign_in_name}</div>
                  </div>
                  {confirming === pupil.user_id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-gray-600">Their old password stops working.</span>
                      <Button type="button" size="sm" onClick={() => resetPassword(pupil)} className={`${primaryBtn} px-4`}>
                        Yes, replace it
                      </Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(null)} className={secondaryBtn}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={resetting === pupil.user_id}
                      onClick={() => setConfirming(pupil.user_id)}
                      className={secondaryBtn}
                    >
                      <KeyRound className="w-4 h-4 mr-2" />
                      {resetting === pupil.user_id ? 'Working...' : 'New password'}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
          <p className="text-xs text-gray-500 mt-3">
            A pupil who forgets their password asks a teacher. &quot;New password&quot; replaces the old one and shows
            the new one above, once.
          </p>
        </div>
      )}
    </div>
  )
}

/** A key for one pupil in one upload, in the form the server expects (a UUID), from the browser's own generator. */
function unguessableUuid(): string {
  const id = unguessableName()
  if (id.includes('-')) return id
  // Older phones give 32 hex characters: lay them out as a version-4 UUID.
  const hex = `${id.slice(0, 12)}4${id.slice(13, 16)}8${id.slice(17)}`
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}
