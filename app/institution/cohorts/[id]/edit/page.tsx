'use client'

import { useEffect, useState } from 'react'
import { useRouter, useParams } from 'next/navigation'
import Link from 'next/link'
import { useAuth } from '@/hooks/useAuth'
import { supabase } from '@/lib/supabase'
import { askServer } from '@/lib/ask-server'
import { everyPage, MOST_PER_PAGE } from '@/lib/every-page'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Users,
  ChevronRight,
  Save,
  Loader2,
  AlertCircle,
  CheckCircle,
  Calendar,
  Key,
  Lock,
  Globe,
  ClipboardCheck,
  Hash,
  ArrowLeft,
} from 'lucide-react'
import { SabiPageLoader } from '@/components/ui/SabiLoader'

/* ── Types ── */

interface Cohort {
  id: string
  name: string
  description: string | null
  status: string
  enrollment_mode: string
  access_code: string | null
  start_date: string | null
  end_date: string | null
  seat_limit: number | null
  program: {
    id: string
    name: string
    slug: string
    institution_id: string
  }
  /** `completed_count` is null when the members could not be read. */
  stats: { member_count: number; completed_count: number | null }
}

/* ── Constants ── */

const statusOptions = [
  { value: 'draft', label: 'Draft', description: 'Not visible to learners' },
  { value: 'active', label: 'Active', description: 'Open for enrollment' },
  { value: 'closed', label: 'Closed', description: 'No new enrollments' },
  { value: 'archived', label: 'Archived', description: 'Hidden from view' },
]

const enrollmentModes = [
  { value: 'invite_only', label: 'Invite Only', icon: Lock, description: 'Only invited users can join' },
  { value: 'access_code', label: 'Access Code', icon: Key, description: 'Users need a code to join' },
  { value: 'approval_required', label: 'Approval Required', icon: ClipboardCheck, description: 'Users request to join, admin approves' },
  { value: 'public', label: 'Public', icon: Globe, description: 'Anyone can join freely' },
]

/* ── Page ── */

