'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { DashboardCrumb } from '@/components/auth/StaffRole'
import { supabase } from '@/lib/supabase'
import { fetchMyMembership } from '@/lib/my-membership'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { answerOf, askServer } from '@/lib/ask-server'
import { toast } from '@/components/ui/toast'
import {
  Building2,
  Users,
  TrendingUp,
  GraduationCap,
  BookOpen,
  Layers,
  UsersRound,
  BarChart3,
  AlertCircle,
  Download,
  type LucideIcon,
} from 'lucide-react'

interface Totals {
  programs: number
  cohorts: number
  courses: number
  published_courses: number
  team_members: number
  /** People with a cohort place, each counted once. */
  active_learners: number
  /** Learners in cohorts; someone in two cohorts has two places. */
  places: number
  completions: number
  completion_rate: number | null
  avg_progress: number
}

interface CohortReport {
  id: string
  name: string
  program_name: string
  status: string
  start_date: string | null
  end_date: string | null
  seat_limit: number | null
  active_members: number
  avg_progress: number
  completed: number
  /** The program has no required course with lessons, so nobody can finish it. */
  cannot_finish: boolean
  at_risk: number
}

const statusChip: Record<string, string> = {
  active: 'bg-green-50 text-green-700 border-green-100',
  completed: 'bg-green-50 text-green-700 border-green-100',
  upcoming: 'bg-amber-50 text-amber-700 border-amber-100',
  draft: 'bg-gray-50 text-gray-500 border-gray-200',
  archived: 'bg-gray-50 text-gray-500 border-gray-200',
}

