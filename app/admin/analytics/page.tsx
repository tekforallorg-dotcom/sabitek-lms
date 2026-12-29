'use client'
import { useEffect, useState } from 'react'
import { useAdminAuth } from '@/hooks/useAdminAuth'
import {
  TrendingUp,
  Users,
  BookOpen,
  Award,
  Activity,
  Calendar,
  BarChart3,
  RefreshCw,
  Target,
  Zap
} from 'lucide-react'
import { supabase } from '@/lib/supabase'
import {
  BarChart,
  Bar,
  AreaChart,
  Area,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
  ComposedChart
} from 'recharts'
import { format } from 'date-fns'
import { percentOf } from '@/lib/admin/figures'

interface AnalyticsData {
  dateRange: {
    start: string
    end: string
    days: number
  }
  userGrowth: Array<{ date: string; count: number; newUsers: number }>
  enrollmentTrend: Array<{ date: string; count: number }>
  certificateTrend: Array<{ date: string; count: number }>
  popularCourses: Array<{
    id: string
    title: string
    thumbnail: string
    enrollments: number
  }>
  metrics: {
    totalUsers: number
    activeUsers: {
      dau: number
      wau: number
      mau: number
    }
    coursesWithEnrollments: number
    // The rest covers the chosen period. Null: nothing to work it out from.
    newUsers: number
    newEnrollments: number
    completionRate: number | null
    certificatesIssued: number
    averageGrade: number | null
  }
}

const COLORS = ['#dc2626', '#f87171', '#fca5a5', '#b91c1c', '#ef4444', '#fecaca', '#991b1b', '#fee2e2']

const showPercent = (value: number | null) => (value === null ? '—' : `${value}%`)

