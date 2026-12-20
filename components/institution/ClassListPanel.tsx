'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, KeyRound, Printer, RotateCw, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import SabiLoader from '@/components/ui/SabiLoader'
import { toast } from '@/components/ui/toast'
import { authFetch } from '@/lib/auth-fetch'
import { supabase } from '@/lib/supabase'
import { MAX_CLASS_LIST_ROWS, csvCell, fullName, parseClassList, signInNameBase, type UnreadReason } from '@/lib/class-accounts'
import {
  EMPTY,
  addExisting,
  clearSlips,
  forgetReplacedElsewhere,
  importList,
  leaveOut,
  retryResults,
  sameNameLines,
  reconcileSlips,
  setAsideWaiting,
  dropSessions,
  forgetResults,
  markSaved,
  replacePasswords,
  sessionKey,
  sessionOf,
  signedInPersonChanged,
  slipsAsOf,
  slipsSaved,
  startImport,
  subscribe,
  type RowResult,
  type Session,
} from '@/lib/class-list-session'
import { unguessableUuid } from '@/lib/unguessable-uuid'

interface Pupil {
  user_id: string
  full_name: string
  sign_in_name: string
  status: string
  joined_at: string | null
  /** The revision of the password the account is known to have. A slip on this page is good only while it carries this. */
  current_revision?: number | null
}

interface ClassList {
  school: string
  school_name: string
  can_create: boolean
  seat_limit: number | null
  seats_used: number
  pupils: Pupil[]
}

/** Why a line of the list was not read, in the teacher's words. */
const WHY_NOT_READ: Record<UnreadReason, string> = {
  columns: 'has more than two columns. Paste only the name columns.',
  heading: 'is a heading row.',
  quote: 'has quote marks in it.',
  not_a_name: 'has something in it that is not part of a name (a class, a number, an email address).',
  punctuation: 'has quote marks or mixed punctuation. Type the name plainly.',
  no_first_name: 'has no first name.',
}

const nameOf = (row: { first_name: string; last_name: string }) =>
  fullName({ firstName: row.first_name, lastName: row.last_name })

// Slips belong to the person who made them: when the signed-in person changes, they go.
if (typeof window !== 'undefined') {
  supabase.auth.onAuthStateChange((_event, authSession) => signedInPersonChanged(authSession?.user?.id ?? null))
}

const primaryBtn = 'bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-colors'
const secondaryBtn = 'bg-white border border-gray-200 hover:bg-white rounded-full shadow-sm'