export default function EditCohortPage() {
  const { user, loading: authLoading } = useAuth()
  const router = useRouter()
  const params = useParams()
  const cohortId = params.id as string

  const [cohort, setCohort] = useState<Cohort | null>(null)
  const [failed, setFailed] = useState(false)
  /** The programs this cohort may be moved to. Null: it may not, or they are not known. */
  const [programs, setPrograms] = useState<{ id: string; name: string }[] | null>(null)
  const [programId, setProgramId] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  // Form state
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [status, setStatus] = useState('draft')
  const [enrollmentMode, setEnrollmentMode] = useState('invite_only')
  const [accessCode, setAccessCode] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [seatLimit, setSeatLimit] = useState('')

  useEffect(() => {
    if (!authLoading && !user) {
      router.push('/auth/login')
    }
  }, [user, authLoading, router])

  useEffect(() => {
    if (user && cohortId) {
      fetchCohort()
    }
  }, [user, cohortId])

  const getSession = async () => {
    const { data: { session } } = await supabase.auth.getSession()
    return session
  }

  const fetchCohort = async () => {
    try {
      setFailed(false)
      const answer = await askServer<any>(`/api/cohorts/${cohortId}`)
      if (answer.kind === 'not-found' || (answer.kind === 'failed' && answer.status === 403)) {
        router.push('/institution/cohorts')
        return
      }
      if (answer.kind === 'failed') {
        setFailed(true)
        return
      }
      const data = answer.data
      setCohort(data)
      setProgramId(data.program_id)
      if (data.status === 'draft' && data.stats?.completed_count !== null && data.stats?.member_count === 0) {
        fetchPrograms(data.program.institution_id)
      }

      // Populate form
      setName(data.name || '')
      setDescription(data.description || '')
      setStatus(data.status || 'draft')
      setEnrollmentMode(data.enrollment_mode || 'invite_only')
      setAccessCode(data.access_code || '')
      setStartDate(data.start_date ? data.start_date.split('T')[0] : '')
      setEndDate(data.end_date ? data.end_date.split('T')[0] : '')
      setSeatLimit(data.seat_limit?.toString() || '')
    } catch (err) {
      console.error('Error fetching cohort:', err)
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  // Without the list the program is shown as it is, and everything else can be changed.
  const fetchPrograms = async (institutionId: string) => {
    const all = await everyPage<{ id: string; name: string; status: string }>(async (page) => {
      const answer = await askServer<{ programs: { id: string; name: string; status: string }[]; total: number }>(
        `/api/programs?institution_id=${institutionId}&limit=${MOST_PER_PAGE}&page=${page}`
      )
      if (answer.kind !== 'ok') throw new Error('The programs could not be read')
      return { rows: answer.data.programs, total: answer.data.total }
    }).catch(() => null)
    setPrograms(all && all.filter((program) => program.status !== 'archived'))
  }

  const generateAccessCode = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    let code = ''
    for (let i = 0; i < 8; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length))
    }
    setAccessCode(code)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setSuccess('')
    setSaving(true)

    try {
      const session = await getSession()
      if (!session) return

      // Validation
      if (!name.trim()) {
        setError('Cohort name is required')
        setSaving(false)
        return
      }

      if (enrollmentMode === 'access_code' && !accessCode.trim()) {
        setError('Access code is required for this enrollment mode')
        setSaving(false)
        return
      }

      if (startDate && endDate && new Date(startDate) > new Date(endDate)) {
        setError('End date must be after start date')
        setSaving(false)
        return
      }

      const payload: Record<string, any> = {
        name: name.trim(),
        description: description.trim() || null,
        status,
        ...(programId !== cohort?.program.id && { program_id: programId }),
        enrollment_mode: enrollmentMode,
        access_code: enrollmentMode === 'access_code' ? accessCode.trim() : null,
        start_date: startDate || null,
        end_date: endDate || null,
        seat_limit: seatLimit ? parseInt(seatLimit, 10) : null,
      }

      const res = await fetch(`/api/cohorts/${cohortId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to update cohort')
      }

      setSuccess('Cohort updated successfully!')

      // Redirect after short delay
      setTimeout(() => {
        router.push(`/institution/cohorts/${cohortId}`)
      }, 1500)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update cohort')
    } finally {
      setSaving(false)
    }
  }

  // ── Loading ──
  if (authLoading || loading) {
    return <SabiPageLoader text="Loading cohort..." />
  }

  if (failed && !cohort) {
    return <ConnectionProblem title="We could not open this cohort." onRetry={fetchCohort} />
  }

  // ── Not found ──
  if (!cohort) {
    return (
      <div className="min-h-screen bg-gray-50">
        <div className="bg-white border-b border-gray-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3">
            <div className="flex items-center gap-2 text-sm">
              <Users className="w-4 h-4 text-red-500" />
              <span className="font-medium text-gray-900">Edit Cohort</span>
            </div>
          </div>
        </div>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="text-center">
            <div className="w-16 h-16 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center mx-auto mb-4">
              <AlertCircle className="w-8 h-8 text-red-500" />
            </div>
            <h2 className="text-xl font-medium tracking-tight text-gray-900 mb-2">Cohort not found</h2>
            <Link href="/institution/cohorts" className="text-red-600 hover:underline text-sm">Back to Cohorts</Link>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Sub-header */}
      <div className="bg-white border-b border-gray-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm">
              <Users className="w-4 h-4 text-red-500" />
              <span className="font-medium text-gray-900">Edit Cohort</span>
            </div>
            <div className="hidden sm:flex items-center gap-2 text-sm text-gray-500">
              <Link href="/institution/dashboard" className="hover:text-red-600 transition-colors">Dashboard</Link>
              <ChevronRight className="w-3.5 h-3.5" />
              <Link href="/institution/cohorts" className="hover:text-red-600 transition-colors">Cohorts</Link>
              <ChevronRight className="w-3.5 h-3.5" />
              <Link href={`/institution/cohorts/${cohort.id}`} className="hover:text-red-600 transition-colors truncate max-w-[100px]">{cohort.name}</Link>
              <ChevronRight className="w-3.5 h-3.5" />
              <span className="text-gray-900 font-medium">Edit</span>
            </div>
          </div>
        </div>
      </div>

      {/* Hero */}
      <div>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="flex items-center gap-4">
            <Link href={`/institution/cohorts/${cohort.id}`} className="p-2 bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm transition-colors">
              <ArrowLeft className="w-5 h-5 text-gray-600" />
            </Link>
            <div>
              <p className="text-xs font-medium uppercase tracking-[0.2em] text-red-600 mb-2">Cohort Settings</p>
              <h1 className="text-2xl sm:text-3xl font-medium tracking-tight text-gray-900">Edit <span className="font-serif italic text-red-600">cohort</span></h1>
              <p className="text-gray-600 mt-1">Update settings for {cohort.name}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Form */}
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Alerts */}
          {error && (
            <div className="bg-red-50 border border-gray-200 rounded-xl p-4 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-red-500 flex-shrink-0 mt-1" />
              <p className="text-red-700 text-sm">{error}</p>
            </div>
          )}

          {success && (
            <div className="bg-green-50 border border-green-200 rounded-xl p-4 flex items-start gap-3">
              <CheckCircle className="w-5 h-5 text-green-500 flex-shrink-0 mt-1" />
              <p className="text-green-700 text-sm">{success}</p>
            </div>
          )}

          {/* Basic Info */}
          <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
            <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
            <h2 className="text-lg font-medium tracking-tight text-gray-900 mb-4">Basic Information</h2>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Cohort Name <span className="text-red-500">*</span>
                </label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Spring 2026 Batch"
                  required
                  className="rounded-xl bg-white/70 border-gray-200 placeholder:text-gray-400 focus:border-red-400 focus:ring-red-400"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Description
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Brief description of this cohort..."
                  rows={3}
                  className="w-full px-3 py-2 rounded-xl bg-white/70 border border-gray-200 placeholder:text-gray-400 focus:ring-2 focus:ring-red-400 focus:border-red-400 focus:outline-none text-sm"
                />
              </div>

              <div>
                <label htmlFor="cohort-program" className="block text-sm font-medium text-gray-700 mb-1">
                  Program
                </label>
                {programs ? (
                  <select
                    id="cohort-program"
                    value={programId}
                    onChange={(e) => setProgramId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white/70 border border-gray-200 text-sm focus:border-red-400 focus:ring-red-400"
                  >
                    {!programs.some((program) => program.id === cohort.program.id) && (
                      <option value={cohort.program.id}>{cohort.program.name}</option>
                    )}
                    {programs.map((program) => (
                      <option key={program.id} value={program.id}>
                        {program.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div id="cohort-program" className="px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-sm text-gray-600">
                    {cohort.program?.name || 'No program assigned'}
                  </div>
                )}
                <p className="text-xs text-gray-500 mt-1">
                  The program can be changed while the cohort is a draft and nobody has joined it.
                </p>
              </div>
            </div>
          </div>

          {/* Status */}
          <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
            <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
            <h2 className="text-lg font-medium tracking-tight text-gray-900 mb-4">Status</h2>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {statusOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setStatus(opt.value)}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    status === opt.value
                      ? 'border-red-400 bg-red-50 ring-1 ring-red-200'
                      : 'border-gray-200 bg-white/70 hover:border-gray-200'
                  }`}
                >
                  <div className={`font-medium text-sm ${status === opt.value ? 'text-red-700' : 'text-gray-900'}`}>
                    {opt.label}
                  </div>
                  <div className="text-xs text-gray-500 mt-1">{opt.description}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Enrollment */}
          <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
            <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
            <h2 className="text-lg font-medium tracking-tight text-gray-900 mb-4">Enrollment Settings</h2>

            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {enrollmentModes.map((mode) => {
                  const Icon = mode.icon
                  return (
                    <button
                      key={mode.value}
                      type="button"
                      onClick={() => setEnrollmentMode(mode.value)}
                      className={`p-4 rounded-xl border text-left transition-all flex items-start gap-3 ${
                        enrollmentMode === mode.value
                          ? 'border-red-400 bg-red-50 ring-1 ring-red-200'
                          : 'border-gray-200 bg-white/70 hover:border-gray-200'
                      }`}
                    >
                      <Icon className={`w-5 h-5 flex-shrink-0 mt-1 ${enrollmentMode === mode.value ? 'text-red-500' : 'text-gray-400'}`} />
                      <div>
                        <div className={`font-medium text-sm ${enrollmentMode === mode.value ? 'text-red-700' : 'text-gray-900'}`}>
                          {mode.label}
                        </div>
                        <div className="text-xs text-gray-500 mt-1">{mode.description}</div>
                      </div>
                    </button>
                  )
                })}
              </div>

              {enrollmentMode === 'access_code' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Access Code <span className="text-red-500">*</span>
                  </label>
                  <div className="flex gap-2">
                    <Input
                      value={accessCode}
                      onChange={(e) => setAccessCode(e.target.value.toUpperCase())}
                      placeholder="e.g., SPRING2026"
                      className="font-mono rounded-xl bg-white/70 border-gray-200 placeholder:text-gray-400 focus:border-red-400 focus:ring-red-400"
                      required
                    />
                    <Button type="button" variant="outline" onClick={generateAccessCode} className="bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm">
                      Generate
                    </Button>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  <Hash className="w-4 h-4 inline mr-1 text-red-500" />
                  Seat Limit
                </label>
                <Input
                  type="number"
                  value={seatLimit}
                  onChange={(e) => setSeatLimit(e.target.value)}
                  placeholder="Leave empty for unlimited"
                  min="1"
                  className="rounded-xl bg-white/70 border-gray-200 placeholder:text-gray-400 focus:border-red-400 focus:ring-red-400"
                />
                <p className="text-xs text-gray-500 mt-1">Maximum number of members allowed</p>
              </div>
            </div>
          </div>

          {/* Schedule */}
          <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
            <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
            <h2 className="text-lg font-medium tracking-tight text-gray-900 mb-4 flex items-center gap-2">
              <Calendar className="w-5 h-5 text-red-500" />
              Schedule
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Start Date
                </label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="rounded-xl bg-white/70 border-gray-200 placeholder:text-gray-400 focus:border-red-400 focus:ring-red-400"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  End Date
                </label>
                <Input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="rounded-xl bg-white/70 border-gray-200 placeholder:text-gray-400 focus:border-red-400 focus:ring-red-400"
                />
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-between pt-4">
            <Link href={`/institution/cohorts/${cohort.id}`}>
              <Button type="button" variant="outline" className="bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm">
                Cancel
              </Button>
            </Link>
            <Button
              type="submit"
              disabled={saving}
              className="relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all gap-2"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Saving...
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  Save Changes
                </>
              )}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
