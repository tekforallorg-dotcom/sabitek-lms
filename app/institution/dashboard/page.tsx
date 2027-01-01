'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useAuth } from '@/hooks/useAuth'
import TeamMemberActions from '@/components/institution/TeamMemberActions'
import { isPlatformAdmin } from '@/lib/route-access'
import { supabase } from '@/lib/supabase'
import { fetchMyMembership } from '@/lib/my-membership'
import Image from 'next/image'
import { useTerminology } from '@/hooks/useTerminology'
import {
  institutionStats,
  type InstitutionStatKey,
  type InstitutionTotals,
} from '@/lib/institutions/dashboard-stats'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toast } from '@/components/ui/toast'
import OnboardingChecklist from '@/components/onboarding/OnboardingChecklist'
import {
  Building2,
  Users,
  BookOpen,
  Settings,
  Plus,
  Mail,
  Globe,
  MapPin,
  CheckCircle,
  Clock,
  AlertCircle,
  Layers,
  GraduationCap,
  X,
  Loader2,
  TrendingUp,
  BarChart3,
  FileText,
  Copy,
  Trash2,
  Link2,
  type LucideIcon,
} from 'lucide-react'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { answerOf, askServer } from '@/lib/ask-server'

interface Institution {
  id: string
  name: string
  slug: string
  type: string
  description: string | null
  country: string | null
  state: string | null
  status: string
  contact_email: string | null
  website: string | null
  logo_url: string | null
  created_at: string
  verified_at: string | null
  terminology_pack: Record<string, string> | null
  kpi_pack: { primary_metrics?: string[]; secondary_metrics?: string[]; chart_types?: string[] } | null
  reporting_pack: { format?: string; evidence_pack_enabled?: boolean } | null
}

interface InstitutionMember {
  id: string
  role: string
  status: string
  user: {
    id: string
    full_name: string
    email: string
    avatar_url: string | null
  }
}

interface TeamInvite {
  id: string
  role: string
  email: string | null
  status: string
  use_count: number
  max_uses: number | null
  expires_at: string | null
  created_at: string
  invite_url: string
}

const ROLE_OPTIONS = [
  { value: 'institution_admin', label: 'Institution Admin', hint: 'Runs the school: team, settings, programs and reports' },
  { value: 'program_manager', label: 'Program Manager', hint: 'Manages programs, cohorts, and learners' },
  { value: 'facilitator', label: 'Facilitator', hint: 'Runs cohorts: adds, approves and helps learners' },
  { value: 'instructor', label: 'Instructor', hint: 'Writes courses and sees learners on their own courses' },
  { value: 'viewer', label: 'Viewer', hint: 'Sees totals in the reports, no learner names' },
]

function roleLabel(role: string) {
  return ROLE_OPTIONS.find((o) => o.value === role)?.label || role.replace(/_/g, ' ')
}

const STAT_ICONS: Record<InstitutionStatKey, LucideIcon> = {
  members: Users,
  programs: Layers,
  learners: GraduationCap,
  completion: TrendingUp,
  certificates: CheckCircle,
}

/** The roles the reports API answers. Viewers never see this page. */
const canSeeFigures = (role: string | null) => role === 'institution_admin' || role === 'program_manager'

/**
 * Returns vertical-specific quick action cards.
 */
function getVerticalActions(t: ReturnType<typeof useTerminology>, teaches: boolean) {
  const actions = [
    { label: t.program_plural, href: '/institution/programs', icon: Layers },
    { label: t.cohort_plural, href: '/institution/cohorts', icon: Users },
    // The instructor's own pages: closed to an admin who does not teach.
    ...(teaches ? [{ label: t.course_plural, href: '/instructor', icon: BookOpen }] : []),
    { label: 'Course Library', href: '/institution/courses', icon: BookOpen },
    { label: 'Reports', href: '/institution/reports', icon: BarChart3 },
    { label: 'Settings', href: '/institution/settings', icon: Settings },
  ]

  return actions
}

