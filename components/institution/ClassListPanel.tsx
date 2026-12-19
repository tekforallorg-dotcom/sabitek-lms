'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, KeyRound, Printer, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import SabiLoader from '@/components/ui/SabiLoader'
import { toast } from '@/components/ui/toast'
import { authFetch } from '@/lib/auth-fetch'
import { MAX_CLASS_LIST_ROWS, fullName, parseClassList, signInNameBase, type ClassListRow } from '@/lib/class-accounts'

/** Pupils per request. Must not be more than the route accepts. */
const BATCH = 10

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
  first_name: string
  last_name: string
  status: 'created' | 'already_in_class' | 'class_full' | 'failed'
  user_id?: string
  sign_in_name?: string | null
  password?: string
}

/** A sign-in slip: what a pupil needs to get in. Shown once, then printed or downloaded. */
interface Slip {
  name: string
  signInName: string
  password: string
}

const primaryBtn = 'bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-colors'
const secondaryBtn = 'bg-white border border-gray-200 hover:bg-white rounded-full shadow-sm'

const csvCell = (text: string) => `"${text.replace(/"/g, '""')}"`

export default function ClassListPanel({ cohortId, cohortName }: { cohortId: string; cohortName: string }) {
  const [list, setList] = useState<ClassList | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [creating, setCreating] = useState<{ done: number; total: number } | null>(null)
  const [results, setResults] = useState<RowResult[] | null>(null)
  const [slips, setSlips] = useState<Slip[]>([])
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

  const parsed = useMemo(() => parseClassList(text), [text])
  const site = typeof window === 'undefined' ? 'www.sabitek.app' : window.location.host

  const onFile = async (file: File | undefined) => {
    if (!file) return
    if (file.size > 200_000) {
      toast.error('That file is too large. A class list is a short text or CSV file.')
      return
    }
    setText(await file.text())
    setResults(null)
  }

  /** Send rows in small batches. Stops at the first batch the server refuses. */
  const send = async (rows: ClassListRow[], allowSameName: boolean) => {
    setCreating({ done: 0, total: rows.length })
    const gathered: RowResult[] = []
    let failure: string | null = null

    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH)
      try {
        const res = await authFetch(`/api/cohorts/${cohortId}/class-list`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pupils: batch.map((row) => ({ first_name: row.firstName, last_name: row.lastName })),
            allow_same_name: allowSameName,
          }),
        })
        const json = await res.json().catch(() => null)
        if (!res.ok) {
          failure = json?.error || 'The server refused the class list'
          break
        }
        gathered.push(...((json?.results as RowResult[]) || []))
      } catch {
        failure = 'The connection dropped. The pupils listed below were created; send the rest again.'
        break
      }
      setCreating({ done: Math.min(i + BATCH, rows.length), total: rows.length })
    }

    const made = gathered.filter((row) => row.status === 'created' && row.sign_in_name && row.password)
    setSlips((current) => [
      ...current,
      ...made.map((row) => ({
        name: fullName({ firstName: row.first_name, lastName: row.last_name }),
        signInName: row.sign_in_name as string,
        password: row.password as string,
      })),
    ])
    setResults((current) => {
      // Rows sent again ("create anyway") replace their earlier "already in class" line.
      const kept = allowSameName ? (current || []).filter((row) => row.status !== 'already_in_class') : current || []
      return [...kept, ...gathered]
    })
    setCreating(null)
    if (failure) toast.error(failure)
    else if (made.length > 0) toast.success(`${made.length} ${made.length === 1 ? 'account' : 'accounts'} created`)
    if (made.length > 0) {
      setText('')
      reload()
    }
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
      setSlips((current) => [
        ...current.filter((slip) => slip.signInName !== json.sign_in_name),
        { name: pupil.full_name, signInName: json.sign_in_name, password: json.password },
      ])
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
  }

  if (loadError) {
    return (
      <div className="p-5 sm:p-6">
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3 text-sm text-amber-800">
          <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0" />
          <span>{loadError}</span>
        </div>
      </div>
    )
  }
  if (!list) {
    return (
      <div className="p-10 flex justify-center">
        <SabiLoader size="md" text="Loading the class list..." />
      </div>
    )
  }

  const skipped = (results || []).filter((row) => row.status === 'already_in_class')
  const notMade = (results || []).filter((row) => row.status === 'class_full' || row.status === 'failed')
  const seatsLeft = list.seat_limit === null ? null : Math.max(0, list.seat_limit - list.seats_used)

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
          name. They sign in with a name like <span className="font-mono text-gray-900">amina.bello@{list.school}</span>{' '}
          and a starting password you hand to them.
        </p>
      </div>

      {list.can_create ? (
        <div className="space-y-4">
          <div>
            <label htmlFor="class-list-text" className="text-sm font-medium text-gray-700">
              Pupils, one per line
            </label>
            <textarea
              id="class-list-text"
              value={text}
              onChange={(event) => {
                setText(event.target.value)
                setResults(null)
              }}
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
              <span>First name then last name. A CSV with two columns works too. Up to {MAX_CLASS_LIST_ROWS} pupils.</span>
            </div>
          </div>

          {parsed.rows.length > 0 && (
            <div className="rounded-xl border border-gray-200 overflow-hidden">
              <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-gray-700">
                  {parsed.rows.length} {parsed.rows.length === 1 ? 'pupil' : 'pupils'} read
                  {seatsLeft !== null && ` · ${seatsLeft} ${seatsLeft === 1 ? 'seat' : 'seats'} left in this cohort`}
                </span>
              </div>
              <div className="max-h-64 overflow-y-auto divide-y divide-gray-100">
                {parsed.rows.map((row, index) => (
                  <div key={`${index}-${row.firstName}-${row.lastName}`} className="px-4 py-2 flex items-center justify-between gap-4 text-sm">
                    <span className="text-gray-900 truncate">{fullName(row)}</span>
                    <span className="font-mono text-xs text-gray-500 truncate">
                      {signInNameBase(row.firstName, row.lastName)}@{list.school}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {(parsed.unreadable.length > 0 || parsed.tooMany) && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-1">
              {parsed.tooMany && <p>Only the first {MAX_CLASS_LIST_ROWS} pupils were read. Add the rest as a second list.</p>}
              {parsed.unreadable.length > 0 && (
                <p>
                  {parsed.unreadable.length} {parsed.unreadable.length === 1 ? 'line was' : 'lines were'} not read as a
                  name: {parsed.unreadable.slice(0, 5).join(', ')}
                  {parsed.unreadable.length > 5 ? '...' : ''}
                </p>
              )}
            </div>
          )}

          {creating ? (
            <div className="flex items-center gap-4">
              <SabiLoader size="sm" />
              <span className="text-sm text-gray-700">
                Creating accounts: {creating.done} of {creating.total}
              </span>
            </div>
          ) : (
            <Button
              type="button"
              disabled={parsed.rows.length === 0}
              onClick={() => send(parsed.rows, false)}
              className={`${primaryBtn} px-5`}
            >
              <Users className="w-4 h-4 mr-2" />
              Create {parsed.rows.length || ''} {parsed.rows.length === 1 ? 'account' : 'accounts'}
            </Button>
          )}
        </div>
      ) : (
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 text-sm text-gray-700">
          Only an organisation admin or program manager can add pupils. You can give a pupil a new password below.
        </div>
      )}

      {skipped.length > 0 && !creating && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-3">
          <p>
            {skipped.length} {skipped.length === 1 ? 'name is' : 'names are'} already in this class, so no second account
            was made: {skipped.map((row) => fullName({ firstName: row.first_name, lastName: row.last_name })).join(', ')}.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={secondaryBtn}
            onClick={() =>
              send(
                skipped.map((row) => ({ firstName: row.first_name, lastName: row.last_name })),
                true
              )
            }
          >
            They are different pupils: create them too
          </Button>
        </div>
      )}

      {notMade.length > 0 && !creating && (
        <div className="bg-red-50 border border-red-100 rounded-xl p-4 text-sm text-red-600 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span>
            {notMade.length} {notMade.length === 1 ? 'pupil was' : 'pupils were'} not added
            {notMade.some((row) => row.status === 'class_full') ? ' because the cohort has no seats left' : ''}:{' '}
            {notMade.map((row) => fullName({ firstName: row.first_name, lastName: row.last_name })).join(', ')}.
          </span>
        </div>
      )}

      {slips.length > 0 && (
        <div className="rounded-xl border border-gray-200 overflow-hidden">
          <div className="px-4 py-3 bg-green-50 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm text-green-800 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" />
              {slips.length} sign-in {slips.length === 1 ? 'slip' : 'slips'} ready. Passwords are shown only now: print
              or download them before you leave this page.
            </span>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" onClick={() => window.print()} className={`${primaryBtn} px-4`}>
                <Printer className="w-4 h-4 mr-2" />
                Print slips
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={downloadSlips} className={secondaryBtn}>
                <Download className="w-4 h-4 mr-2" />
                Download
              </Button>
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
              {list.school_name} · {cohortName}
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
          A pupil who forgets their password asks a teacher. &quot;New password&quot; replaces the old one and shows the
          new one above, once.
        </p>
      </div>
    </div>
  )
}