export default function ClassListPanel({
  cohortId,
  cohortName,
  userId,
  onChanged,
}: {
  cohortId: string
  cohortName: string
  /** The signed-in person. Slips are kept for them alone. */
  userId: string
  /** Called after pupils were added, so the page around this panel can load its member list again. */
  onChanged?: () => void
}) {
  const key = sessionKey(userId, cohortId)
  const session = useSyncExternalStore(
    subscribe,
    () => sessionOf(key),
    () => EMPTY
  )
  const { pending, results, slips, progress, stopped } = session
  const saved = slipsSaved(session)
  const replacing = session.replacingFor.length > 0

  const [list, setList] = useState<ClassList | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [confirming, setConfirming] = useState<string | null>(null)
  /** After the print dialog closes: did the slips (as they stood then) actually print? */
  const [askPrinted, setAskPrinted] = useState<number | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  /** Bumped to load the list again after pupils are added. */
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion((current) => current + 1), [])
  /**
   * Which state of the class is wanted: this panel's own reloads, and the shared count that goes up
   * whenever this person's work on this cohort changed the class (from this panel or another one
   * that has since been taken off the screen).
   */
  const wanted = `${version}:${session.rosterRevision}`
  /**
   * The state the class on screen was loaded for. While it is behind (a load is on its way, or the
   * last one failed), the class shown is from before the latest change: it must not be given a
   * count, or be called empty.
   */
  const [loadedFor, setLoadedFor] = useState('')
  const upToDate = loadedFor === wanted

  /**
   * Load the class from the server, and check the slips on this page against it: a slip is good only
   * while the class says the pupil still has the password it came with. Returns whether it loaded.
   */
  /** Requests for the class, counted: only the answer to the latest one may be shown. */
  const requests = useRef(0)
  const loadClass = useCallback(
    async (stillWanted: () => boolean = () => true, forState?: string): Promise<boolean> => {
      // Slips that arrive after this moment may be newer than the class about to be asked for.
      const asOf = slipsAsOf()
      const request = ++requests.current
      try {
        const res = await authFetch(`/api/cohorts/${cohortId}/class-list`)
        const json = await res.json().catch(() => null)
        if (!stillWanted()) return false
        if (res.ok && request !== requests.current) {
          // A later request for the class is out or has answered: this older class is not shown.
          // It is still good for checking the slips that existed when it was asked for.
          reconcileSlips(key, asOf, (json as ClassList).pupils)
          return true
        }
        if (!res.ok) {
          // The server says this person may not see this class list (any more): nothing made
          // here stays on their screen. Any other failure (the server or the connection had
          // a problem) says nothing about access, and their slips stay.
          if (res.status === 401 || res.status === 403) dropSessions((existing) => existing === key)
          setLoadError(json?.error || 'Could not load the class list')
          return false
        }
        setLoadError(null)
        setList(json as ClassList)
        if (forState !== undefined) setLoadedFor(forState)
        reconcileSlips(key, asOf, (json as ClassList).pupils)
        return true
      } catch {
        if (stillWanted()) setLoadError('Could not load the class list')
        return false
      }
    },
    [cohortId, key]
  )

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      await loadClass(() => !cancelled, wanted)
    }
    run()
    return () => {
      cancelled = true
    }
  }, [loadClass, wanted])

  /** The list is written surname first ("Bello Amina"). */
  const [lastNameFirst, setLastNameFirst] = useState(false)
  const parsed = useMemo(() => parseClassList(text, { lastNameFirst }), [text, lastNameFirst])
  // The lines that made the reader take the text for a table: heading rows, and lines with quote marks.
  const tableLines = parsed.looksLikeRegister
    ? parsed.unread.filter((item) => item.reason === 'heading' || item.reason === 'quote').map((item) => item.line)
    : []
  const site = typeof window === 'undefined' ? 'www.sabitek.app' : window.location.host

  const onFile = async (file: File | undefined) => {
    if (!file) return
    if (file.size > 200_000) {
      toast.error('That file is too large. A class list is a short text or CSV file.')
      return
    }
    setText(await file.text())
  }

  /** Say what an import, a retry or a carry-on made, and load the class again. */
  const report = async (work: Promise<{ created: number }>) => {
    const { created } = await work
    // The class is loaded again whatever came back: a pupil found to exist already was made by an
    // earlier request, and must show in the class below.
    reload()
    // Who is in the cohort may have changed without an account being made (a pupil added with the
    // account they already had), so the rest of the cohort page is told every time.
    onChanged?.()
    if (created > 0) toast.success(`${created} ${created === 1 ? 'account' : 'accounts'} created`)
  }

  const createFromText = () => {
    const rows = parsed.rows
    setText('')
    void report(importList(key, cohortId, rows, unguessableUuid))
  }

  /** Send again some pupils that were answered without an account, under the same keys. */
  const sendAgain = (rows: RowResult[], allowSameName: boolean) => {
    const keys = new Set(rows.map((row) => row.key))
    void report(retryResults(key, cohortId, (row) => keys.has(row.key), allowSameName))
  }

  /** Stop a stopped import. The pupils still waiting stay on the page: not added, or sent and not answered for. */
  const stopHere = () => {
    setAsideWaiting(key)
    reload()
  }

  /** Leave out the pupils who were not added: take them off the page. */
  const leaveThemOut = (rows: RowResult[]) => {
    const keys = new Set(rows.map((row) => row.key))
    leaveOut(key, (row) => keys.has(row.key))
  }

  /**
   * Pupils whose accounts exist but whose passwords never reached this page
   * (the answer was lost on the way). Nothing was changed for them; this gives
   * each a new password, through the same checked route as "New password".
   */
  const replaceForMissing = async (rows: RowResult[]) => {
    const { made, failure } = await replacePasswords(
      key,
      cohortId,
      rows.filter((row) => row.user_id).map((row) => ({ userId: row.user_id as string, name: nameOf(row), resultKey: row.key }))
    )
    if (failure) toast.error(failure)
    else if (made > 0) toast.success(`${made} new ${made === 1 ? 'password' : 'passwords'} ready`)
  }

  /** Pupils whose new password was asked for and never answered: ask again. */
  const replaceUnknown = async () => {
    const { made, failure } = await replacePasswords(
      key,
      cohortId,
      session.passwordUnknown.map((pupil) => ({ userId: pupil.userId, name: pupil.name }))
    )
    if (failure) toast.error(failure)
    else if (made > 0) toast.success(`${made} new ${made === 1 ? 'password' : 'passwords'} ready`)
  }

  const resetPassword = async (pupil: Pupil) => {
    setConfirming(null)
    const { made, failure } = await replacePasswords(key, cohortId, [{ userId: pupil.user_id, name: pupil.full_name }])
    if (failure) toast.error(failure)
    else if (made > 0) toast.success(`New password ready for ${pupil.full_name}`)
  }

  /**
   * Before slips leave the page (printed or downloaded) they are checked against the class once more.
   * If the class cannot be loaded just now, the slips go out as they are, and the teacher is told
   * they could not be checked.
   */
  const [checking, setChecking] = useState(false)
  const checkSlipsFirst = async (): Promise<Session> => {
    setChecking(true)
    let checked = false
    // If more slips arrive while the class is being fetched (an import still running), they were not
    // part of that check: check again, a few times at most.
    for (let round = 0; round < 3; round++) {
      const before = slipsAsOf()
      checked = await loadClass()
      if (!checked || slipsAsOf() === before || sessionOf(key).slips.length === 0) break
    }
    setChecking(false)
    if (!checked) toast.error('The slips could not be checked against the class just now. They are as they were when made.')
    // Let the page take off any slip the check found out of date before anything is printed.
    await new Promise((resolve) => setTimeout(resolve, 0))
    return sessionOf(key)
  }

  const downloadSlips = async () => {
    const current = await checkSlipsFirst()
    if (current.slips.length === 0) return
    const lines = [
      ['Name', 'Sign-in name', 'Password', 'Where'].map(csvCell).join(','),
      ...current.slips.map((slip) => [slip.name, slip.signInName, slip.password, `${site}/auth/login`].map(csvCell).join(',')),
    ]
    const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `class-list-${cohortName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`
    link.click()
    URL.revokeObjectURL(url)
    markSaved(key, current.slipsRevision)
  }

  const printSlips = async () => {
    const current = await checkSlipsFirst()
    if (current.slips.length === 0) return
    // The slips as they stand now are what goes to the printer. The dialog can be cancelled, and more
    // slips can arrive while it is open, so only these count as saved, and only when the teacher says so.
    const printing = current.slipsRevision
    window.print()
    setAskPrinted(printing)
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
  const unanswered = results.filter((row) => row.status === 'unanswered')
  /** Every question left is about an account that no longer has the name, with nobody else of it. */
  const nobodyOfTheName = skipped.length > 0 && skipped.every((row) => (row.same_name_count ?? 0) === 0)
  /** "The same pupil" was someone who has finished this class: left as they are, and said so. */
  const completedHere = results.filter((row) => row.status === 'completed')
  const { passwordUnknown } = session
  const seatsLeft = list?.seat_limit == null ? null : Math.max(0, list.seat_limit - list.seats_used)
  const school = list?.school ?? 'your-school'
  const busy = !!progress
  // Notices that send pupils wait while an import is running, or stopped with pupils waiting: the
  // teacher first carries on or stops, so one press never sends pupils it was not about.
  const settling = busy || pending.length > 0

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
            Carrying on is safe. A pupil whose account was made just before it stopped is not made twice, and their
            password is not changed. The first one did not reach this page, so you will be offered a new password for
            them, unless their slip is already on this page. If you stop here instead, these pupils stay listed below,
            and you can send them again later.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => void report(startImport(key, cohortId, []))} className={`${primaryBtn} px-4`}>
              Carry on
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={stopHere} className={secondaryBtn}>
              Stop here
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
                Names only: first name then last name, one pupil per line. From a spreadsheet, copy just the name
                columns and paste them here. Up to {MAX_CLASS_LIST_ROWS} pupils.
              </span>
              <label className="flex items-center gap-2 text-gray-700">
                <input
                  type="checkbox"
                  checked={lastNameFirst}
                  onChange={(event) => setLastNameFirst(event.target.checked)}
                  className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-600/20"
                />
                This list has surnames first
              </label>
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

          {parsed.looksLikeRegister && (
            <div className="bg-red-50 border border-red-100 rounded-xl p-4 text-sm text-red-600 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 flex-shrink-0" />
              <span>
                This looks like a table or a spreadsheet file (it has a heading row or quote marks in it), so nothing
                was read from it. Paste only the pupils&apos; names: in your spreadsheet, select the name cells (not
                the heading row, not the other columns), copy, and paste here.
                {tableLines.length > 0 && (
                  <span className="mt-2 block text-xs">
                    {tableLines.length === 1 ? 'The line that looks like one:' : 'The lines that look like one:'}{' '}
                    {tableLines.slice(0, 3).map((line, index) => (
                      <span key={`${index}-${line}`} className="mr-2 font-mono break-all">
                        {line}
                      </span>
                    ))}
                    {tableLines.length > 3 && <span>and {tableLines.length - 3} more.</span>}
                  </span>
                )}
              </span>
            </div>
          )}

          {!parsed.looksLikeRegister && (parsed.unread.length > 0 || parsed.shortened.length > 0 || parsed.tooMany) && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-2">
              {parsed.tooMany && <p>Only the first {MAX_CLASS_LIST_ROWS} pupils were read. Add the rest as a second list.</p>}
              {parsed.unread.length > 0 && (
                <div>
                  <p>
                    {parsed.unread.length} {parsed.unread.length === 1 ? 'line was' : 'lines were'} not read, and no
                    account will be made for {parsed.unread.length === 1 ? 'it' : 'them'}. This box takes names only.
                  </p>
                  <ul className="mt-2 space-y-1">
                    {parsed.unread.slice(0, 8).map((item, index) => (
                      <li key={`${index}-${item.line}`} className="flex flex-wrap gap-x-2">
                        <span className="font-mono text-xs text-amber-900 break-all">{item.line}</span>
                        <span className="text-xs">{WHY_NOT_READ[item.reason]}</span>
                      </li>
                    ))}
                  </ul>
                  {parsed.unread.length > 8 && <p className="mt-1 text-xs">and {parsed.unread.length - 8} more.</p>}
                </div>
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

      {skipped.length > 0 && !settling && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-3">
          <p>
            {nobodyOfTheName
              ? `${skipped.length} ${skipped.length === 1 ? 'pupil needs' : 'pupils need'} your answer again, so no account was made for ${skipped.length === 1 ? 'them' : 'any of them'} yet.`
              : `${skipped.length} ${skipped.length === 1 ? 'name already belongs' : 'names already belong'} to someone in this class or at this school, so no account was made for ${skipped.length === 1 ? 'it' : 'them'} yet.`}
          </p>
          <ul className="space-y-3">
            {skipped.map((row, index) => (
              <li key={row.key}>
                <span>{sameNameLines([row])[0]}</span>
                {(row.matches ?? []).length > 0 && (
                  <ul className="mt-1 space-y-1">
                    {(row.matches ?? []).map((match) => (
                      <li key={`${index}-${match.user_id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="font-mono text-xs text-amber-900 break-all">{match.sign_in_name}</span>
                        {match.in_this_class ? (
                          <span className="text-xs">in this class</span>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className={secondaryBtn}
                            onClick={() => void report(addExisting(key, cohortId, row.key, match.user_id))}
                          >
                            The same pupil: add them to this class
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          <p>
            A pupil keeps one account for the whole school: if this is someone who already has one, add them to this
            class with it. Saying they are different pupils makes a new account, and is about the people counted here:
            if another of the same name is added before yours is made, you will be asked again.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" className={secondaryBtn} onClick={() => sendAgain(skipped, true)}>
              {nobodyOfTheName ? 'Create a new account' : 'They are different pupils: create them too'}
            </Button>
            <Button type="button" variant="outline" size="sm" className={secondaryBtn} onClick={() => leaveThemOut(skipped)}>
              Leave them out
            </Button>
          </div>
        </div>
      )}

      {unanswered.length > 0 && !settling && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-3">
          <p>
            {unanswered.length} {unanswered.length === 1 ? 'pupil was' : 'pupils were'} sent, but no clear answer came
            back, so {unanswered.length === 1 ? 'their account' : 'their accounts'} may already exist:{' '}
            {unanswered.map(nameOf).join(', ')}.
          </p>
          <p>
            Check again to find out. A pupil who was made is not made twice, and you will be offered a new password for
            them, unless their slip is already on this page. If you leave this page first, look in the class below: a
            pupil listed there has an account, and
            &quot;New password&quot; gives them one.
          </p>
          <Button type="button" size="sm" className={`${primaryBtn} px-4`} onClick={() => sendAgain(unanswered, false)}>
            Check {unanswered.length === 1 ? 'this pupil' : `these ${unanswered.length}`} again
          </Button>
        </div>
      )}

      {notMade.length > 0 && !settling && (
        <div className="bg-red-50 border border-red-100 rounded-xl p-4 text-sm text-red-600 space-y-3">
          <p className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 flex-shrink-0" />
            <span>
              {notMade.length} {notMade.length === 1 ? 'pupil was' : 'pupils were'} not added
              {notMade.some((row) => row.status === 'class_full') ? ' (the cohort has no seats left for some)' : ''}:{' '}
              {notMade.map(nameOf).join(', ')}.
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            {failed.length > 0 && (
              <Button type="button" variant="outline" size="sm" className={secondaryBtn} onClick={() => sendAgain(failed, false)}>
                Try {failed.length === 1 ? 'this pupil' : `these ${failed.length}`} again
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" className={secondaryBtn} onClick={() => leaveThemOut(notMade)}>
              Leave {notMade.length === 1 ? 'this pupil' : 'them'} out
            </Button>
          </div>
        </div>
      )}

      {completedHere.length > 0 && !settling && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-3">
          <p>
            {completedHere.length === 1 ? 'This pupil has' : 'These pupils have'} already completed this class, so
            they were not put back on its list of current pupils, and nothing was changed:{' '}
            {completedHere.map((row) => `${nameOf(row)}${row.sign_in_name ? ` (${row.sign_in_name})` : ''}`).join(', ')}.
          </p>
          <Button type="button" variant="outline" size="sm" className={secondaryBtn} onClick={() => leaveThemOut(completedHere)}>
            OK
          </Button>
        </div>
      )}

      {session.passwordWait && (
        <div className="flex items-center gap-4">
          <SabiLoader size="sm" />
          <span className="text-sm text-gray-700">
            A password for {session.passwordWait.name} was set a moment ago, so the new one waits its turn:{' '}
            {session.passwordWait.seconds} {session.passwordWait.seconds === 1 ? 'second' : 'seconds'}. Keep this page
            open.
          </span>
        </div>
      )}

      {session.leftClass.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-3">
          <p>
            {session.leftClass.length === 1 ? 'This pupil is' : 'These pupils are'} no longer in this class, so the slip
            that was here cannot be checked and has been taken off: {session.leftClass.join(', ')}.
          </p>
          <Button type="button" variant="outline" size="sm" className={secondaryBtn} onClick={() => forgetReplacedElsewhere(key)}>
            OK
          </Button>
        </div>
      )}

      {session.replacedElsewhere.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-3">
          <p>
            {session.replacedElsewhere.length === 1 ? 'This pupil no longer has' : 'These pupils no longer have'} the
            password on the slip that was here (someone gave them a new one, or they changed it themselves), so the slip
            has been taken off: {session.replacedElsewhere.join(', ')}. If a slip for{' '}
            {session.replacedElsewhere.length === 1 ? 'them' : 'any of them'} was already printed or downloaded from
            here, it does not work either. A pupil who cannot sign in needs &quot;New password&quot; below.
          </p>
          <Button type="button" variant="outline" size="sm" className={secondaryBtn} onClick={() => forgetReplacedElsewhere(key)}>
            OK
          </Button>
        </div>
      )}

      {passwordUnknown.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-3">
          <p>
            A new password was asked for {passwordUnknown.length === 1 ? 'this pupil' : `these ${passwordUnknown.length} pupils`}{' '}
            and no answer came back, so it may or may not have changed: {passwordUnknown.map((pupil) => pupil.name).join(', ')}.
          </p>
          <p>
            Any slip for {passwordUnknown.length === 1 ? 'them' : 'each of them'} has been taken off this page, because
            it may no longer work. A slip you already printed or downloaded may not work either. Give{' '}
            {passwordUnknown.length === 1 ? 'them' : 'each'} a new password now.
          </p>
          <Button
            type="button"
            size="sm"
            disabled={replacing || busy}
            onClick={() => void replaceUnknown()}
            className={`${primaryBtn} px-4`}
          >
            <KeyRound className="w-4 h-4 mr-2" />
            {replacing ? 'Working...' : 'Give a new password'}
          </Button>
        </div>
      )}

      {madeEarlier.length > 0 && !busy && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-3">
          <p>
            {madeEarlier.length} {madeEarlier.length === 1 ? 'pupil already has' : 'pupils already have'} an account
            from an earlier attempt, so no second one was made:{' '}
            {madeEarlier.map((row) => `${nameOf(row)}${row.sign_in_name ? ` (${row.sign_in_name})` : ''}`).join(', ')}.
          </p>
          <p>
            This page has no password for {madeEarlier.length === 1 ? 'them' : 'them'}, and a password is never shown
            twice. If you do not have {madeEarlier.length === 1 ? 'a slip for this pupil' : 'slips for these pupils'},
            give {madeEarlier.length === 1 ? 'them' : 'each'} a new password now. A password they already use would
            stop working.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={replacing}
              onClick={() => void replaceForMissing(madeEarlier)}
              className={`${primaryBtn} px-4`}
            >
              <KeyRound className="w-4 h-4 mr-2" />
              {replacing ? 'Working...' : `Give ${madeEarlier.length === 1 ? 'them' : `these ${madeEarlier.length}`} a new password`}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={replacing}
              onClick={() => forgetResults(key, (row) => row.status === 'already_created')}
              className={secondaryBtn}
            >
              I have their slips
            </Button>
          </div>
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
              <Button type="button" size="sm" disabled={checking} onClick={() => void printSlips()} className={`${primaryBtn} px-4`}>
                <Printer className="w-4 h-4 mr-2" />
                Print slips
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={checking} onClick={() => void downloadSlips()} className={secondaryBtn}>
                <Download className="w-4 h-4 mr-2" />
                Download
              </Button>
              {saved && !busy && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => clearSlips(key)}
                  className={secondaryBtn}
                >
                  Clear from this page
                </Button>
              )}
            </div>
          </div>
          {askPrinted !== null && (
            <div className="px-4 py-3 border-b border-gray-200 bg-amber-50 text-sm text-amber-800 flex flex-wrap items-center gap-3">
              <span className="flex-1 min-w-0">Did the slips print?</span>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  markSaved(key, askPrinted)
                  setAskPrinted(null)
                }}
                className={`${primaryBtn} px-4`}
              >
                Yes, they printed
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => setAskPrinted(null)} className={secondaryBtn}>
                No
              </Button>
            </div>
          )}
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
            Pupils in this class{' '}
            <span className="text-gray-500">{upToDate ? `(${list.pupils.length})` : '(not up to date)'}</span>
          </h3>
          {!upToDate && loadError && (
            <p className="text-sm text-amber-800 mt-2">
              The class could not be loaded again just now, so pupils added a moment ago may be missing here. Use
              &quot;Try again&quot; above.
            </p>
          )}
          {list.pupils.length === 0 ? (
            upToDate ? (
              <p className="text-sm text-gray-500 mt-2">No class-list pupils yet.</p>
            ) : loadError ? null : (
              <p className="text-sm text-gray-500 mt-2">Loading the class...</p>
            )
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
                      disabled={busy || session.replacingFor.includes(pupil.user_id)}
                      onClick={() => setConfirming(pupil.user_id)}
                      className={secondaryBtn}
                    >
                      <KeyRound className="w-4 h-4 mr-2" />
                      {session.replacingFor.includes(pupil.user_id) ? 'Working...' : 'New password'}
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