export default function InstitutionDashboardPage() {
  const { user, userProfile, homeRoute, loading: authLoading } = useAuth()
  const router = useRouter()
  const [institution, setInstitution] = useState<Institution | null>(null)
  const [members, setMembers] = useState<InstitutionMember[]>([])
  const [membersFailed, setMembersFailed] = useState(false)
  const [userRole, setUserRole] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [totals, setTotals] = useState<InstitutionTotals | null>(null)
  const [totalsState, setTotalsState] = useState<'loading' | 'ready' | 'failed'>('loading')

  // Terminology hook — labels adapt based on institution type
  const t = useTerminology(institution)

  // Invite state (token invite API)
  const [showInviteModal, setShowInviteModal] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState('instructor')
  const [inviting, setInviting] = useState(false)
  const [inviteError, setInviteError] = useState('')
  const [inviteResult, setInviteResult] = useState<{ url: string; emailSent: boolean; email: string } | null>(null)
  const [invites, setInvites] = useState<TeamInvite[]>([])

  useEffect(() => {
    if (!authLoading && user) {
      fetchInstitutionData()
    } else if (!authLoading && !user) {
      router.push('/auth/login?redirect=/institution/dashboard')
    }
  }, [authLoading, user])

  const fetchInvites = async (institutionId: string, token: string) => {
    try {
      const res = await fetch(`/api/institutions/${institutionId}/invites`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (res.ok) {
        const json = await res.json()
        const payload = json.data || json
        setInvites(payload.invites || [])
      }
    } catch {
      // Non-critical: pending invites list is optional
    }
  }

  const fetchTotals = async (institutionId: string, token: string) => {
    setTotalsState('loading')
    try {
      const res = await fetch(`/api/institutions/${institutionId}/reports?only=totals`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!res.ok) throw new Error('Failed to load figures')
      const json = await res.json()
      const payload = json.data || json
      if (!payload.totals) throw new Error('Failed to load figures')
      setTotals(payload.totals)
      setTotalsState('ready')
    } catch {
      setTotals(null)
      setTotalsState('failed')
    }
  }

  // `again`: somebody pressed Try again, so nothing that is on hand will do.
  const fetchInstitutionData = async (again = false) => {
    try {
      setLoading(true)
      setFailed(false)

      const { data: { session }, error: noSession } = await supabase.auth.getSession()
      if (!session) {
        // A session that could not be renewed on a bad connection is still there.
        if (noSession) setFailed(true)
        else router.push('/auth/login')
        return
      }

      const answer = await answerOf<InstitutionMember & { institution_id: string; institution: Institution }>(() =>
        fetchMyMembership(session.access_token, { fresh: again })
      )
      // "not-found": the server said so, and the page below says it too.
      if (answer.kind !== 'ok') {
        setFailed(answer.kind === 'failed')
        return
      }
      const membership = answer.data

      // Viewers are read-only stakeholders (board, funders): send them
      // straight to Reports, they never see the management dashboard.
      if (membership.role === 'viewer') {
        router.replace('/institution/reports')
        return
      }

      setInstitution(membership.institution as Institution)
      setUserRole(membership.role)

      // The figures have their own loading state, so the page does not wait.
      if (membership.institution?.status === 'approved' && canSeeFigures(membership.role)) {
        fetchTotals(membership.institution_id, session.access_token)
      }

      // The team list and the pending invites do not depend on each other:
      // ask for both at once instead of one after the other.
      const loadMembers = async () => {
        if (membership.role !== 'institution_admin' && membership.role !== 'program_manager') return
        const team = await askServer<{ members?: InstitutionMember[] }>(
          `/api/institutions/${membership.institution_id}/members`
        )
        setMembersFailed(team.kind !== 'ok')
        if (team.kind === 'ok') setMembers(team.data.members || [])
      }
      const loadInvites = async () => {
        if (membership.role !== 'institution_admin') return
        await fetchInvites(membership.institution_id, session.access_token)
      }
      // The page does not wait for the invites: they are a list further down.
      loadInvites()
      await loadMembers()
    } catch (err) {
      console.error('Error fetching institution:', err)
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!institution) return

    setInviting(true)
    setInviteError('')

    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) return

      const email = inviteEmail.trim()

      const res = await fetch(`/api/institutions/${institution.id}/invites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ role: inviteRole, email }),
      })

      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(json.error || 'Failed to create invite')
      }

      const payload = json.data || json
      const invite: TeamInvite | undefined = payload.invite
      const emailSent = !!payload.email_sent

      setInviteResult({ url: invite?.invite_url || '', emailSent, email })
      if (invite) {
        setInvites((prev) => [invite, ...prev.filter((i) => i.id !== invite.id)])
      }
      if (emailSent && email) {
        toast.success(`Invite emailed to ${email}`)
      } else {
        toast.success('Invite link created')
      }
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'Failed to create invite')
    } finally {
      setInviting(false)
    }
  }

  const copyInviteLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      toast.success('Link copied')
    } catch {
      toast.error('Could not copy link')
    }
  }

  const handleRevokeInvite = async (inviteId: string) => {
    if (!institution) return
    const previous = invites
    setInvites((cur) => cur.filter((i) => i.id !== inviteId))

    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Not signed in')

      const res = await fetch(`/api/institutions/${institution.id}/invites/${inviteId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${session.access_token}` },
      })
      if (!res.ok) throw new Error('Failed to revoke invite')
      toast.success('Invite revoked')
    } catch {
      setInvites(previous)
      toast.error('Failed to revoke invite')
    }
  }

  const openInviteModal = () => {
    setShowInviteModal(true)
    setInviteError('')
    setInviteResult(null)
    setInviteEmail('')
    setInviteRole('instructor')
  }

  if (authLoading || loading) {
    return <SabiPageLoader text="Loading dashboard..." />
  }

  if (failed) {
    return <ConnectionProblem title="We could not open your dashboard." onRetry={() => fetchInstitutionData(true)} />
  }

  if (!institution) {
    return (
      <div className="min-h-screen bg-gray-50">
        <div className="bg-white border-b border-gray-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3">
            <div className="flex items-center gap-2 text-sm">
              <Building2 className="w-4 h-4 text-red-500" />
              <span className="font-medium text-gray-900">Institution</span>
            </div>
          </div>
        </div>
        <div className="flex items-center justify-center min-h-[60vh] p-4">
          <div className="text-center max-w-md">
            <div className="w-16 h-16 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center mx-auto mb-4">
              <AlertCircle className="w-8 h-8 text-red-500" />
            </div>
            <h2 className="text-xl font-medium tracking-tight text-gray-900 mb-2">
              No institution <span className="font-serif italic text-red-600">found</span>
            </h2>
            <p className="text-gray-600 mb-6">You are not a member of any institution yet.</p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <Link href="/institution/apply">
                <Button className="relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all">
                  <Plus className="w-4 h-4 mr-2" />
                  Apply for Institution
                </Button>
              </Link>
              <Link href="/dashboard">
                <Button variant="outline" className="bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm">
                  Go to Dashboard
                </Button>
              </Link>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const statusBadge = {
    pending: { color: 'bg-red-50 text-red-600 border border-gray-200', icon: Clock, label: 'Pending Approval' },
    approved: { color: 'bg-green-50 text-green-700 border border-green-100', icon: CheckCircle, label: 'Approved' },
    rejected: { color: 'bg-red-50 text-red-600 border border-gray-200', icon: AlertCircle, label: 'Rejected' },
    suspended: { color: 'bg-gray-50 text-gray-500 border border-gray-100', icon: AlertCircle, label: 'Suspended' },
  }[institution.status] || { color: 'bg-gray-50 text-gray-500 border border-gray-100', icon: Clock, label: institution.status }

  const StatusIcon = statusBadge.icon
  // Facilitators and instructors have nothing in the main column: no column.
  const hasMainColumn = institution.status === 'approved' && canSeeFigures(userRole)
  const stats = institutionStats(institution.type, totals, t).map((stat) => ({ ...stat, icon: STAT_ICONS[stat.key] }))
  const quickActions = getVerticalActions(
    t,
    // As the header and the instructor area's guard have it.
    userProfile?.role === 'instructor' || isPlatformAdmin(userProfile) || homeRoute === '/instructor'
  )
  const activeInvites = invites.filter((i) => i.status === 'ACTIVE')

  const nameWords = institution.name.trim().split(/\s+/)
  const nameHead = nameWords.slice(0, -1).join(' ')
  const nameTail = nameWords[nameWords.length - 1]

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header / hero */}
      <div className="relative overflow-hidden border-b border-gray-200">
        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-9">
          <div className="flex flex-col sm:flex-row sm:items-start gap-6">
            <div className="relative w-20 h-20 bg-white rounded-xl border border-gray-200 flex items-center justify-center flex-shrink-0 overflow-hidden">
              {institution.logo_url ? (
                <Image src={institution.logo_url} alt={institution.name} fill sizes="80px" className="object-cover rounded-xl" />
              ) : (
                <Building2 className="w-10 h-10 text-red-500" />
              )}
            </div>
            <div className="flex-1">
              <p className="text-xs font-medium uppercase tracking-[0.2em] text-red-600 mb-2">
                {t.dashboard_title}
              </p>
              <div className="flex flex-wrap items-center gap-3 mb-2">
                <h1 className="text-2xl sm:text-3xl font-medium tracking-tight text-gray-900">
                  {nameHead && <>{nameHead}{' '}</>}
                  <span className="font-serif italic text-red-600">{nameTail}</span>
                </h1>
                <span className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-medium ${statusBadge.color}`}>
                  <StatusIcon className="w-3.5 h-3.5" />
                  {statusBadge.label}
                </span>
              </div>
              <p className="text-gray-600 capitalize mb-3">{institution.type.replace('_', ' ')}</p>
              <div className="flex flex-wrap gap-4 text-sm text-gray-600">
                {institution.state && (
                  <span className="flex items-center gap-2">
                    <MapPin className="w-4 h-4 text-red-500" />
                    {institution.state}, {institution.country}
                  </span>
                )}
                {institution.contact_email && (
                  <span className="flex items-center gap-2">
                    <Mail className="w-4 h-4 text-red-500" />
                    {institution.contact_email}
                  </span>
                )}
                {institution.website && (
                  <a href={institution.website} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-red-600 hover:underline">
                    <Globe className="w-4 h-4" />
                    Website
                  </a>
                )}
              </div>
            </div>
            {userRole === 'institution_admin' && (
              <Link href="/institution/settings">
                <Button variant="outline" className="bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm">
                  <Settings className="w-4 h-4 mr-2" />
                  Settings
                </Button>
              </Link>
            )}
          </div>

          {/* Quick actions as slim pills inside the hero, not card boxes */}
          {institution.status === 'approved' && (
            <div className="flex flex-wrap gap-3 mt-7">
              {quickActions.map((action) => (
                <Link
                  key={action.label}
                  href={action.href}
                  className="group inline-flex items-center gap-2 pl-3 pr-4 py-2 bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm text-sm font-medium text-gray-800 transition-all"
                >
                  <span className="w-7 h-7 bg-red-50 border border-gray-200 rounded-full flex items-center justify-center transition-transform">
                    <action.icon className="w-3.5 h-3.5 text-red-500" />
                  </span>
                  {action.label}
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Pending Approval Notice */}
        {institution.status === 'pending' && (
          <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6 mb-8">
            <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
            <div className="flex items-start gap-4">
              <div className="w-10 h-10 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center flex-shrink-0">
                <Clock className="w-5 h-5 text-red-500" />
              </div>
              <div>
                <h3 className="font-medium text-gray-900 mb-1">Pending Approval</h3>
                <p className="text-gray-600 text-sm">
                  Your institution application is being reviewed. You&apos;ll be notified once it&apos;s approved.
                  This usually takes 2-3 business days.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Rejected Notice */}
        {institution.status === 'rejected' && (
          <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6 mb-8">
            <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
            <div className="flex items-start gap-4">
              <div className="w-10 h-10 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center flex-shrink-0">
                <AlertCircle className="w-5 h-5 text-red-500" />
              </div>
              <div>
                <h3 className="font-medium text-gray-900 mb-1">Application Rejected</h3>
                <p className="text-gray-600 text-sm">
                  Unfortunately, your institution application was not approved.
                  Please contact support for more information.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Two-column body: work on the left, guidance on the right */}
        <div className={`grid grid-cols-[minmax(0,1fr)] gap-6 items-start ${hasMainColumn ? 'lg:grid-cols-[minmax(0,1fr)_330px]' : ''}`}>
          {hasMainColumn && (
          <div className="space-y-6 min-w-0">
            {/* KPI band: one card, four measures */}
              <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200">
                <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
                <div className="grid grid-cols-2 lg:grid-cols-4">
                  {stats.map((stat, i) => (
                    <div
                      key={stat.key}
                      className={`px-5 py-5 ${i % 2 === 1 ? 'border-l border-gray-200' : ''} ${i >= 2 ? 'border-t lg:border-t-0 border-gray-200' : ''} ${i >= 1 ? 'lg:border-l lg:border-gray-200' : ''}`}
                    >
                      <div className="flex items-center gap-2 mb-2">
                        <stat.icon className="w-4 h-4 text-red-500" />
                        <span className="text-xs text-gray-500">{stat.label}</span>
                      </div>
                      {totalsState === 'loading' ? (
                        <div className="h-8 w-16 bg-gray-100 rounded-lg animate-pulse" role="status" aria-label="Loading" />
                      ) : (
                        <div className="text-2xl font-medium tracking-tight text-gray-900 tabular-nums">{stat.value}</div>
                      )}
                    </div>
                  ))}
                </div>
                {totalsState === 'failed' && (
                  <p role="alert" className="px-5 py-3 border-t border-gray-200 text-sm text-gray-600">
                    The figures could not be loaded. Refresh the page to try again.
                  </p>
                )}
              </div>

            {/* Team Members + Pending Invites */}
          <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
            <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-lg font-medium tracking-tight text-gray-900">
                Team <span className="font-serif italic text-red-600">members</span>
              </h2>
              {userRole === 'institution_admin' && (
                <Button
                  size="sm"
                  className="relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all"
                  onClick={openInviteModal}
                >
                  <Plus className="w-4 h-4 mr-1" />
                  Invite Member
                </Button>
              )}
            </div>

            {members.length === 0 ? (
              <div className="text-center py-8 text-gray-500">
                <div className="w-12 h-12 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center mx-auto mb-3">
                  <Users className="w-6 h-6 text-red-400" />
                </div>
                <p>{membersFailed ? 'We could not load your team. Open this page again to see it.' : 'No team members yet'}</p>
              </div>
            ) : (
              <div className="space-y-3">
                {members.map((member) => (
                  <div key={member.id} className="flex flex-wrap items-center justify-between gap-3 p-4 bg-white/70 border border-gray-200 rounded-xl">
                    <div className="flex items-center gap-3">
                      <div className="relative w-10 h-10 bg-red-600 rounded-full flex items-center justify-center overflow-hidden">
                        {member.user.avatar_url ? (
                          <Image src={member.user.avatar_url} alt="" fill sizes="40px" className="rounded-full object-cover" />
                        ) : (
                          <span className="text-white font-medium">
                            {member.user.full_name?.charAt(0) || '?'}
                          </span>
                        )}
                      </div>
                      <div>
                        <div className="font-medium text-gray-900">{member.user.full_name}</div>
                        <div className="text-sm text-gray-500">{member.user.email}</div>
                      </div>
                    </div>
                    {userRole === 'institution_admin' && member.user.id !== user?.id ? (
                      <TeamMemberActions
                        institutionId={institution.id}
                        member={member}
                        roles={ROLE_OPTIONS}
                        onChange={(role) =>
                          setMembers((team) =>
                            role
                              ? team.map((one) => (one.id === member.id ? { ...one, role } : one))
                              : team.filter((one) => one.id !== member.id)
                          )
                        }
                      />
                    ) : (
                      <span className="px-3 py-1 rounded-full text-xs font-medium bg-red-50 text-red-600 border border-gray-200">
                        {roleLabel(member.role)}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Pending invites */}
            {userRole === 'institution_admin' && activeInvites.length > 0 && (
              <div className="mt-8 pt-6 border-t border-gray-200">
                <h3 className="text-sm font-medium text-gray-900 mb-1">Pending invites</h3>
                <p className="text-xs text-gray-500 mb-4">Anyone with an active link can join your team in the selected role.</p>
                <div className="space-y-3">
                  {activeInvites.map((invite) => (
                    <div key={invite.id} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 bg-white/70 border border-gray-200 rounded-xl">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center flex-shrink-0">
                          {invite.email ? (
                            <Mail className="w-5 h-5 text-red-500" />
                          ) : (
                            <Link2 className="w-5 h-5 text-red-500" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-gray-900 truncate">
                              {invite.email || 'Link invite'}
                            </span>
                            <span className="px-3 py-1 rounded-full text-xs font-medium bg-red-50 text-red-600 border border-gray-200">
                              {roleLabel(invite.role)}
                            </span>
                          </div>
                          <div className="text-xs text-gray-500 mt-1">
                            Uses: {invite.use_count}/{invite.max_uses ?? '∞'}
                            {invite.expires_at && (
                              <> · Expires {new Date(invite.expires_at).toLocaleDateString()}</>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <button
                          type="button"
                          onClick={() => copyInviteLink(invite.invite_url)}
                          className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-gray-700 bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm transition-colors"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          Copy link
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRevokeInvite(invite.id)}
                          className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-red-600 bg-white border border-gray-200 hover:border-red-200 hover:bg-red-50 rounded-full shadow-sm transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Revoke
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          </div>
          )}

          {/* Right rail: onboarding guidance + reporting context */}
          <aside className="space-y-6">
            <OnboardingChecklist persona="institution" />

            {institution.status === 'approved' && institution.reporting_pack?.format && (
              <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-5">
                <span className="absolute top-0 inset-x-8 h-px bg-gray-200" aria-hidden="true"/>
                <div className="flex items-center gap-3 mb-2">
                  <FileText className="w-4 h-4 text-red-500" />
                  <span className="text-sm font-medium text-gray-900">Reporting format</span>
                </div>
                <p className="text-xs text-gray-500 leading-relaxed">
                  {institution.reporting_pack.format === 'DONOR' && 'Donor-ready reports with evidence packs'}
                  {institution.reporting_pack.format === 'ACADEMIC' && 'Academic reporting with grade distributions'}
                  {institution.reporting_pack.format === 'WORKFORCE' && 'Workforce compliance and readiness reports'}
                  {institution.reporting_pack.format === 'GOV_COMPLIANCE' && 'Government compliance and coverage reports'}
                  {institution.reporting_pack.format === 'GENERAL' && 'Standard completion and progress reports'}
                </p>
                {institution.reporting_pack.evidence_pack_enabled && (
                  <span className="inline-block mt-3 px-3 py-1 rounded-full text-xs font-medium bg-green-50 text-green-700 border border-green-100">
                    Evidence packs enabled
                  </span>
                )}
              </div>
            )}
          </aside>
        </div>
      </main>

      {/* Invite team member modal */}
      {showInviteModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl border border-gray-200 max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-lg font-medium tracking-tight text-gray-900">
                Invite team <span className="font-serif italic text-red-600">member</span>
              </h3>
              <button
                onClick={() => setShowInviteModal(false)}
                className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-red-50 transition-colors"
              >
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>

            {inviteResult ? (
              <div className="space-y-4">
                <div className="bg-green-50 border border-green-100 rounded-xl p-3 flex items-center gap-2 text-sm text-green-700">
                  <CheckCircle className="w-4 h-4 flex-shrink-0" />
                  {inviteResult.emailSent && inviteResult.email
                    ? `Invite emailed to ${inviteResult.email}`
                    : 'The invite is ready, but the email did not go out. Copy the link and send it to them yourself.'}
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Invite link</label>
                  <div className="flex items-center gap-2">
                    <Input
                      type="text"
                      readOnly
                      value={inviteResult.url}
                      onFocus={(e) => e.target.select()}
                      className="rounded-xl bg-white/70 border-gray-200 focus:border-red-400 focus:ring-red-400 text-sm"
                    />
                    <Button
                      type="button"
                      onClick={() => copyInviteLink(inviteResult.url)}
                      className="relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all flex-shrink-0"
                    >
                      <Copy className="w-4 h-4 mr-2" />
                      Copy
                    </Button>
                  </div>
                  <p className="text-xs text-gray-500 mt-2">
                    Only {inviteResult.email} can use this link, to join as {roleLabel(inviteRole)}.
                    {inviteRole === 'facilitator' && ' Once they accept, open each class they will run and tick their name.'}
                  </p>
                </div>

                <div className="flex justify-between gap-3 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm"
                    onClick={() => {
                      setInviteResult(null)
                      setInviteEmail('')
                      setInviteError('')
                    }}
                  >
                    Invite another
                  </Button>
                  <Button
                    type="button"
                    className="relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all"
                    onClick={() => setShowInviteModal(false)}
                  >
                    Done
                  </Button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreateInvite} className="space-y-4">
                {inviteError && (
                  <div className="bg-red-50 border border-gray-200 rounded-xl p-3 flex items-center gap-2 text-sm text-red-700">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />{inviteError}
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Role</label>
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white/70 border border-gray-200 focus:border-red-400 focus:ring-2 focus:ring-red-400 focus:outline-none text-sm cursor-pointer"
                  >
                    {ROLE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-gray-500 mt-2">
                    {ROLE_OPTIONS.find((o) => o.value === inviteRole)?.hint}
                  </p>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Their email address
                  </label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-red-300" />
                    <Input
                      type="email"
                      required
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="member@example.com"
                      className="pl-10 rounded-xl bg-white/70 border-gray-200 focus:border-red-400 focus:ring-red-400"
                    />
                  </div>
                  <p className="text-xs text-gray-500 mt-2">
                    We&apos;ll email them an invite. Only this address can accept it.
                  </p>
                </div>

                <div className="flex justify-end gap-3 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm"
                    onClick={() => setShowInviteModal(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={inviting}
                    className="relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all"
                  >
                    {inviting ? (
                      <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Creating...</>
                    ) : (
                      <><Plus className="w-4 h-4 mr-2" />Create Invite</>
                    )}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
