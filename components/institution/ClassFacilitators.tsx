'use client'
import { useCallback, useEffect, useState } from 'react'
import { Loader2, Users } from 'lucide-react'
import { authFetch } from '@/lib/auth-fetch'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'

interface Facilitator {
  user_id: string
  full_name: string
  email: string
  runs: boolean
}

/** Who runs this class day to day. Shown to those who manage classes; a facilitator sees only the classes they are ticked on. */
export default function ClassFacilitators({ cohortId }: { cohortId: string }) {
  const [people, setPeople] = useState<Facilitator[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState<string | null>(null)

  const load = useCallback(async () => {
    setFailed(false)
    try {
      const res = await authFetch(`/api/cohorts/${cohortId}/facilitators`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setPeople((json.data ?? json).facilitators)
    } catch {
      setFailed(true)
    }
  }, [cohortId])

  useEffect(() => {
    load()
  }, [load])

  const change = async (person: Facilitator, runs: boolean) => {
    setSaving(person.user_id)
    try {
      const res = await authFetch(`/api/cohorts/${cohortId}/facilitators`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: person.user_id, runs }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error)
      setPeople((all) => all?.map((one) => (one.user_id === person.user_id ? { ...one, runs } : one)) ?? null)
      toast.success(runs ? `${person.full_name} now runs this class` : `${person.full_name} no longer runs this class`)
    } catch (error) {
      toast.error((error instanceof Error && error.message) || 'That could not be saved. Try again.')
    } finally {
      setSaving(null)
    }
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-6">
      <h3 className="font-medium text-gray-900 mb-1 flex items-center gap-2">
        <Users className="w-5 h-5 text-red-500" />Who runs this class
      </h3>
      <p className="text-sm text-gray-500 mb-4">Facilitators see and approve learners only in the classes you tick.</p>
      {failed ? (
        <div role="alert" className="text-sm text-gray-500">
          <p className="mb-3">The facilitators could not be loaded.</p>
          <Button variant="outline" size="sm" onClick={load} className="bg-white border border-gray-200 rounded-full shadow-sm">Try again</Button>
        </div>
      ) : people === null ? (
        <Loader2 className="w-5 h-5 animate-spin text-gray-400" aria-label="Loading" />
      ) : people.length === 0 ? (
        <p className="text-sm text-gray-600">Your school has no facilitators yet. Your school admin can invite one from the dashboard.</p>
      ) : (
        <ul className="space-y-1">
          {people.map((person) => (
            <li key={person.user_id}>
              <label className="flex items-center gap-3 min-h-11 py-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={person.runs}
                  disabled={saving !== null}
                  onChange={(e) => change(person, e.target.checked)}
                  className="w-5 h-5 accent-red-600 flex-shrink-0"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-gray-900 truncate">{person.full_name}</span>
                  <span className="block text-xs text-gray-500 truncate">{person.email}</span>
                </span>
                {saving === person.user_id && <Loader2 className="w-4 h-4 animate-spin text-gray-400 ml-auto" aria-label="Saving" />}
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
