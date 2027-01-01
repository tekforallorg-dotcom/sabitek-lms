'use client'

import { useEffect, useState, useRef, Suspense } from 'react'
import { useRouter, useParams, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import QrStudio from '@/components/qr/QrStudio'
import ClassListPanel from '@/components/institution/ClassListPanel'
import ClassFacilitators from '@/components/institution/ClassFacilitators'
import TodaysLesson from '@/components/institution/TodaysLesson'
import { csvCell, displaySignInName } from '@/lib/class-accounts'
import { useAuth } from '@/hooks/useAuth'
import { DashboardCrumb, useStaffMay } from '@/components/auth/StaffRole'
import { supabase } from '@/lib/supabase'
import { toast } from '@/components/ui/toast'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import SabiLoader, { SabiPageLoader } from '@/components/ui/SabiLoader'
import { Input } from '@/components/ui/input'
import { isAtRisk, isPlace } from '@/lib/cohorts/places'
import { MEMBERS_PER_PAGE, memberListPath, showingRange, type MemberListAnswer } from '@/lib/cohorts/member-list'
import { everyPage, MOST_PER_PAGE } from '@/lib/every-page'
import { BellRing,
  Users,
  ChevronRight,
  Calendar,
  Edit,
  UserPlus,
  Mail,
  MoreVertical,
  Trash2,
  CheckCircle,
  AlertCircle,
  BookOpen,
  Settings,
  Key,
  Copy,
  Lock,
  Globe,
  ClipboardCheck,
  Loader2,
  Search,
  Target,
  Hash,
  XCircle,
  ShieldCheck,
  Link2,
  QrCode,
  Download,
  Info,
  Zap,
  Upload,
  FileSpreadsheet,
  X,
} from 'lucide-react'

/* ── Types ── */

interface Cohort {
  id: string
  name: string
  status: string
  enrollment_mode: string
  access_code: string | null
  start_date: string | null
  end_date: string | null
  seat_limit: number | null
  created_at: string
  program: {
    id: string
    name: string
    slug: string
    institution_id: string
  }
  /** Over the whole cohort; the member list below is one page of it. */
  stats?: { completed_count: number | null; average_progress: number | null; cannot_finish?: boolean }
}

interface CohortMember {
  id: string
  user_id: string
  status: string
  sponsorship: string
  /** Null when it could not be loaded. */
  progress_pct: number | null
  /** Has finished the program. Null when it could not be loaded. */
  finished: boolean | null
  last_activity_at?: string | null
  joined_at: string | null
  invited_at: string | null
  applied_at: string | null
  user: {
    id: string
    full_name: string
    email: string
    avatar_url: string | null
  }
}

interface CohortInvite {
  id: string
  token: string
  type: string
  status: 'ACTIVE' | 'REVOKED' | 'EXHAUSTED'
  expires_at: string | null
  max_uses: number | null
  use_count: number
  created_at: string
  created_by: string
  revoked_at: string | null
  revoked_by: string | null
  revoke_reason: string | null
  metadata: Record<string, unknown> | null
  join_url: string
  is_usable: boolean
  creator?: { id: string; full_name: string; email: string } | null
}

interface BulkResult {
  email: string
  status: 'invited' | 'already_member' | 'not_found' | 'seat_limit' | 'error'
  message: string
}

interface BulkSummary {
  total: number
  invited: number
  already_member: number
  not_found: number
  seat_limit: number
  errors: number
}

/* ── Status configs ── */

const statusColors: Record<string, { dot: string; bg: string; text: string }> = {
  draft: { dot: 'bg-gray-400', bg: 'bg-gray-50 border-gray-200', text: 'text-gray-600' },
  active: { dot: 'bg-green-400', bg: 'bg-green-50 border-green-100', text: 'text-green-700' },
  closed: { dot: 'bg-amber-400', bg: 'bg-amber-50 border-amber-100', text: 'text-amber-700' },
  archived: { dot: 'bg-gray-400', bg: 'bg-gray-50 border-gray-200', text: 'text-gray-600' },
}

const memberStatusColors: Record<string, { dot: string; bg: string; text: string }> = {
  active: { dot: 'bg-green-400', bg: 'bg-green-50 border-green-100', text: 'text-green-700' },
  invited: { dot: 'bg-red-400', bg: 'bg-red-50 border-gray-200', text: 'text-red-700' },
  pending_approval: { dot: 'bg-red-400', bg: 'bg-red-50 border-gray-200', text: 'text-red-700' },
  removed: { dot: 'bg-gray-400', bg: 'bg-gray-50 border-gray-200', text: 'text-gray-600' },
  withdrawn: { dot: 'bg-gray-400', bg: 'bg-gray-50 border-gray-200', text: 'text-gray-600' },
  completed: { dot: 'bg-green-400', bg: 'bg-green-50 border-green-100', text: 'text-green-700' },
}

const enrollmentModeLabels: Record<string, { icon: React.ReactNode; label: string }> = {
  invite_only: { icon: <Lock className="w-4 h-4" />, label: 'Invite Only' },
  access_code: { icon: <Key className="w-4 h-4" />, label: 'Access Code' },
  approval_required: { icon: <ClipboardCheck className="w-4 h-4" />, label: 'Approval Required' },
  public: { icon: <Globe className="w-4 h-4" />, label: 'Public' },
}

const enrollmentModeExplainer: Record<string, string> = {
  invite_only: 'Only people with this invite link can join. Links can be revoked anytime.',
  access_code: 'Anyone with this link joins immediately - no admin approval needed.',
  approval_required: 'People who click the link submit a join request. You approve or reject each one.',
  public: 'This cohort is open - the link gives learners a direct path to join.',
}

const statusFilterOptions = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'pending_approval', label: 'Pending' },
  { value: 'invited', label: 'Invited' },
  { value: 'completed', label: 'Completed' },
  { value: 'removed', label: 'Removed' },
] as const

/* ── Shared button styles ── */

const primaryBtn = 'relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all'
const secondaryBtn = 'bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm'

const PROGRESS_MISSING = 'Progress could not be loaded.'

/* ── CSV parser helper ── */

function parseEmailsFromCSV(text: string): string[] {
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g
  const matches = text.match(emailRegex) || []
  // Deduplicate and lowercase
  return [...new Set(matches.map((e) => e.toLowerCase().trim()))]
}

/* ── Page ── */