export default function AnalyticsPage() {
  const { loading: authLoading, userProfile } = useAdminAuth()
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dateRange, setDateRange] = useState('30')

  useEffect(() => {
    if (!authLoading && userProfile) {
      fetchAnalytics()
    }
  }, [authLoading, userProfile, dateRange])

  const fetchAnalytics = async () => {
    try {
      setLoading(true)
      setError(null)

      const { data: { session } } = await supabase.auth.getSession()
      if (!session) {
        setError('Session expired')
        return
      }

      const response = await fetch(`/api/admin/analytics?days=${dateRange}`, {
        headers: {
          'Authorization': `Bearer ${session.access_token}`,
        },
      })

      if (!response.ok) {
        throw new Error('Failed to fetch analytics')
      }

      const data = await response.json()

      setAnalytics(data)
    } catch (err) {
      console.error('Error fetching analytics:', err)
      setError('Failed to load analytics')
    } finally {
      setLoading(false)
    }
  }

  // Calculate category distribution for pie chart
  const getCategoryData = () => {
    if (!analytics?.popularCourses) return []
    const categories = analytics.popularCourses.slice(0, 5)
    return categories.map((course, index) => ({
      name: course.title.substring(0, 20) + '...',
      value: course.enrollments,
      color: COLORS[index % COLORS.length]
    }))
  }

  // Calculate engagement rate data
  const getEngagementData = () => {
    if (!analytics) return []
    return [
      { name: '24 hours', value: analytics.metrics.activeUsers.dau, fill: '#dc2626' },
      { name: '7 days', value: analytics.metrics.activeUsers.wau, fill: '#f87171' },
      { name: '30 days', value: analytics.metrics.activeUsers.mau, fill: '#fca5a5' },
    ]
  }

  // The period the figures on screen cover, which is not the chosen one while
  // new figures load or when they fail to.
  const period = `in the last ${analytics?.dateRange.days ?? dateRange} days`

  if (authLoading) {
    return (
      <div className="space-y-6 bg-gray-50 rounded-xl">
        <div className="space-y-2 animate-pulse">
          <div className="h-3 w-28 bg-gray-50 rounded-lg"></div>
          <div className="h-8 w-72 bg-gray-50 rounded-lg"></div>
          <div className="h-3 w-96 max-w-full bg-gray-50 rounded-lg"></div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="bg-white rounded-xl border border-gray-200 p-6 animate-pulse">
              <div className="w-12 h-12 bg-gray-50 rounded-xl mb-4"></div>
              <div className="h-4 bg-gray-50 rounded-lg w-24 mb-2"></div>
              <div className="h-8 bg-gray-50 rounded-lg w-16"></div>
            </div>
          ))}
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="animate-pulse bg-gray-50 rounded-lg h-10"></div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header with Controls */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.2em] text-red-600">Admin · Insights</p>
          <h1 className="text-2xl font-medium tracking-tight text-gray-900 mt-1">
            Platform <span className="font-serif italic text-red-600">analytics</span>
          </h1>
          <p className="text-sm text-gray-500 mt-1">Comprehensive insights and performance metrics</p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <select
            value={dateRange}
            onChange={(e) => setDateRange(e.target.value)}
            className="px-4 py-2 rounded-xl bg-white/70 border border-gray-200 text-sm focus:border-red-400 focus:ring-red-400 focus:outline-none"
          >
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="60">Last 60 days</option>
            <option value="90">Last 90 days</option>
            <option value="365">Last year</option>
          </select>
          <button
            onClick={fetchAnalytics}
            disabled={loading}
            className="relative overflow-hidden flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-full ring-1 ring-red-600/50 transition-all disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-gray-200 rounded-xl p-4 text-red-700">
          {error}
        </div>
      )}

      {loading && !analytics ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 bg-gray-50 rounded-xl">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="bg-white rounded-xl border border-gray-200 p-6 animate-pulse">
              <div className="w-12 h-12 bg-gray-50 rounded-xl mb-4"></div>
              <div className="h-4 bg-gray-50 rounded-lg w-24 mb-2"></div>
              <div className="h-8 bg-gray-50 rounded-lg w-16"></div>
            </div>
          ))}
        </div>
      ) : analytics ? (
        <>
          {/* Key Metrics */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {/* Total Users */}
            <div className="bg-white rounded-xl border border-gray-200 p-6 transition-all">
              <div className="flex items-center justify-between mb-3">
                <div className="w-12 h-12 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center">
                  <Users className="w-6 h-6 text-red-500" />
                </div>
                <TrendingUp className="w-5 h-5 text-red-300" />
              </div>
              <p className="text-sm text-gray-500 font-medium">Total Users</p>
              <p className="text-3xl font-medium tabular-nums text-gray-900 mt-1">{analytics.metrics.totalUsers}</p>
              <div className="mt-3 flex items-center gap-2">
                <span className="px-2 py-1 bg-green-50 text-green-700 rounded-full text-xs font-medium">
                  +{analytics.metrics.newUsers}
                </span>
                <span className="text-xs text-gray-500">{period}</span>
              </div>
            </div>

            {/* Daily Active Users */}
            <div className="bg-white rounded-xl border border-gray-200 p-6 transition-all">
              <div className="flex items-center justify-between mb-3">
                <div className="w-12 h-12 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center">
                  <Activity className="w-6 h-6 text-red-500" />
                </div>
                <Zap className="w-5 h-5 text-red-300" />
              </div>
              <p className="text-sm text-gray-500 font-medium">Active in the Last 24 Hours</p>
              <p className="text-3xl font-medium tabular-nums text-gray-900 mt-1">{analytics.metrics.activeUsers.dau}</p>
              <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                <div className="bg-red-50 border border-gray-200 rounded-lg px-2 py-1">
                  <span className="text-gray-500">7 days:</span>
                  <span className="font-medium tabular-nums text-gray-900 ml-1">{analytics.metrics.activeUsers.wau}</span>
                </div>
                <div className="bg-red-50 border border-gray-200 rounded-lg px-2 py-1">
                  <span className="text-gray-500">30 days:</span>
                  <span className="font-medium tabular-nums text-gray-900 ml-1">{analytics.metrics.activeUsers.mau}</span>
                </div>
              </div>
              <p className="text-xs text-gray-500 mt-2">Enrolled in a course or finished a lesson</p>
            </div>

            {/* Total Enrollments */}
            <div className="bg-white rounded-xl border border-gray-200 p-6 transition-all">
              <div className="flex items-center justify-between mb-3">
                <div className="w-12 h-12 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center">
                  <BookOpen className="w-6 h-6 text-red-500" />
                </div>
                <TrendingUp className="w-5 h-5 text-red-300" />
              </div>
              <p className="text-sm text-gray-500 font-medium">New Enrollments</p>
              <p className="text-3xl font-medium tabular-nums text-gray-900 mt-1">{analytics.metrics.newEnrollments}</p>
              <p className="text-xs text-gray-500 mt-3">
                Across all courses, {period}
              </p>
            </div>

            {/* Certificates */}
            <div className="bg-white rounded-xl border border-gray-200 p-6 transition-all">
              <div className="flex items-center justify-between mb-3">
                <div className="w-12 h-12 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center">
                  <Award className="w-6 h-6 text-red-500" />
                </div>
                <Target className="w-5 h-5 text-red-300" />
              </div>
              <p className="text-sm text-gray-500 font-medium">Certificates Issued</p>
              <p className="text-3xl font-medium tabular-nums text-gray-900 mt-1">{analytics.metrics.certificatesIssued}</p>
              <p className="text-xs text-gray-500 mt-3">
                {`Issued ${period}`} · Avg grade: <span className="font-medium tabular-nums text-gray-900">{showPercent(analytics.metrics.averageGrade)}</span>
              </p>
            </div>

            {/* Completion Rate */}
            <div className="bg-white rounded-xl border border-gray-200 p-6 transition-all">
              <div className="flex items-center justify-between mb-3">
                <div className="w-12 h-12 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center">
                  <BarChart3 className="w-6 h-6 text-red-500" />
                </div>
                <TrendingUp className="w-5 h-5 text-red-300" />
              </div>
              <p className="text-sm text-gray-500 font-medium">Completion Rate</p>
              <p className="text-3xl font-medium tabular-nums text-gray-900 mt-1">{showPercent(analytics.metrics.completionRate)}</p>
              <div className="mt-3 w-full bg-red-100 rounded-full h-2">
                <div
                  className="bg-red-600 h-2 rounded-full transition-all"
                  style={{ width: `${analytics.metrics.completionRate ?? 0}%` }}
                />
              </div>
              <p className="text-xs text-gray-500 mt-2">Of enrollments made {period}</p>
            </div>

            {/* Courses with Enrollments */}
            <div className="bg-white rounded-xl border border-gray-200 p-6 transition-all">
              <div className="flex items-center justify-between mb-3">
                <div className="w-12 h-12 bg-red-50 border border-gray-200 rounded-xl flex items-center justify-center">
                  <BookOpen className="w-6 h-6 text-red-500" />
                </div>
              </div>
              <p className="text-sm text-gray-500 font-medium">Courses with Enrollments</p>
              <p className="text-3xl font-medium tabular-nums text-gray-900 mt-1">{analytics.metrics.coursesWithEnrollments}</p>
              <p className="text-xs text-gray-500 mt-3">
                All time
              </p>
            </div>
          </div>

          {/* Charts Grid - Row 1 */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* User Growth Trend - Larger */}
            <div className="lg:col-span-2 relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
              <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-lg font-medium tracking-tight text-gray-900">User Growth Trend</h2>
                  <p className="text-sm text-gray-500 mt-1">Total and new users over time</p>
                </div>
                <Calendar className="w-5 h-5 text-red-300" />
              </div>
              <ResponsiveContainer width="100%" height={320}>
                <ComposedChart data={analytics.userGrowth}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#fee2e2" />
                  <XAxis
                    dataKey="date"
                    tickFormatter={(date: string) => format(new Date(date), 'MMM d')}
                    stroke="#6b7280"
                    style={{ fontSize: '12px' }}
                  />
                  <YAxis stroke="#6b7280" style={{ fontSize: '12px' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#fff',
                      border: '1px solid #fee2e2',
                      borderRadius: '12px',
                      boxShadow: '0 4px 6px rgba(220,38,38,0.08)'
                    }}
                    labelFormatter={(date) => format(new Date(date), 'MMM d, yyyy')}
                  />
                  <Legend />
                  <Area
                    type="monotone"
                    dataKey="count"
                    fill="#dc2626"
                    fillOpacity={0.12}
                    stroke="#dc2626"
                    strokeWidth={3}
                    name="Total Users"
                  />
                  <Bar
                    dataKey="newUsers"
                    fill="#fca5a5"
                    name="New Users"
                    radius={[8, 8, 0, 0]}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>

            {/* Active Users */}
            <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
              <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-lg font-medium tracking-tight text-gray-900">Active Users</h2>
                  <p className="text-sm text-gray-500 mt-1">Enrolled or finished a lesson in the last…</p>
                </div>
                <Activity className="w-5 h-5 text-red-300" />
              </div>
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={getEngagementData()}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#fee2e2" />
                  <XAxis dataKey="name" stroke="#6b7280" style={{ fontSize: '12px' }} />
                  <YAxis allowDecimals={false} stroke="#6b7280" style={{ fontSize: '12px' }} />
                  <Tooltip />
                  <Bar dataKey="value" name="Active users" radius={[8, 8, 0, 0]}>
                    {getEngagementData().map((entry) => (
                      <Cell key={entry.name} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Charts Grid - Row 2 */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Enrollment Trend */}
            <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
              <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-lg font-medium tracking-tight text-gray-900">New Enrollments</h2>
                  <p className="text-sm text-gray-500 mt-1">Enrollments made each day</p>
                </div>
                <BookOpen className="w-5 h-5 text-red-300" />
              </div>
              <ResponsiveContainer width="100%" height={300}>
                <AreaChart data={analytics.enrollmentTrend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#fee2e2" />
                  <XAxis
                    dataKey="date"
                    tickFormatter={(date: string) => format(new Date(date), 'MMM d')}
                    stroke="#6b7280"
                    style={{ fontSize: '12px' }}
                  />
                  <YAxis stroke="#6b7280" style={{ fontSize: '12px' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#fff',
                      border: '1px solid #fee2e2',
                      borderRadius: '12px',
                      boxShadow: '0 4px 6px rgba(220,38,38,0.08)'
                    }}
                    labelFormatter={(date) => format(new Date(date), 'MMM d, yyyy')}
                  />
                  <Legend />
                  <Area
                    type="monotone"
                    dataKey="count"
                    stroke="#dc2626"
                    fillOpacity={0.15}
                    fill="#dc2626"
                    name="Enrollments"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>

            {/* Certificate Issuance */}
            <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
              <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-lg font-medium tracking-tight text-gray-900">Certificate Issuance</h2>
                  <p className="text-sm text-gray-500 mt-1">Certificates issued each day</p>
                </div>
                <Award className="w-5 h-5 text-red-300" />
              </div>
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={analytics.certificateTrend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#fee2e2" />
                  <XAxis
                    dataKey="date"
                    tickFormatter={(date: string) => format(new Date(date), 'MMM d')}
                    stroke="#6b7280"
                    style={{ fontSize: '12px' }}
                  />
                  <YAxis stroke="#6b7280" style={{ fontSize: '12px' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#fff',
                      border: '1px solid #fee2e2',
                      borderRadius: '12px',
                      boxShadow: '0 4px 6px rgba(220,38,38,0.08)'
                    }}
                    labelFormatter={(date) => format(new Date(date), 'MMM d, yyyy')}
                  />
                  <Bar
                    dataKey="count"
                    fill="#dc2626"
                    radius={[12, 12, 0, 0]}
                    name="Certificates"
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Popular Courses - Enhanced */}
          {analytics.popularCourses.length > 0 && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* Course Rankings */}
              <div className="lg:col-span-2 relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
                <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
                <div className="flex items-center justify-between mb-6">
                  <div>
                    <h2 className="text-lg font-medium tracking-tight text-gray-900">Most Enrolled Courses</h2>
                    <p className="text-sm text-gray-500 mt-1">Ranked by enrollments, all time</p>
                  </div>
                  <BookOpen className="w-5 h-5 text-red-300" />
                </div>
                <div className="space-y-3">
                  {analytics.popularCourses.map((course, index) => (
                    <div
                      key={course.id}
                      className="flex items-center gap-4 p-4 bg-white/70 rounded-xl border border-gray-200 hover:border-gray-200 hover:bg-gray-50 transition-all"
                    >
                      <div className="flex-shrink-0 w-10 h-10 bg-red-600 text-white rounded-xl flex items-center justify-center font-medium tabular-nums text-lg">
                        {index + 1}
                      </div>
                      {course.thumbnail ? (
                        <img
                          src={course.thumbnail}
                          alt={course.title}
                          className="w-20 h-14 object-cover rounded-lg shadow-sm"
                        />
                      ) : (
                        <div className="w-20 h-14 bg-red-50 border border-gray-200 rounded-lg flex items-center justify-center">
                          <BookOpen className="w-8 h-8 text-red-300" />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-gray-900 truncate">{course.title}</p>
                        <div className="flex items-center gap-3 mt-1">
                          <span className="text-sm text-gray-500">{course.enrollments} enrollments</span>
                          <div className="flex-1 bg-red-100 rounded-full h-2">
                            <div
                              className="bg-red-600 h-2 rounded-full transition-all"
                              style={{
                                width: `${(course.enrollments / analytics.popularCourses[0].enrollments) * 100}%`
                              }}
                            />
                          </div>
                        </div>
                      </div>
                      <div className="flex-shrink-0">
                        <div className="px-3 py-2 bg-red-50 text-red-600 ring-1 ring-gray-200 rounded-full text-sm font-medium tabular-nums">
                          {course.enrollments}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Course Distribution */}
              <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
                <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
                <div className="flex items-center justify-between mb-6">
                  <div>
                    <h2 className="text-lg font-medium tracking-tight text-gray-900">Distribution</h2>
                    <p className="text-sm text-gray-500 mt-1">Enrollments among the top 5 courses, all time</p>
                  </div>
                </div>
                <ResponsiveContainer width="100%" height={320}>
                  <PieChart>
                    <Pie
                      data={getCategoryData()}
                      cx="50%"
                      cy="50%"
                      labelLine={false}
                     label={({ percent }: any) => `${((percent as number) * 100).toFixed(0)}%`}
                      outerRadius={100}
                      fill="#dc2626"
                      dataKey="value"
                    >
                      {getCategoryData().map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip />
                    <Legend
                      verticalAlign="bottom"
                      height={36}
                      formatter={(value, entry: any) => {
                        const data = entry.payload
                        return `${data.name}: ${data.value}`
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {/* Rates */}
          <div className="relative overflow-hidden bg-white rounded-xl border border-gray-200 p-6">
            <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true"/>
            <h2 className="text-lg font-medium tracking-tight text-gray-900 mb-6">Share of All Users</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {[
                { label: 'Active in the last 30 days', value: percentOf(analytics.metrics.activeUsers.mau, analytics.metrics.totalUsers) },
                { label: `Joined ${period}`, value: percentOf(analytics.metrics.newUsers, analytics.metrics.totalUsers) },
              ].map((rate) => (
                <div key={rate.label} className="space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="text-sm font-medium text-gray-700">{rate.label}</span>
                    <span className="text-lg font-medium tabular-nums text-gray-900">{showPercent(rate.value)}</span>
                  </div>
                  <div className="w-full bg-red-100 rounded-full h-3">
                    <div
                      className="bg-red-600 h-3 rounded-full transition-all"
                      style={{ width: `${rate.value ?? 0}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      ) : null}
    </div>
  )
}
