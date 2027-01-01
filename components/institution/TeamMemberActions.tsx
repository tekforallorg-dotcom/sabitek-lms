'use client'
import { useState } from 'react'
import { toast } from '@/components/ui/toast'
import { COURSES_NEED_SOMEBODY } from '@/lib/api-refusals'
import { supabase } from '@/lib/supabase'

interface Props {
  institutionId: string
  member: { id: string; role: string; user: { full_name: string } }
  roles: readonly { value: string; label: string; hint: string }[]
  /** null: taken off the team. */
  onChange: (role: string | null) => void
}

/** What was asked for: another role, or null to take them off the team. */
type Wanted = { role: string | null }
interface HandOver {
  error: string
  courses: string[]
  instructors: { id: string; name: string }[]
}

const solid = 'min-h-11 rounded-full bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60 cursor-pointer'
const quiet = 'min-h-11 rounded-full border border-gray-200 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 cursor-pointer'
const field = 'min-h-11 rounded-xl border border-gray-200 bg-white px-3 text-sm text-gray-900 cursor-pointer'

/** For the school's admin, beside each person on the team: what they do, and taking them off it. */
export default function TeamMemberActions({ institutionId, member, roles, onChange }: Props) {
  const [busy, setBusy] = useState(false)
  const [sure, setSure] = useState(false)
  const [handOver, setHandOver] = useState<(HandOver & Wanted) | null>(null)
  const [to, setTo] = useState('')
  const name = member.user.full_name || 'This person'

  const close = () => {
    setSure(false)
    setHandOver(null)
    setTo('')
  }

  const send = async ({ role }: Wanted) => {
    setBusy(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch(`/api/institutions/${institutionId}/members/${member.id}`, {
        method: role ? 'PATCH' : 'DELETE',
        headers: { Authorization: `Bearer ${session?.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(role && { role }), ...(to && { courses_to: to }) }),
      })
      const answer = await res.json().catch(() => null)
      if (answer?.code === COURSES_NEED_SOMEBODY) {
        setTo('')
        return setHandOver({ ...answer, role })
      }
      if (!res.ok) throw new Error(answer?.error ?? 'Nothing was changed. Try again.')
      close()
      onChange(role)
      toast.success(role ? `${name} is now ${roles.find((r) => r.value === role)?.label}` : `${name} is off your team`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Nothing was changed. Try again.')
    } finally {
      setBusy(false)
    }
  }

  if (handOver) {
    const { courses, instructors } = handOver
    return (
      <div role="group" aria-label={`The courses of ${name}`} className="w-full rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-700">
        <p className="mb-1 font-medium text-gray-900">{handOver.error}</p>
        <p className="mb-3">
          {courses.slice(0, 3).join(', ')}
          {courses.length > 3 && ` and ${courses.length - 3} more`}. Learners keep their courses and their progress.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {instructors.length > 0 && (
            <>
              <select aria-label="Who looks after the courses now" autoFocus value={to} disabled={busy} onChange={(event) => setTo(event.target.value)} className={field}>
                <option value="">Choose an instructor</option>
                {instructors.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
              <button type="button" disabled={busy || !to} onClick={() => send({ role: handOver.role })} className={solid}>
                {busy ? 'Saving...' : handOver.role ? 'Hand over and change role' : 'Hand over and remove'}
              </button>
            </>
          )}
          <button type="button" disabled={busy} onClick={close} className={quiet}>
            {instructors.length > 0 ? 'Cancel' : 'Close'}
          </button>
        </div>
      </div>
    )
  }

  if (sure) {
    return (
      <div role="alertdialog" aria-label={`Remove ${name}?`} className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-gray-700">Remove {name} from your school?</span>
        <button type="button" disabled={busy} onClick={() => send({ role: null })} className={solid}>
          {busy ? 'Removing...' : 'Remove'}
        </button>
        <button type="button" autoFocus disabled={busy} onClick={close} className={quiet}>
          Keep
        </button>
      </div>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label={`What ${name} does`} value={member.role} disabled={busy} onChange={(event) => send({ role: event.target.value })} className={field}>
        {roles.map((role) => (
          <option key={role.value} value={role.value}>
            {role.label}
          </option>
        ))}
      </select>
      <button type="button" disabled={busy} onClick={() => setSure(true)} className="min-h-11 rounded-full px-3 text-sm font-medium text-red-600 hover:bg-red-50 cursor-pointer">
        Remove
      </button>
    </div>
  )
}