function CohortDetailPageContent() {
  const canManage = useStaffMay()('manageCohorts')
  const { user, loading: authLoading } = useAuth()
  const router = useRouter()
  const params = useParams()
  const searchParams = useSearchParams()
  const cohortId = params.id as string
  const initialTab = searchParams.get('tab') || 'overview'

  const [cohort, setCohort] = useState<Cohort | null>(null)
  /** The last list that came, and the question it answers. */
  const [answered, setAnswered] = useState<{ question: string; list: MemberListAnswer<CohortMember> } | null>(null)
  const [failedQuestion, setFailedQuestion] = useState<string | null>(null)
  const [memberPage, setMemberPage] = useState(1)
  const [memberReload, setMemberReload] = useState(0)
  const [fetchedPending, setFetchedPending] = useState<CohortMember[] | null>(null)
  const [pendingFailed, setPendingFailed] = useState(false)
  const [pendingTry, setPendingTry] = useState(0)
  const [exporting, setExporting] = useState(false)
  const memberTableRef = useRef<HTMLDivElement>(null)
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState(initialTab)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviting, setInviting] = useState(false)
  const [inviteError, setInviteError] = useState('')
  const [decisionFailed, setDecisionFailed] = useState<{ message: string; again: () => void } | null>(null)
  const [inviteSuccess, setInviteSuccess] = useState('')
  const [memberSearch, setMemberSearch] = useState('')
  /** What the list is searched for: `memberSearch` once the typing stops. */
  const [searchedFor, setSearchedFor] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [openMemberMenu, setOpenMemberMenu] = useState<string | null>(null)
  /** The learners a decision is being saved for: each on their own, so one does not wait for another. */
  const [deciding, setDeciding] = useState<string[]>([])

  // ── Invite Learners panel state ──
  const [invites, setInvites] = useState<CohortInvite[]>([])
  const [invitesLoading, setInvitesLoading] = useState(false)
  const [invitesFailed, setInvitesFailed] = useState(false)
  const [inviteTab, setInviteTab] = useState<'link' | 'qr' | 'csv' | 'class'>(searchParams.get('with') === 'class' ? 'class' : 'link')
  const [generating, setGenerating] = useState(false)
  const [generateError, setGenerateError] = useState<string | null>(null)
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [selectedQrInviteId, setSelectedQrInviteId] = useState<string | null>(null)

  // ── CSV bulk invite state ──
  const [csvEmails, setCsvEmails] = useState<string[]>([])
  const [csvFileName, setCsvFileName] = useState<string | null>(null)
  const [csvUploading, setCsvUploading] = useState(false)
  const [csvError, setCsvError] = useState<string | null>(null)
  const [bulkResults, setBulkResults] = useState<BulkResult[] | null>(null)
  const [bulkSummary, setBulkSummary] = useState<BulkSummary | null>(null)
  const csvInputRef = useRef<HTMLInputElement>(null)

  // ── Confirm dialog state ──
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean
    title: string
    message: string
    onConfirm: () => void
  }>({ isOpen: false, title: '', message: '', onConfirm: () => {} })

  const showConfirm = (title: string, message: string, onConfirm: () => void) => {
    setConfirmDialog({ isOpen: true, title, message, onConfirm })
  }

  const closeConfirm = () => {
    setConfirmDialog({ isOpen: false, title: '', message: '', onConfirm: () => {} })
  }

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
      const session = await getSession()
      if (!session) return

      const res = await fetch(`/api/cohorts/${cohortId}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      })

      if (!res.ok) {
        router.push('/institution/cohorts')
        return
      }

      const json = await res.json()
      const cohortData = json.data || json
      setCohort(cohortData)
    } catch (error: unknown) {
      console.error('Error fetching cohort:', error)
    } finally {
      setLoading(false)
    }
  }

  const loadMembers = async (
    ask: Parameters<typeof memberListPath>[1]
  ): Promise<MemberListAnswer<CohortMember>> => {
    const session = await getSession()
    if (!session) throw new Error('Not signed in')
    const res = await fetch(memberListPath(cohortId, ask), {
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
    if (!res.ok) throw new Error(`Members could not be loaded (${res.status})`)
    const json = await res.json()
    return json.data || json
  }

  /** Ask for the page on screen again, after something in the cohort changed. */
  const fetchMembers = () => setMemberReload((n) => n + 1)

  const memberAsk = { page: memberPage, limit: MEMBERS_PER_PAGE, status: statusFilter, search: searchedFor }
  const memberQuestion = (page: number) => `${memberReload} ${memberListPath(cohortId, { ...memberAsk, page })}`
  const question = memberQuestion(memberPage)
  const memberList = answered?.list ?? null
  const memberListState =
    answered?.question === question ? 'ready' : failedQuestion === question ? 'failed' : 'loading'

  useEffect(() => {
    if (!user || !cohortId || answered?.question === question) return
    // An answer that a later question has overtaken is dropped.
    let overtaken = false
    setFailedQuestion(null)
    loadMembers(memberAsk)
      .then((list) => {
        if (overtaken) return
        // A page that is gone is answered with the last one: that is then the
        // page on screen, and its question has been answered.
        setAnswered({ question: memberQuestion(list.pagination.page), list })
        setMemberPage(list.pagination.page)
      })
      .catch((error: unknown) => {
        if (overtaken) return
        console.error('Error fetching members:', error)
        setFailedQuestion(question)
      })
    return () => { overtaken = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, cohortId, question])

  useEffect(() => {
    const search = memberSearch.trim()
    if (search === searchedFor) return
    const timer = setTimeout(() => { setSearchedFor(search); setMemberPage(1) }, 300)
    return () => clearTimeout(timer)
  }, [memberSearch, searchedFor])

  const showStatus = (status: string) => {
    setStatusFilter(status)
    setMemberPage(1)
  }

  const showMemberPage = (page: number) => {
    setMemberPage(page)
    memberTableRef.current?.scrollIntoView({ block: 'start' })
  }

  // The first few people waiting for approval, for the overview. They are in
  // the list when it holds the whole class, and asked for when it does not.
  const holdsEveryone = !!memberList && memberList.members.length === memberList.counts.all
  const pendingMembers = holdsEveryone
    ? memberList.members.filter((m) => m.status === 'pending_approval').slice(0, 5)
    : fetchedPending

  // Asked again when the list changes or on "Try again". Every ask goes through
  // this effect, so a slow answer never replaces a newer one.
  useEffect(() => {
    if (activeTab !== 'overview' || holdsEveryone || !memberList?.counts.pending_approval) return
    let overtaken = false
    setPendingFailed(false)
    loadMembers({ page: 1, limit: 5, status: 'pending_approval', search: '' })
      .then((answer) => { if (!overtaken) setFetchedPending(answer.members) })
      .catch((error: unknown) => {
        if (overtaken) return
        console.error('Error fetching pending members:', error)
        setPendingFailed(true)
      })
    return () => { overtaken = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, memberList, pendingTry])

  useEffect(() => {
    if (user && cohortId && activeTab === 'invite') {
      fetchInvites()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, cohortId, activeTab])

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault()
    setInviteError('')
    setInviteSuccess('')
    setInviting(true)

    try {
      const session = await getSession()
      if (!session) return

      const res = await fetch(`/api/cohorts/${cohortId}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ email: inviteEmail }),
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to invite member')
      }

      setInviteSuccess(`Invitation sent to ${inviteEmail}`)
      setInviteEmail('')
      fetchMembers()
      fetchCohort()
    } catch (err: unknown) {
      setInviteError(err instanceof Error ? err.message : 'Failed to invite')
    } finally {
      setInviting(false)
    }
  }

  const handleMemberAction = async (memberId: string, action: 'approve' | 'reject' | 'remove', reason?: string) => {
    setDeciding((ids) => [...ids, memberId])
    setOpenMemberMenu(null)
    const name = [...filteredMembers, ...(pendingMembers ?? [])].find((m) => m.id === memberId)?.user.full_name || 'The learner'

    try {
      const session = await getSession()
      if (!session) throw new Error('Your sign-in has ended. Sign in again.')

      const res = await fetch(`/api/cohorts/${cohortId}/members/${memberId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify(reason ? { action, reason } : { action }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || '')
      }

      setDecisionFailed(null)
      toast.success({ approve: `${name} is in the class`, reject: `${name} was not approved`, remove: `${name} was removed` }[action])
      fetchMembers()
      fetchCohort()
    } catch (error: unknown) {
      console.error(`Error performing ${action}:`, error)
      // (A failed fetch is a TypeError: the connection, not an answer.)
      const why = error instanceof Error && !(error instanceof TypeError) ? error.message : ''
      setDecisionFailed({
        message: `${name} could not be ${{ approve: 'approved', reject: 'rejected', remove: 'removed' }[action]}. ${why || 'Check your connection.'}`,
        again: () => handleMemberAction(memberId, action, reason),
      })
      // It may have been saved all the same: show how things are.
      fetchMembers()
    } finally {
      setDeciding((ids) => ids.filter((id) => id !== memberId))
    }
  }

  const handleRemoveMember = (memberId: string) => {
    showConfirm(
      'Remove Member',
      'Are you sure you want to remove this member from the cohort? They will lose access to all program content.',
      async () => {
        closeConfirm()
        await handleMemberAction(memberId, 'remove', 'Removed by administrator')
      }
    )
  }

  const handleApproveMember = async (memberId: string) => {
    await handleMemberAction(memberId, 'approve')
  }

  const handleRejectMember = (memberId: string) => {
    showConfirm(
      'Reject Application',
      'Are you sure you want to reject this application? The learner will be notified.',
      async () => {
        closeConfirm()
        await handleMemberAction(memberId, 'reject', 'Application rejected')
      }
    )
  }

  /* ── Invite Learners handlers ── */

  const fetchInvites = async () => {
    setInvitesLoading(true)
    try {
      const session = await getSession()
      if (!session) return
      const list = await everyPage<CohortInvite>(async (page) => {
        const res = await fetch(`/api/cohorts/${cohortId}/invites?status=ACTIVE&limit=${MOST_PER_PAGE}&page=${page}`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
        })
        if (!res.ok) throw new Error(`Invites could not be loaded (${res.status})`)
        const json = await res.json()
        const answer = json.data || json
        return { rows: answer.invites, total: answer.total }
      })
      setInvites(list)
      setInvitesFailed(false)
      if (list.length > 0 && !selectedQrInviteId) {
        setSelectedQrInviteId(list[0].id)
      }
    } catch (err) {
      console.error('Error fetching invites:', err)
      setInvitesFailed(true)
    } finally {
      setInvitesLoading(false)
    }
  }

  const handleGenerateInvite = async () => {
    setGenerating(true)
    setGenerateError(null)
    try {
      const session = await getSession()
      if (!session) return
      const res = await fetch(`/api/cohorts/${cohortId}/invites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ type: 'LINK' }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to generate invite link')
      }
      const json = await res.json()
      const newInvite: CohortInvite = json.data || json
      setInvites((prev) => [newInvite, ...prev])
      setSelectedQrInviteId(newInvite.id)
      try {
        await navigator.clipboard.writeText(newInvite.join_url)
        setCopiedInviteId(newInvite.id)
        setTimeout(() => setCopiedInviteId(null), 2000)
      } catch { /* clipboard denied */ }
    } catch (err: unknown) {
      setGenerateError(err instanceof Error ? err.message : 'Failed to generate invite')
    } finally {
      setGenerating(false)
    }
  }

  const handleCopyInvite = async (invite: CohortInvite) => {
    try {
      await navigator.clipboard.writeText(invite.join_url)
      setCopiedInviteId(invite.id)
      setTimeout(() => setCopiedInviteId(null), 2000)
    } catch (err) { console.error('Clipboard error:', err) }
  }

  const handleRevokeInvite = (inviteId: string) => {
    showConfirm(
      'Revoke Invite Link',
      "Revoke this invite link? Anyone who hasn't joined yet won't be able to use it.",
      async () => {
        closeConfirm()
        setRevokingId(inviteId)
        try {
          const session = await getSession()
          if (!session) return
          const res = await fetch(`/api/cohorts/${cohortId}/invites/${inviteId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${session.access_token}` },
          })
          if (!res.ok) {
            const data = await res.json().catch(() => ({}))
            console.error('Revoke failed:', data.error)
            return
          }
          setInvites((prev) => prev.filter((inv) => inv.id !== inviteId))
          if (selectedQrInviteId === inviteId) setSelectedQrInviteId(null)
        } catch (err) { console.error('Error revoking invite:', err) }
        finally { setRevokingId(null) }
      }
    )
  }

  /* ── CSV Bulk Invite handlers ── */

  const handleCSVFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    setCsvError(null)
    setBulkResults(null)
    setBulkSummary(null)

    if (!file.name.match(/\.(csv|txt)$/i)) {
      setCsvError('Please upload a .csv or .txt file')
      return
    }

    if (file.size > 1024 * 1024) {
      setCsvError('File is too large. Maximum 1MB.')
      return
    }

    const reader = new FileReader()
    reader.onload = (evt) => {
      const text = evt.target?.result as string
      const emails = parseEmailsFromCSV(text)
      if (emails.length === 0) {
        setCsvError('No valid email addresses found in the file')
        return
      }
      if (emails.length > 200) {
        setCsvError(`Found ${emails.length} emails. Maximum 200 per batch.`)
        return
      }
      setCsvEmails(emails)
      setCsvFileName(file.name)
    }
    reader.onerror = () => {
      setCsvError('Failed to read the file')
    }
    reader.readAsText(file)

    // Reset the input so same file can be re-selected
    e.target.value = ''
  }

  const handleCSVClear = () => {
    setCsvEmails([])
    setCsvFileName(null)
    setCsvError(null)
    setBulkResults(null)
    setBulkSummary(null)
  }

  const handleCSVRemoveEmail = (emailToRemove: string) => {
    setCsvEmails((prev) => prev.filter((e) => e !== emailToRemove))
  }

  const handleCSVSubmit = async () => {
    if (csvEmails.length === 0) return
    setCsvUploading(true)
    setCsvError(null)

    try {
      const session = await getSession()
      if (!session) return

      const res = await fetch(`/api/cohorts/${cohortId}/members/bulk`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ emails: csvEmails }),
      })

      const json = await res.json().catch(() => ({}))
      const payload = json.data || json

      if (!res.ok) {
        throw new Error(payload.error || 'Bulk invite failed')
      }

      setBulkResults(payload.results || [])
      setBulkSummary(payload.summary || null)
      fetchMembers()
      fetchCohort()
    } catch (err: unknown) {
      setCsvError(err instanceof Error ? err.message : 'Bulk invite failed')
    } finally {
      setCsvUploading(false)
    }
  }

  const filteredMembers = memberList?.members ?? []
  const memberCounts = memberList?.counts
  const pendingCount = memberCounts?.pending_approval ?? 0

  const progressMissing = cohort?.stats?.average_progress === null || filteredMembers.some((m) => m.progress_pct === null)

