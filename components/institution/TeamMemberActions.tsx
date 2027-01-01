'use client'
import { useState } from 'react'
import { toast } from '@/components/ui/toast'
import { supabase } from '@/lib/supabase'

interface Props {
  institutionId: string
  member: { id: string; role: string; user: { full_name: string } }
  roles: readonly { value: string; label: string; hint: string }[]
  /** null: taken off the team. */
  onChange: (role: string | null) => void
}

/** For the school's admin, beside each person on the team: what they do, and taking them off it. */
export default function TeamMemberActions({ institutionId, member, roles, onChange }: Props) {
  const [busy, setBusy] = useState(false)
  const [sure, setSure] = useState(false)
  const name = member.user.full_name || 'This person'

  const send = async (method: 'PATCH' | 'DELETE', role?: string) => {
    setBusy(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch(`/api/institutions/${institutionId}/members/${member.id}`, {
        method,
        headers: { Authorization: `Bearer ${session?.access_token}`, 'Content-Type': 'application/json' },
        ...(role && { body: JSON.stringify({ role }) }),
      })
      if (!res.ok) {
        const answer = await res.json().catch(() => null)
        throw new Error(answer?.error ?? 'Nothing was changed. Try again.')
      }
      onChange(role ?? null)
      toast.success(role ? `${name} is now ${roles.find((r) => r.value === role)?.label}` : `${name} is off your team`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Nothing was changed. Try again.')
    } finally {
      setBusy(false)
      setSure(false)
    }
  }

  if (sure) {
    return (
      <div role="alertdialog" aria-label={`Remove ${name}?`} className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-gray-700">Remove {name} from your school?</span>
        <button type="button" disabled={busy} onClick={() => send('DELETE')} className="min-h-11 rounded-full bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60 cursor-pointer">
          {busy ? 'Removing...' : 'Remove'}
        </button>
        <button type="button" autoFocus disabled={busy} onClick={() => setSure(false)} className="min-h-11 rounded-full border border-gray-200 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 cursor-pointer">
          Keep
        </button>
      </div>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label={`What ${name} does`}
        value={member.role}
        disabled={busy}
        onChange={(event) => send('PATCH', event.target.value)}
        className="min-h-11 rounded-xl border border-gray-200 bg-white px-3 text-sm text-gray-900 cursor-pointer"
      >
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