/** Escape a single CSV field: quote when it contains a comma, quote, or newline. */
function csvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value)
  if (/[",\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

export default function InstitutionReportsPage() {
  const [totals, setTotals] = useState<Totals | null>(null)
  const [cohorts, setCohorts] = useState<CohortReport[]>([])
  const [loading, setLoading] = useState(true)
  const [problem, setProblem] = useState<'connection' | 'no-school' | 'not-allowed' | null>(null)

  // `again`: somebody pressed Try again, so nothing that is on hand will do.
  const load = async (again = false) => {
    setLoading(true)
    setProblem(null)
    const membership = await answerOf<{ institution_id: string }>(async () => {
      const { data: { session } } = await supabase.auth.getSession()
      return session && fetchMyMembership(session.access_token, { fresh: again })
    })
    if (membership.kind !== 'ok') {
      setProblem(membership.kind === 'not-found' ? 'no-school' : 'connection')
      return setLoading(false)
    }
    const report = await askServer<{ totals: Totals; cohorts: CohortReport[] }>(
      `/api/institutions/${membership.data.institution_id}/reports`
    )
    if (report.kind === 'ok') {
      setTotals(report.data.totals || null)
      setCohorts(report.data.cohorts || [])
    } else {
      setProblem(report.kind === 'failed' && report.status === 403 ? 'not-allowed' : 'connection')
    }
    setLoading(false)
  }

  useEffect(() => {
    load()
  }, [])

  const sortedCohorts = useMemo(
    () => [...cohorts].sort((a, b) => b.active_members - a.active_members),
    [cohorts]
  )

  const canExport = !loading && !problem && !!totals && cohorts.length > 0

  const handleExport = () => {
    if (!canExport || !totals) return

    const totalsRows: [string, string | number][] = [
      ['Learners in cohorts', totals.active_learners],
      ['Average progress (%)', totals.avg_progress],
      ['Cohort places', totals.places],
      ['Cohort places completed', totals.completions],
      ['Cohort places completed (%)', totals.completion_rate ?? ''],
      ['Published courses', totals.published_courses],
      ['Programs', totals.programs],
      ['Cohorts', totals.cohorts],
      ['Team members', totals.team_members],
    ]

    const lines: string[] = []
    lines.push('Metric,Value')
    for (const [label, value] of totalsRows) {
      lines.push(`${csvCell(label)},${csvCell(value)}`)
    }
    lines.push('')
    lines.push(
      'Cohort,Program,Status,Start date,End date,Learners,Avg progress (%),Completed,At risk'
    )
    for (const c of sortedCohorts) {
      lines.push(
        [
          csvCell(c.name),
          csvCell(c.program_name),
          csvCell(c.status),
          csvCell(c.start_date ? c.start_date.slice(0, 10) : ''),
          csvCell(c.end_date ? c.end_date.slice(0, 10) : ''),
          csvCell(c.active_members),
          csvCell(c.avg_progress),
          csvCell(c.cannot_finish ? 'No required courses' : c.completed),
          csvCell(c.at_risk),
        ].join(',')
      )
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `sabitek-reports-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    toast.success('Report exported')
  }

  if (loading) {
    return (
      <SabiPageLoader text="Crunching the numbers..." />
    )
  }

  const cardClass =
    'relative overflow-hidden bg-white rounded-xl border border-gray-200'

  const primaryKpis: { label: string; value: string | number; icon: LucideIcon }[] = totals
    ? [
        { label: 'Learners in cohorts', value: totals.active_learners, icon: Users },
        { label: 'Avg progress', value: `${totals.avg_progress}%`, icon: TrendingUp },
        { label: 'Cohort places completed', value: totals.completions, icon: GraduationCap },
        { label: 'Published courses', value: totals.published_courses, icon: BookOpen },
      ]
    : []

  const secondaryKpis: { label: string; value: string | number; icon: LucideIcon }[] = totals
    ? [
        { label: 'Programs', value: totals.programs, icon: Layers },
        { label: 'Cohorts', value: totals.cohorts, icon: BarChart3 },
        { label: 'Team members', value: totals.team_members, icon: UsersRound },
      ]
    : []

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Sub-header bar */}
      <div className="bg-white border-b border-gray-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3">
          <div className="flex items-center gap-2 text-sm">
            <Building2 className="w-4 h-4 text-red-500" />
            <DashboardCrumb>Institution</DashboardCrumb>
            <span className="text-red-300">/</span>
            <span className="font-medium text-gray-900">Reports</span>
          </div>
        </div>
      </div>

      {/* Header / hero */}
      <div className="relative overflow-hidden border-b border-gray-200">
        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-12">
          <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-[0.2em] text-red-600 mb-2">
                Reports
              </p>
              <h1 className="text-2xl sm:text-3xl font-medium tracking-tight text-gray-900 mb-2">
                Impact you can{' '}
                <span className="font-serif italic text-red-600">
                  prove
                </span>
              </h1>
              <p className="text-gray-600 max-w-2xl">
                Live numbers from real learner activity. Nothing self-reported.
              </p>
            </div>
            <button
              type="button"
              onClick={handleExport}
              disabled={!canExport}
              title={canExport ? undefined : 'No cohort data yet'}
              className={`inline-flex items-center gap-2 px-4 py-2 bg-white/70 border border-gray-200 rounded-full text-xs font-medium text-gray-700 shadow-sm transition-colors flex-shrink-0 ${
                canExport
                  ? 'hover:border-gray-200 hover:bg-white cursor-pointer'
                  : 'opacity-50 cursor-not-allowed'
              }`}
            >
              <Download className="w-3.5 h-3.5 text-red-500" />
              Export CSV
            </button>
          </div>
        </div>
      </div>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {problem === 'connection' ? (
          <ConnectionProblem inPage title="We could not load your reports." onRetry={() => load(true)} />
        ) : problem ? (
          <div className={`${cardClass} p-8 text-center max-w-md mx-auto`}>
            <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true" />
            <div className="w-14 h-14 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center mx-auto mb-4">
              <AlertCircle className="w-7 h-7 text-red-500" />
            </div>
            <p className="text-base text-gray-600">
              {problem === 'no-school'
                ? "You are not on a school's team. Ask your school to invite you."
                : 'Your role at this school does not include reports. Ask your school admin if you need them.'}
            </p>
          </div>
        ) : (
          <>
            {/* Primary KPI grid */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6 mb-6">
              {primaryKpis.map((kpi) => (
                <div key={kpi.label} className={`${cardClass} p-5 sm:p-6`}>
                  <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true" />
                  <div className="w-11 h-11 rounded-xl bg-red-600 flex items-center justify-center mb-4">
                    <kpi.icon className="w-5 h-5 text-white" />
                  </div>
                  <div className="text-3xl font-medium tracking-tight text-gray-900 tabular-nums">
                    {kpi.value}
                  </div>
                  <div className="text-sm text-gray-500 mt-1">{kpi.label}</div>
                </div>
              ))}
            </div>

            {/* Secondary KPI row */}
            <div className="grid grid-cols-3 gap-4 sm:gap-6 mb-8">
              {secondaryKpis.map((kpi) => (
                <div key={kpi.label} className={`${cardClass} p-4 flex items-center gap-3`}>
                  <span className="absolute top-0 inset-x-8 h-px bg-gray-200" aria-hidden="true" />
                  <div className="w-9 h-9 rounded-lg bg-red-600 flex items-center justify-center flex-shrink-0">
                    <kpi.icon className="w-4 h-4 text-white" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xl font-medium tracking-tight text-gray-900 tabular-nums">
                      {kpi.value}
                    </div>
                    <div className="text-xs text-gray-500 truncate">{kpi.label}</div>
                  </div>
                </div>
              ))}
            </div>

            {/* Cohort performance */}
            <div className={`${cardClass} p-6`}>
              <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true" />
              <div className="mb-6">
                <p className="text-xs font-medium uppercase tracking-[0.2em] text-red-600 mb-1">
                  Cohort performance
                </p>
                <h2 className="text-lg font-medium tracking-tight text-gray-900">
                  How your <span className="font-serif italic text-red-600">cohorts</span> are doing
                </h2>
              </div>

              {sortedCohorts.length === 0 ? (
                <div className="py-12 text-center">
                  <div className="w-16 h-16 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center mx-auto mb-4">
                    <BarChart3 className="w-8 h-8 text-red-500" />
                  </div>
                  <h3 className="text-lg font-medium tracking-tight text-gray-900 mb-1">
                    No cohorts <span className="font-serif italic text-red-600">yet</span>
                  </h3>
                  <p className="text-gray-600 max-w-md mx-auto mb-6">
                    Create a program and cohort to see live performance here.
                  </p>
                  <Link
                    href="/institution/programs"
                    className="relative overflow-hidden inline-flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white font-medium text-sm rounded-full px-5 py-3 ring-1 ring-red-600/50 transition-all cursor-pointer"
                  >
                    Go to programs
                  </Link>
                </div>
              ) : (
                <div className="divide-y divide-gray-200">
                  {sortedCohorts.map((cohort) => {
                    const chip = statusChip[cohort.status] || 'bg-gray-50 text-gray-500 border-gray-200'
                    return (
                      <Link
                        key={cohort.id}
                        href={`/institution/cohorts/${cohort.id}`}
                        className="flex flex-col lg:flex-row lg:items-center gap-4 py-4 rounded-xl -mx-2 px-2 hover:bg-gray-50 transition-colors cursor-pointer"
                      >
                        {/* Left: identity */}
                        <div className="lg:w-1/3 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-medium text-gray-900 truncate">{cohort.name}</span>
                            <span
                              className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium capitalize border ${chip}`}
                            >
                              {cohort.status}
                            </span>
                          </div>
                          {cohort.program_name && (
                            <p className="text-xs text-gray-500 mt-1 truncate">{cohort.program_name}</p>
                          )}
                        </div>

                        {/* Right: metrics */}
                        <div className="flex-1 flex flex-col sm:flex-row sm:items-center gap-4">
                          <div className="text-sm text-gray-600 tabular-nums sm:w-24 flex-shrink-0">
                            {cohort.active_members}{' '}
                            <span className="text-gray-400">
                              {cohort.active_members === 1 ? 'learner' : 'learners'}
                            </span>
                          </div>

                          {/* Progress bar */}
                          <div className="flex-1 flex items-center gap-3 min-w-0">
                            <div className="flex-1 h-2 rounded-full bg-red-50 overflow-hidden">
                              <div
                                className="h-2 rounded-full bg-red-600 transition-all duration-500"
                                style={{ width: `${Math.min(100, Math.max(0, cohort.avg_progress))}%` }}
                              />
                            </div>
                            <span className="text-sm font-medium text-gray-900 tabular-nums w-11 text-right">
                              {cohort.avg_progress}%
                            </span>
                          </div>

                          <div className="flex items-center gap-3 flex-shrink-0">
                            {cohort.cannot_finish ? (
                              <span className="text-sm text-gray-500 whitespace-nowrap">No required courses</span>
                            ) : (
                              <span className="text-sm text-green-700 tabular-nums whitespace-nowrap">
                                {cohort.completed} <span className="text-green-600/70">done</span>
                              </span>
                            )}
                            {cohort.at_risk > 0 && (
                              <span
                                title="No activity in 14+ days"
                                className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-amber-50 text-amber-700 border border-amber-100 whitespace-nowrap cursor-help tabular-nums"
                              >
                                {cohort.at_risk} at risk
                              </span>
                            )}
                          </div>
                        </div>
                      </Link>
                    )
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  )
}