/* ── Export Members CSV ── */

  /** Everyone who matches the search and the filter, not only the page on screen. */
  const handleExportCSV = async () => {
    setExporting(true)
    try {
      const matching = await everyPage(async (page) => {
        const answer = await loadMembers({ page, limit: MOST_PER_PAGE, status: statusFilter, search: searchedFor })
        return { rows: answer.members, total: answer.pagination.total }
      })
      saveMembersCSV(matching)
    } catch (error: unknown) {
      console.error('Error exporting members:', error)
      toast.error('The file could not be made. Try again.')
    } finally {
      setExporting(false)
    }
  }

  const saveMembersCSV = (matching: CohortMember[]) => {
    const rows = matching.map((m) => ({
      name: m.user.full_name || 'Unknown',
      email: displaySignInName(m.user.email),
      status: m.status,
      progress: m.progress_pct ?? '',
      joined: m.joined_at || m.invited_at || m.applied_at || '',
    }))

    const header = 'Name,Email,Status,Progress (%),Date\n'
    // Names are typed by members themselves. csvCell keeps a spreadsheet from running one as a formula.
    const csv = header + rows.map((r) =>
      `${csvCell(r.name)},${csvCell(r.email)},${csvCell(r.status)},${r.progress},"${r.joined ? new Date(r.joined).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : ''}"`
    ).join('\n')

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${cohort?.name || 'cohort'}-members-${statusFilter}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  const formatInviteExpiry = (expiresAt: string | null): string => {
    if (!expiresAt) return 'No expiry'
    const expiry = new Date(expiresAt)
    const now = new Date()
    if (expiry < now) return 'Expired'
    const diffMs = expiry.getTime() - now.getTime()
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24))
    if (diffDays <= 1) return 'Expires today'
    if (diffDays < 30) return `Expires in ${diffDays} days`
    return `Expires ${expiry.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })}`
  }

  const copyAccessCode = () => {
    if (cohort?.access_code) navigator.clipboard.writeText(cohort.access_code)
  }

  const formatDate = (dateString: string | null) => {
    if (!dateString) return 'Not set'
    return new Date(dateString).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })
  }

  const getStatusStyle = (status: string) => statusColors[status] || statusColors.draft
  const getMemberStatusStyle = (status: string) => memberStatusColors[status] || memberStatusColors.active

  const [nudging, setNudging] = useState<string | null>(null)
  const handleNudge = async (memberId: string) => {
    try {
      setNudging(memberId)
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) return
      const res = await fetch(`/api/cohorts/${cohortId}/members/${memberId}/nudge`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
      })
      if (res.ok) toast.success('Nudge sent')
      else toast.error('Could not send nudge')
    } catch {
      toast.error('Could not send nudge')
    } finally {
      setNudging(null)
    }
  }

  if (authLoading || loading) {
    return (
      <SabiPageLoader text="Loading cohort..." />
    )
  }

  if (!cohort) {
    return (
      <div className="min-h-screen bg-gray-50">
        <div className="bg-white border-b border-gray-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3">
            <div className="flex items-center gap-2 text-sm">
              <Users className="w-4 h-4 text-red-500" />
              <span className="font-medium text-gray-900">Cohort</span>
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

  const decideButtons = (member: CohortMember) => {
    const busy = deciding.includes(member.id)
    const name = member.user.full_name || 'this learner'
    return (
      <div className="flex items-center gap-2">
        <Button variant="outline" onClick={() => handleApproveMember(member.id)} disabled={busy} aria-label={`Approve ${name}`} className="h-11 flex-1 sm:flex-none gap-2 px-4 text-sm font-medium rounded-full text-green-700 border-green-200 bg-white hover:bg-green-50 shadow-sm">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}Approve
        </Button>
        <Button variant="outline" onClick={() => handleRejectMember(member.id)} disabled={busy} aria-label={`Reject ${name}`} className="h-11 flex-1 sm:flex-none gap-2 px-4 text-sm font-medium rounded-full text-red-700 border-gray-200 bg-white hover:bg-red-50 shadow-sm">
          <XCircle className="w-4 h-4" />Reject
        </Button>
      </div>
    )
  }

  const cohortStatusStyle = getStatusStyle(cohort.status)
  const enrollMode = enrollmentModeLabels[cohort.enrollment_mode] || enrollmentModeLabels.invite_only

  const bulkResultStatusStyle: Record<string, { bg: string; text: string }> = {
    invited: { bg: 'bg-green-50', text: 'text-green-700' },
    already_member: { bg: 'bg-gray-50', text: 'text-gray-600' },
    not_found: { bg: 'bg-amber-50', text: 'text-amber-700' },
    seat_limit: { bg: 'bg-red-50', text: 'text-red-700' },
    error: { bg: 'bg-red-50', text: 'text-red-700' },
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {/* ── Sub-header ── */}
      <div className="bg-white border-b border-gray-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm">
              <Users className="w-4 h-4 text-red-500" />
              <span className="font-medium text-gray-900">Cohort Details</span>
            </div>
            <div className="hidden sm:flex items-center gap-2 text-sm text-gray-500">
              <DashboardCrumb>Dashboard</DashboardCrumb>
              <ChevronRight className="w-3.5 h-3.5" />
              <Link href="/institution/cohorts" className="hover:text-red-600 transition-colors">Cohorts</Link>
              <ChevronRight className="w-3.5 h-3.5" />
              <span className="text-gray-900 font-medium truncate max-w-[120px]">{cohort.name}</span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Hero ── */}
      <div>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-[0.2em] text-red-600 mb-2">Cohort Details</p>
              <h1 className="text-2xl sm:text-3xl font-medium tracking-tight text-gray-900 flex items-center gap-3">
                <div className="w-10 h-10 bg-red-600 rounded-xl flex items-center justify-center">
                  <Users className="w-5 h-5 text-white" />
                </div>
                <span>The <span className="font-serif italic text-red-600">{cohort.name}</span> cohort</span>
              </h1>
              <div className="flex flex-wrap items-center gap-3 mt-3">
                <span className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-medium border ${cohortStatusStyle.bg} ${cohortStatusStyle.text}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${cohortStatusStyle.dot}`} />
                  <span className="capitalize">{cohort.status}</span>
                </span>
                <span className="flex items-center gap-2 text-sm text-gray-600">
                  {enrollMode.icon}{enrollMode.label}
                </span>
                <Link href={`/institution/programs/${cohort.program.id}`} className="flex items-center gap-2 text-sm text-gray-600 hover:text-red-600 transition-colors">
                  <BookOpen className="w-4 h-4" />{cohort.program.name}
                </Link>
              </div>
            </div>
            {canManage && (
            <Link href={`/institution/cohorts/${cohort.id}/edit`}>
              <Button variant="outline" className={secondaryBtn}>
                <Edit className="w-4 h-4 mr-2" />Edit Cohort
              </Button>
            </Link>
            )}
          </div>
        </div>
      </div>

      {/* ── Tabs ── */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <nav className="flex items-center gap-1 sm:gap-2 p-1 bg-gray-50 border border-gray-200 rounded-full w-fit max-w-full overflow-x-auto">
          {[
            { id: 'overview', label: 'Overview', icon: Settings, badge: null as number | null },
            { id: 'members', label: 'Members', icon: Users, badge: memberCounts?.all || null },
            { id: 'invite', label: 'Invite', icon: UserPlus, badge: invites.length > 0 ? invites.length : null },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 rounded-full px-3 sm:px-4 py-3 sm:py-2 text-xs font-medium whitespace-nowrap flex-shrink-0 transition-colors ${
                activeTab === tab.id ? 'bg-white text-red-600 shadow-sm ring-1 ring-gray-200' : 'text-gray-500 hover:text-gray-800'
              }`}
            >
              <tab.icon className="hidden sm:block w-4 h-4" />
              {tab.label}
              {tab.badge !== null && !(tab.id === 'members' && pendingCount > 0) && (
                <span className={`text-xs px-2 py-1 rounded-full font-medium ${
                  activeTab === tab.id ? 'bg-red-50 text-red-600' : 'bg-white/70 text-gray-500'
                }`}>{tab.badge}</span>
              )}
              {tab.id === 'members' && pendingCount > 0 && (
                <span className="bg-red-100 text-red-700 text-xs px-2 py-1 rounded-full font-medium">
                  {pendingCount} pending
                </span>
              )}
            </button>
          ))}
        </nav>
      </div>

      {/* ── Body ── */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {progressMissing && (
          <p role="alert" className="mb-6 text-sm text-gray-600">{PROGRESS_MISSING}</p>
        )}
        {decisionFailed && (
          <div role="alert" className="mb-6 flex flex-wrap items-center justify-between gap-3 bg-red-50 border border-gray-200 rounded-xl p-4">
            <p className="text-sm text-red-700">{decisionFailed.message}</p>
            <Button variant="outline" onClick={decisionFailed.again} disabled={deciding.length > 0} className={`h-11 ${secondaryBtn}`}>Try again</Button>
          </div>
        )}

        {/* ── Overview Tab ── */}
        {activeTab === 'overview' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              {cohort.status === 'active' && <TodaysLesson cohortId={cohort.id} />}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                {[
                  { icon: Users, value: memberCounts?.all ?? '—', label: 'Members' },
                  { icon: Hash, value: cohort.seat_limit || '∞', label: 'Seat Limit' },
                  { icon: CheckCircle, value: cohort.stats?.cannot_finish ? '—' : cohort.stats?.completed_count ?? '—', label: 'Completed' },
                  { icon: Target, value: typeof cohort.stats?.average_progress === 'number' ? `${Math.round(cohort.stats.average_progress)}%` : '—', label: 'Avg Progress' },
                ].map((stat, i) => (
                  <div key={i} className="bg-white rounded-xl border border-gray-200 p-4">
                    <div className="w-10 h-10 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center mb-3">
                      <stat.icon className="w-5 h-5 text-red-500" />
                    </div>
                    <div className="text-2xl font-medium tracking-tight text-gray-900">{stat.value}</div>
                    <div className="text-sm text-gray-500">{stat.label}</div>
                  </div>
                ))}
              </div>
              {cohort.stats?.cannot_finish && (
                <p className="text-sm text-gray-600">This program has no required course with lessons in it yet, so nobody can complete it.</p>
              )}
              <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
                <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
                <h3 className="font-medium text-gray-900 mb-4 flex items-center gap-2">
                  <Calendar className="w-5 h-5 text-red-500" />Schedule
                </h3>
                <div className="flex items-center gap-8">
                  <div>
                    <div className="text-sm text-gray-500 mb-1">Start Date</div>
                    <div className="font-medium text-gray-900">{formatDate(cohort.start_date)}</div>
                  </div>
                  <div className="w-px h-10 bg-red-100" />
                  <div>
                    <div className="text-sm text-gray-500 mb-1">End Date</div>
                    <div className="font-medium text-gray-900">{formatDate(cohort.end_date)}</div>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-6">
              {pendingCount > 0 && (
                <div className="bg-white rounded-xl border border-gray-200 p-6">
                  <h3 className="font-medium text-gray-900 mb-3 flex items-center gap-2">
                    <ClipboardCheck className="w-5 h-5 text-red-500" />
                    Pending Approvals
                    <span className="bg-red-100 text-red-700 text-xs px-2 py-1 rounded-full font-medium">{pendingCount}</span>
                  </h3>
                  <div className="space-y-3">
                    {!holdsEveryone && pendingFailed ? (
                      <div role="alert" className="text-sm text-gray-500">
                        <p className="mb-3">The people waiting could not be loaded.</p>
                        <Button variant="outline" size="sm" onClick={() => setPendingTry((n) => n + 1)} className={secondaryBtn}>Try again</Button>
                      </div>
                    ) : !pendingMembers ? (
                      <SabiLoader text="Loading..." size="sm" />
                    ) : pendingMembers.map((member) => (
                      <div key={member.id} className="py-2 space-y-2">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-8 h-8 bg-red-100 rounded-full flex items-center justify-center flex-shrink-0">
                            <span className="text-red-600 text-xs font-medium">{member.user.full_name?.charAt(0) || 'U'}</span>
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-gray-900 truncate">{member.user.full_name || 'Unknown'}</div>
                            <div className="text-xs text-gray-500 truncate">{displaySignInName(member.user.email)}</div>
                          </div>
                        </div>
                        {decideButtons(member)}
                      </div>
                    ))}
                    {pendingCount > 5 && (
                      <button onClick={() => { setActiveTab('members'); setMemberSearch(''); showStatus('pending_approval') }} className="text-sm text-red-600 hover:text-red-700 font-medium">
                        View all {pendingCount} pending
                      </button>
                    )}
                  </div>
                </div>
              )}
              {cohort.enrollment_mode === 'access_code' && cohort.access_code && (
                <div className="bg-white rounded-xl border border-gray-200 p-6">
                  <h3 className="font-medium text-gray-900 mb-4 flex items-center gap-2">
                    <Key className="w-5 h-5 text-red-500" />Access Code
                  </h3>
                  <div className="bg-gray-50 rounded-xl p-4 flex items-center justify-between border border-gray-200">
                    <code className="text-lg font-mono font-medium text-gray-900">{cohort.access_code}</code>
                    <Button variant="ghost" size="sm" onClick={copyAccessCode} className="rounded-full hover:bg-red-50"><Copy className="w-4 h-4" /></Button>
                  </div>
                  <p className="text-sm text-gray-500 mt-2">Share this code with learners to let them join</p>
                </div>
              )}
              {canManage && <ClassFacilitators cohortId={cohortId} />}
              <div className="bg-white rounded-xl border border-gray-200 p-6">
                <h3 className="font-medium text-gray-900 mb-4 flex items-center gap-2">
                  <UserPlus className="w-5 h-5 text-red-500" />Quick Invite
                </h3>
                <form onSubmit={handleInvite} className="space-y-3">
                  {inviteError && (
                    <div className="text-sm text-red-600 flex items-center gap-2 bg-red-50 border border-gray-200 p-2 rounded-xl">
                      <AlertCircle className="w-4 h-4 flex-shrink-0" />{inviteError}
                    </div>
                  )}
                  {inviteSuccess && (
                    <div className="text-sm text-green-600 flex items-center gap-2 bg-green-50 border border-green-100 p-2 rounded-xl">
                      <CheckCircle className="w-4 h-4 flex-shrink-0" />{inviteSuccess}
                    </div>
                  )}
                  <Input type="email" placeholder="Email address" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} required className="rounded-xl bg-white/70 border-gray-200 placeholder:text-gray-400 focus:border-red-400 focus:ring-red-400" />
                  <Button type="submit" disabled={inviting || !inviteEmail} className={`w-full ${primaryBtn}`}>
                    {inviting ? <Loader2 className="w-4 h-4 animate-spin" /> : <><Mail className="w-4 h-4 mr-2" />Send Invite</>}
                  </Button>
                </form>
              </div>
            </div>
          </div>
        )}

        {/* ── Members Tab ── */}
        {activeTab === 'members' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row gap-4 justify-between">
              <div className="flex flex-col sm:flex-row gap-3 flex-1">
                <div className="relative flex-1 max-w-md">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                  <Input placeholder="Search members..." value={memberSearch} onChange={(e) => setMemberSearch(e.target.value)} className="pl-10 rounded-xl bg-white/70 border-gray-200 placeholder:text-gray-400 focus:border-red-400 focus:ring-red-400" />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {statusFilterOptions.map((opt) => {
                    const count = memberCounts?.[opt.value] ?? 0
                    if (count === 0 && opt.value !== 'all') return null
                    return (
                      <button key={opt.value} onClick={() => showStatus(opt.value)}
                        className={`px-3 py-2 rounded-full text-xs font-medium transition-colors ${statusFilter === opt.value ? 'bg-white text-red-600 shadow-sm ring-1 ring-gray-200 border border-transparent' : 'bg-gray-50 text-gray-500 border border-gray-200 hover:text-gray-800'}`}
                      >
                        {opt.label}<span className="ml-1 opacity-70">{count}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {filteredMembers.length > 0 && (
                  <Button variant="outline" onClick={handleExportCSV} disabled={exporting || memberListState !== 'ready' || memberSearch.trim() !== searchedFor} className={secondaryBtn}>
                    {exporting ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Download className="w-4 h-4 mr-2" />}Export CSV
                  </Button>
                )}
                <Button onClick={() => setActiveTab('invite')} className={primaryBtn}>
                  <UserPlus className="w-4 h-4 mr-2" />Invite Members
                </Button>
              </div>
            </div>
            {memberListState === 'failed' ? (
              <div role="alert" className="bg-white rounded-xl border border-gray-200 p-12 text-center">
                <p className="text-gray-500 mb-4">The members could not be loaded.</p>
                <Button variant="outline" size="sm" onClick={fetchMembers} className={secondaryBtn}>Try again</Button>
              </div>
            ) : !memberList ? (
              <SabiLoader text="Loading members..." size="sm" />
            ) : filteredMembers.length === 0 ? (
              <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-12 text-center">
                <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
                <div className="w-16 h-16 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center mx-auto mb-4"><Users className="w-8 h-8 text-red-500" /></div>
                <h3 className="text-lg font-medium text-gray-900 mb-2">{searchedFor ? 'Nobody matches this search' : statusFilter !== 'all' ? `No ${statusFilter.replace('_', ' ')} members` : 'No members yet'}</h3>
                <p className="text-gray-500 mb-4">{searchedFor ? 'Try another name or email address' : statusFilter !== 'all' ? 'Try a different filter or invite new members' : 'Invite learners to join this cohort'}</p>
                {statusFilter !== 'all' && <Button variant="outline" size="sm" onClick={() => showStatus('all')} className={secondaryBtn}>Show all members</Button>}
              </div>
            ) : (
              <div ref={memberTableRef} aria-busy={memberListState === 'loading'} className={`relative bg-white rounded-xl border border-gray-200 overflow-hidden scroll-mt-24 ${memberListState === 'loading' ? 'opacity-60' : ''}`}>
                <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="border-b border-gray-200">
                      <tr>
                        <th className="text-left px-4 sm:px-6 py-3 text-xs font-medium text-gray-600 uppercase tracking-wider">Member</th>
                        <th className="text-left px-4 sm:px-6 py-3 text-xs font-medium text-gray-600 uppercase tracking-wider">Status</th>
                        <th className="text-left px-4 sm:px-6 py-3 text-xs font-medium text-gray-600 uppercase tracking-wider">Progress</th>
                        <th className="text-left px-4 sm:px-6 py-3 text-xs font-medium text-gray-600 uppercase tracking-wider">Date</th>
                        <th className="text-right px-4 sm:px-6 py-3 text-xs font-medium text-gray-600 uppercase tracking-wider">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredMembers.map((member) => {
                        const mStyle = getMemberStatusStyle(member.status)
                        const isLoading = deciding.includes(member.id)
                        const displayDate = member.joined_at || member.invited_at || member.applied_at
                        return (
                          <tr key={member.id} className="border-b border-gray-200 hover:bg-gray-50">
                            <td className="px-4 sm:px-6 py-4">
                              <div className="flex items-center gap-3">
                                <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center overflow-hidden flex-shrink-0">
                                  {member.user.avatar_url ? <img src={member.user.avatar_url} alt={member.user.full_name} className="w-10 h-10 rounded-full object-cover" /> : <span className="text-red-600 font-medium">{member.user.full_name?.charAt(0) || 'U'}</span>}
                                </div>
                                <div className="min-w-0">
                                  <div className="font-medium text-gray-900 truncate">{member.user.full_name || 'Unknown'}</div>
                                  <div className="text-sm text-gray-500 truncate">{displaySignInName(member.user.email)}</div>
                                </div>
                              </div>
                              {member.status === 'pending_approval' && <div className="sm:hidden mt-3">{decideButtons(member)}</div>}
                            </td>
                            <td className="px-6 py-4">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className={`inline-flex items-center gap-2 px-2 py-1 rounded-full text-xs font-medium border ${mStyle.bg} ${mStyle.text}`}>
                                  <span className={`w-1.5 h-1.5 rounded-full ${mStyle.dot}`} />
                                  <span className="capitalize">{member.status.replace('_', ' ')}</span>
                                </span>
                                {isAtRisk(member) && (
                                  <span
                                    title="No learning activity in 14+ days"
                                    className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-amber-50 border border-amber-100 text-amber-700"
                                  >
                                    at risk
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-6 py-4">
                              {isPlace(member) && member.progress_pct !== null ? (
                                <div className="flex items-center gap-2">
                                  <div className="w-24 h-2 bg-red-50 rounded-full overflow-hidden">
                                    <div className={`h-full rounded-full transition-all ${member.progress_pct >= 100 ? 'bg-green-500' : 'bg-red-600'}`} style={{ width: `${member.progress_pct}%` }} />
                                  </div>
                                  <span className="text-sm text-gray-600">{member.progress_pct}%</span>
                                </div>
                              ) : <span className="text-sm text-gray-400">-</span>}
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-500">{displayDate ? new Date(displayDate).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '-'}</td>
                            <td className="px-6 py-4 text-right">
                              {member.status === 'pending_approval' ? (
                                <div className="hidden sm:flex justify-end">{decideButtons(member)}</div>
                              ) : ['active', 'invited'].includes(member.status) && (
                                <div className="inline-flex items-center gap-2">
                                  {isAtRisk(member) && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleNudge(member.id)}
                                      disabled={nudging === member.id}
                                      className="h-8 gap-1 text-xs font-medium rounded-full text-amber-700 border-amber-200 bg-white/70 hover:bg-amber-50 shadow-sm cursor-pointer"
                                    >
                                      {nudging === member.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BellRing className="w-3.5 h-3.5" />}
                                      Nudge
                                    </Button>
                                  )}
                                <div className="relative inline-block">
                                  <Button variant="ghost" size="sm" onClick={() => setOpenMemberMenu(openMemberMenu === member.id ? null : member.id)} disabled={isLoading} className="rounded-full hover:bg-red-50">
                                    {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <MoreVertical className="w-4 h-4" />}
                                  </Button>
                                  {openMemberMenu === member.id && (
                                    <div className="absolute right-0 mt-2 w-48 bg-white rounded-xl border border-gray-200 py-1 z-10">
                                      <button onClick={() => handleRemoveMember(member.id)} className="flex items-center gap-2 px-4 py-2 text-sm text-red-600 hover:bg-red-50 w-full text-left">
                                        <Trash2 className="w-4 h-4" />Remove Member
                                      </button>
                                    </div>
                                  )}
                                </div>
                                </div>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                {memberList.pagination.total_pages > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
                    <p role="status" className="text-sm text-gray-500">{showingRange(memberList.pagination)}</p>
                    <div className="flex items-center gap-2">
                      <Button variant="outline" size="sm" onClick={() => showMemberPage(memberPage - 1)} disabled={memberListState === 'loading' || memberPage <= 1} className={secondaryBtn}>Previous</Button>
                      <Button variant="outline" size="sm" onClick={() => showMemberPage(memberPage + 1)} disabled={memberListState === 'loading' || memberPage >= memberList.pagination.total_pages} className={secondaryBtn}>Next</Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ── Confirm Dialog ── */}
        <ConfirmDialog isOpen={confirmDialog.isOpen} onClose={closeConfirm} title={confirmDialog.title} message={confirmDialog.message} type="confirm"
          actions={[
            { label: 'Cancel', onClick: closeConfirm, variant: 'secondary' },
            { label: 'Confirm', onClick: confirmDialog.onConfirm, variant: 'danger' },
          ]}
        />

        {/* ── Invite Learners Tab ── */}
        {activeTab === 'invite' && (
          <div className="space-y-6">
            <div className="relative overflow-hidden bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 bg-red-600 rounded-xl flex items-center justify-center flex-shrink-0">
                  <UserPlus className="w-5 h-5 text-white" />
                </div>
                <div className="flex-1 min-w-0">
                  <h2 className="font-medium tracking-tight text-gray-900">Invite <span className="font-serif italic text-red-600">learners</span></h2>
                  <p className="text-sm text-gray-600 mt-1 flex items-start gap-2">
                    <Info className="w-3.5 h-3.5 mt-1 flex-shrink-0 text-gray-400" />
                    <span>{enrollmentModeExplainer[cohort.enrollment_mode] || enrollmentModeExplainer.invite_only}</span>
                  </p>
                </div>
              </div>
            </div>

            {cohort.status === 'archived' && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-1" />
                <div className="text-sm text-amber-800">This cohort is archived. You cannot invite new members.</div>
              </div>
            )}

            <div className="relative bg-white rounded-xl border border-gray-200 overflow-hidden">
              <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
              {/* ── Sub-tab switcher (Link / QR / CSV) ── */}
              <div className="px-5 pt-5 sm:px-6">
                <div className="flex flex-wrap items-center gap-2 p-1 bg-gray-50 border border-gray-200 rounded-xl sm:rounded-full w-fit">
                  {[
                    { id: 'link' as const, icon: Link2, label: 'Share Link' },
                    { id: 'qr' as const, icon: QrCode, label: 'QR Code' },
                    { id: 'csv' as const, icon: FileSpreadsheet, label: 'CSV Upload' },
                    ...(cohort.status === 'archived' ? [] : [{ id: 'class' as const, icon: Users, label: 'Class List (no email)' }]),
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      onClick={() => setInviteTab(tab.id)}
                      className={`flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium transition-colors ${
                        inviteTab === tab.id
                          ? 'bg-white text-red-600 shadow-sm ring-1 ring-gray-200'
                          : 'text-gray-500 hover:text-gray-800'
                      }`}
                    >
                      <tab.icon className="w-4 h-4" />
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {invitesFailed && !invitesLoading && (inviteTab === 'link' || inviteTab === 'qr') && (
                <div role="alert" className="flex flex-wrap items-center gap-3 px-5 pt-5 sm:px-6 text-sm text-gray-600">
                  <span>The invite links could not be loaded{invites.length > 0 ? '. These may be out of date.' : '.'}</span>
                  <Button variant="outline" size="sm" onClick={fetchInvites} className={secondaryBtn}>Try again</Button>
                </div>
              )}

              {/* ── LINK SUB-TAB ── */}
              {inviteTab === 'link' && (
                <div className="p-5 sm:p-6 space-y-5">
                  {canManage && (
                  <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
                    <div>
                      <h3 className="text-sm font-medium text-gray-900">Generate a new invite link</h3>
                      <p className="text-xs text-gray-500 mt-1">Links can be revoked anytime. Default: no expiry, unlimited uses.</p>
                    </div>
                    <Button onClick={handleGenerateInvite} disabled={generating || cohort.status === 'archived'} className={`flex-shrink-0 ${primaryBtn}`}>
                      {generating ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Generating...</> : <><Zap className="w-4 h-4 mr-2" />Generate Link</>}
                    </Button>
                  </div>
                  )}
                  {generateError && (
                    <div className="text-sm text-red-700 bg-red-50 border border-gray-200 rounded-xl p-3 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 flex-shrink-0 mt-1" /><span>{generateError}</span>
                    </div>
                  )}
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-medium text-gray-900">Active invite links</h3>
                      {invites.length > 0 && <span className="text-xs text-gray-500">{invites.length} active</span>}
                    </div>
                    {invitesLoading ? (
                      <SabiLoader text="Loading invites..." size="sm" />
                    ) : invites.length === 0 && invitesFailed ? null : invites.length === 0 ? (
                      <div className="bg-gray-50 border border-dashed border-gray-200 rounded-xl p-8 text-center">
                        <Link2 className="w-8 h-8 text-red-300 mx-auto mb-2" />
                        <p className="text-sm text-gray-600 font-medium">No active invite links yet</p>
                        <p className="text-xs text-gray-500 mt-1">Click <span className="font-medium">Generate Link</span> above to create your first one.</p>
                      </div>
                    ) : (
                      <div className="border border-gray-200 rounded-xl divide-y divide-gray-200">
                        {invites.map((inv) => {
                          const isCopied = copiedInviteId === inv.id
                          const isRevoking = revokingId === inv.id
                          const usesLabel = inv.max_uses === null ? `${inv.use_count} uses` : `${inv.use_count} / ${inv.max_uses} uses`
                          return (
                            <div key={inv.id} className="p-4 hover:bg-gray-50 transition-colors">
                              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2 mb-2">
                                    <code className="text-xs font-mono bg-red-50 border border-gray-200 px-2 py-1 rounded text-gray-700">...{inv.token.slice(-8)}</code>
                                    {inv.is_usable ? (
                                      <span className="inline-flex items-center gap-1 text-xs font-medium text-green-700 bg-green-50 border border-green-100 rounded-full px-2 py-1"><span className="w-1.5 h-1.5 rounded-full bg-green-400" />Active</span>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 text-xs font-medium text-gray-600 bg-gray-50 border border-gray-200 rounded-full px-2 py-1"><span className="w-1.5 h-1.5 rounded-full bg-gray-400" />Exhausted</span>
                                    )}
                                  </div>
                                  <div className="text-xs text-gray-500 flex flex-wrap items-center gap-x-3 gap-y-1">
                                    <span>{formatInviteExpiry(inv.expires_at)}</span><span>&#183;</span><span>{usesLabel}</span><span>&#183;</span>
                                    <span>Created {new Date(inv.created_at).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}</span>
                                  </div>
                                  <div className="mt-2"><code className="text-xs text-gray-600 break-all">{inv.join_url}</code></div>
                                </div>
                                <div className="flex items-center gap-2 flex-shrink-0">
                                  <Button size="sm" variant="outline" onClick={() => handleCopyInvite(inv)} className={`h-8 text-xs ${secondaryBtn}`}>
                                    {isCopied ? <><CheckCircle className="w-3.5 h-3.5 mr-2 text-green-600" />Copied</> : <><Copy className="w-3.5 h-3.5 mr-2" />Copy</>}
                                  </Button>
                                  {canManage && (
                                  <Button size="sm" variant="outline" onClick={() => handleRevokeInvite(inv.id)} disabled={isRevoking} className="h-8 text-xs font-medium rounded-full text-red-700 border-gray-200 bg-white hover:bg-red-50 shadow-sm">
                                    {isRevoking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <><Trash2 className="w-3.5 h-3.5 mr-2" />Revoke</>}
                                  </Button>
                                  )}
                                </div>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* ── QR SUB-TAB ── */}
              {inviteTab === 'qr' && (
                <div className="p-5 sm:p-6">
                  {invitesLoading ? (
                    <SabiLoader text="Loading invites..." size="sm" />
                  ) : invites.length === 0 && invitesFailed ? null : invites.length === 0 ? (
                    <div className="bg-gray-50 border border-dashed border-gray-200 rounded-xl p-10 text-center">
                      <QrCode className="w-10 h-10 text-red-300 mx-auto mb-3" />
                      <p className="text-sm text-gray-600 font-medium">No invite link to display</p>
                      <p className="text-xs text-gray-500 mt-1 mb-4">Generate a link first, then come back here for the QR code.</p>
                      <Button onClick={() => setInviteTab('link')} variant="outline" size="sm" className={secondaryBtn}><Link2 className="w-4 h-4 mr-2" />Go to Share Link</Button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
                      <div className="space-y-4 order-2 md:order-1">
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-2">Invite link</label>
                          <select value={selectedQrInviteId || ''} onChange={(e) => setSelectedQrInviteId(e.target.value)} className="w-full rounded-xl border border-gray-200 bg-white/70 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-400 focus:border-red-400">
                            {invites.map((inv) => <option key={inv.id} value={inv.id}>...{inv.token.slice(-8)} &nbsp;&#183;&nbsp; {formatInviteExpiry(inv.expires_at)}</option>)}
                          </select>
                        </div>
                        {(() => {
                          const selected = invites.find((inv) => inv.id === selectedQrInviteId) || invites[0]
                          if (!selected) return null
                          const usesLabel = selected.max_uses === null ? `${selected.use_count} uses (unlimited)` : `${selected.use_count} of ${selected.max_uses} uses`
                          return (
                            <>
                              <div className="bg-gray-50 rounded-xl p-3 text-sm space-y-2 border border-gray-200">
                                <div className="flex justify-between"><span className="text-gray-500">Expiry</span><span className="text-gray-900 font-medium">{formatInviteExpiry(selected.expires_at)}</span></div>
                                <div className="flex justify-between"><span className="text-gray-500">Uses</span><span className="text-gray-900 font-medium">{usesLabel}</span></div>
                                <div className="flex justify-between"><span className="text-gray-500">Status</span><span className={`font-medium ${selected.is_usable ? 'text-green-700' : 'text-gray-600'}`}>{selected.is_usable ? 'Active' : 'Exhausted'}</span></div>
                              </div>
                              <div>
                                <label className="block text-sm font-medium text-gray-700 mb-2">Direct URL</label>
                                <div className="flex items-center gap-2">
                                  <code className="flex-1 text-xs bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-gray-700 break-all">{selected.join_url}</code>
                                  <Button size="sm" variant="outline" onClick={() => handleCopyInvite(selected)} className={`h-9 flex-shrink-0 ${secondaryBtn}`}>
                                    {copiedInviteId === selected.id ? <CheckCircle className="w-4 h-4 text-green-600" /> : <Copy className="w-4 h-4" />}
                                  </Button>
                                </div>
                              </div>
                            </>
                          )
                        })()}
                      </div>
                      <div className="order-1 md:order-2 flex flex-col items-center">
                        {(() => {
                          const selected = invites.find((inv) => inv.id === selectedQrInviteId) || invites[0]
                          if (!selected) return null
                          return (
                            <QrStudio
                              value={selected.join_url}
                              fileName={`cohort-invite-${selected.id.slice(0, 8)}`}
                              labelText="Scan to join"
                              title={`QR code for the invite link to ${cohort?.name || 'this cohort'}`}
                            />
                          )
                        })()}
                        <p className="text-xs text-gray-500 mt-3 text-center">Scan with a phone camera to open the join page. Print it, or drop it into slides.</p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ── CLASS LIST SUB-TAB: pupils without an email address ── */}
              {inviteTab === 'class' && cohort.status !== 'archived' && user && (
                <ClassListPanel
                  cohortId={cohortId}
                  userId={user.id}
                  cohortName={cohort.name}
                  onChanged={() => {
                    void fetchCohort()
                    void fetchMembers()
                  }}
                />
              )}

              {/* ── CSV UPLOAD SUB-TAB ── */}
              {inviteTab === 'csv' && (
                <div className="p-5 sm:p-6 space-y-5">
                  {/* Upload area */}
                  {csvEmails.length === 0 && !bulkResults && (
                    <div>
                      <div
                        onClick={() => csvInputRef.current?.click()}
                        className="border-2 border-dashed border-gray-200 rounded-xl p-10 text-center cursor-pointer hover:border-red-300 hover:bg-gray-50 transition-colors"
                      >
                        <Upload className="w-10 h-10 text-red-300 mx-auto mb-3" />
                        <p className="text-sm font-medium text-gray-700 mb-1">Upload a CSV file with email addresses</p>
                        <p className="text-xs text-gray-500">One email per row, or a column with emails. Max 200 emails, 1MB file size.</p>
                        <p className="text-xs text-gray-400 mt-2">Accepts .csv and .txt files</p>
                      </div>
                      <input
                        ref={csvInputRef}
                        type="file"
                        accept=".csv,.txt"
                        onChange={handleCSVFileSelect}
                        className="hidden"
                      />
                    </div>
                  )}

                  {csvError && (
                    <div className="bg-red-50 border border-gray-200 rounded-xl p-3 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-1" />
                      <p className="text-sm text-red-700">{csvError}</p>
                    </div>
                  )}

                  {/* Preview */}
                  {csvEmails.length > 0 && !bulkResults && (
                    <div>
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                          <FileSpreadsheet className="w-4 h-4 text-red-500" />
                          <h3 className="text-sm font-medium text-gray-900">{csvFileName}</h3>
                          <span className="text-xs font-medium text-gray-600 bg-red-50 border border-gray-200 px-2 py-1 rounded-full">{csvEmails.length} emails</span>
                        </div>
                        <Button variant="outline" size="sm" onClick={handleCSVClear} className={`h-8 text-xs ${secondaryBtn}`}>
                          <X className="w-3.5 h-3.5 mr-1" />Clear
                        </Button>
                      </div>

                      <div className="border border-gray-200 rounded-xl max-h-60 overflow-y-auto divide-y divide-gray-200">
                        {csvEmails.map((email, i) => (
                          <div key={email} className="flex items-center justify-between px-4 py-2 text-sm hover:bg-gray-50">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs text-gray-400 w-6 text-right">{i + 1}</span>
                              <Mail className="w-3.5 h-3.5 text-gray-400 flex-shrink-0" />
                              <span className="text-gray-700 truncate">{email}</span>
                            </div>
                            <button onClick={() => handleCSVRemoveEmail(email)} className="p-1 text-gray-400 hover:text-red-500 flex-shrink-0">
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>

                      <div className="flex items-center gap-3 mt-4">
                        <Button
                          onClick={handleCSVSubmit}
                          disabled={csvUploading || csvEmails.length === 0}
                          className={primaryBtn}
                        >
                          {csvUploading ? (
                            <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Inviting {csvEmails.length} learners...</>
                          ) : (
                            <><UserPlus className="w-4 h-4 mr-2" />Invite All ({csvEmails.length})</>
                          )}
                        </Button>
                        <button onClick={() => csvInputRef.current?.click()} className="text-sm text-gray-500 hover:text-gray-700">
                          Upload a different file
                        </button>
                        <input ref={csvInputRef} type="file" accept=".csv,.txt" onChange={handleCSVFileSelect} className="hidden" />
                      </div>
                    </div>
                  )}

                  {/* Results */}
                  {bulkResults && bulkSummary && (
                    <div className="space-y-4">
                      {/* Summary cards */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        {[
                          { label: 'Invited', value: bulkSummary.invited, color: 'text-green-700 bg-green-50 border-green-100' },
                          { label: 'Already members', value: bulkSummary.already_member, color: 'text-gray-600 bg-gray-50 border-gray-200' },
                          { label: 'Not found', value: bulkSummary.not_found, color: 'text-amber-700 bg-amber-50 border-amber-100' },
                          { label: 'Errors', value: bulkSummary.errors + bulkSummary.seat_limit, color: 'text-red-700 bg-red-50 border-gray-200' },
                        ].map((item) => (
                          <div key={item.label} className={`rounded-xl border p-3 text-center ${item.color}`}>
                            <div className="text-xl font-medium">{item.value}</div>
                            <div className="text-xs font-medium">{item.label}</div>
                          </div>
                        ))}
                      </div>

                      {/* Per-row results */}
                      <div className="border border-gray-200 rounded-xl max-h-60 overflow-y-auto divide-y divide-gray-200">
                        {bulkResults.map((result, i) => {
                          const style = bulkResultStatusStyle[result.status] || bulkResultStatusStyle.error
                          return (
                            <div key={i} className={`flex items-center justify-between px-4 py-2 text-sm ${style.bg}`}>
                              <div className="flex items-center gap-2 min-w-0">
                                <Mail className="w-3.5 h-3.5 text-gray-400 flex-shrink-0" />
                                <span className="text-gray-700 truncate">{result.email}</span>
                              </div>
                              <span className={`text-xs font-medium flex-shrink-0 ${style.text}`}>
                                {result.message}
                              </span>
                            </div>
                          )
                        })}
                      </div>

                      <div className="flex items-center gap-3">
                        <Button variant="outline" onClick={handleCSVClear} className={secondaryBtn}>
                          <Upload className="w-4 h-4 mr-2" />Upload Another CSV
                        </Button>
                        <Button variant="outline" onClick={() => setActiveTab('members')} className={secondaryBtn}>
                          <Users className="w-4 h-4 mr-2" />View Members
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
export default function CohortDetailPage() {
  return (
    <Suspense
      fallback={
        <SabiPageLoader text="Loading cohort..." />
      }
    >
      <CohortDetailPageContent />
    </Suspense>
  )
}
