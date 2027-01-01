'use client'
import { useEffect, useState } from 'react'
import { useAdminAuth } from '@/hooks/useAdminAuth'
import { AdminUserListItem } from '@/types'
import UsersTable from '@/components/admin/UsersTable'
import UserFilters from '@/components/admin/UserFilters'
import { Users as UsersIcon, ChevronLeft, ChevronRight } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { toast } from '@/components/ui/toast'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import SabiLoader from '@/components/ui/SabiLoader'

export default function UsersManagementPage() {
  const { loading: authLoading, userProfile } = useAdminAuth()
  const [users, setUsers] = useState<AdminUserListItem[]>([])
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(0)
  const [search, setSearch] = useState('')
  const [role, setRole] = useState('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [lastAdmin, setLastAdmin] = useState<{ userId: string; action: string; reason?: string; schools: string[] } | null>(null)

  const limit = 20

  useEffect(() => {
    if (!authLoading && userProfile) {
      fetchUsers()
    }
  }, [authLoading, userProfile, page, search, role, status])

  const fetchUsers = async () => {
    try {
      setLoading(true)
      setError(null)

      // Get auth token
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) {
        setError('Not authenticated')
        return
      }

      // Build query params
      const params = new URLSearchParams({
        page: page.toString(),
        limit: limit.toString(),
      })
      if (search) params.append('search', search)
      if (role) params.append('role', role)
      if (status) params.append('status', status)

      // Fetch users from API
      const response = await fetch(`/api/admin/users?${params}`, {
        headers: {
          'Authorization': `Bearer ${session.access_token}`,
        },
      })

      if (!response.ok) {
        throw new Error('Failed to fetch users')
      }

      const data = await response.json()
      setUsers(data.users)
      setTotal(data.total)
      setTotalPages(data.totalPages)
    } catch (err) {
      console.error('Error fetching users:', err)
      setError('Failed to load users')
    } finally {
      setLoading(false)
    }
  }

  const handleAction = async (userId: string, action: string, reason?: string, confirmed = false) => {
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) {
        toast.error('Not authenticated')
        return
      }

      const response = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ action, reason, confirmed }),
      })

      if (!response.ok) {
        const errorData = await response.json()
        if (response.status === 409 && errorData.schools) {
          setLastAdmin({ userId, action, reason, schools: errorData.schools })
          return
        }
        throw new Error(errorData.error || 'Action failed')
      }

      // Refresh users list
      fetchUsers()

      // Show success message
      const actionMessages = {
        suspend: 'User suspended successfully',
        activate: 'User activated successfully',
        deactivate: 'User deactivated successfully',
        delete: 'User deleted successfully',
      }
      toast.success(actionMessages[action as keyof typeof actionMessages] || 'Action completed')
    } catch (err: any) {
      console.error('Action error:', err)
      toast.error(err.message || 'Failed to perform action')
    }
  }

  const handleClearFilters = () => {
    setSearch('')
    setRole('')
    setStatus('')
    setPage(1)
  }

  if (authLoading) {
    return (
      <div className="flex items-center justify-center h-full bg-gray-50">
        <SabiLoader text="Loading..." size="lg" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <ConfirmDialog
        isOpen={!!lastAdmin}
        onClose={() => setLastAdmin(null)}
        title="No admin would be left"
        message={`${users.find((u) => u.id === lastAdmin?.userId)?.full_name ?? 'This person'} is the only admin of:\n\n${lastAdmin?.schools.join('\n')}\n\nNobody will be able to run ${lastAdmin?.schools.length === 1 ? 'this school' : 'these schools'} until you open the account again. To avoid that, make somebody else an admin first.`}
        actions={[
          { label: 'Cancel', onClick: () => setLastAdmin(null), variant: 'secondary' },
          {
            label: lastAdmin ? { suspend: 'Suspend anyway', deactivate: 'Deactivate anyway' }[lastAdmin.action] ?? 'Delete anyway' : '',
            onClick: () => {
              if (lastAdmin) handleAction(lastAdmin.userId, lastAdmin.action, lastAdmin.reason, true)
              setLastAdmin(null)
            },
            variant: 'danger',
          },
        ]}
      />

      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.2em] text-red-600 mb-1">Admin &middot; Directory</p>
          <h1 className="text-3xl font-medium tracking-tight text-gray-900">
            Users <span className="font-serif italic text-red-600">Management</span>
          </h1>
          <p className="text-gray-600 mt-1">Manage all platform users and their access</p>
        </div>
        <div className="flex items-center gap-2 rounded-full bg-white border border-gray-200 px-4 py-2 text-gray-600 shadow-sm">
          <UsersIcon className="w-5 h-5 text-red-500" />
          <span className="font-medium">{total} users</span>
        </div>
      </div>

      {/* Filters */}
      <UserFilters
        search={search}
        role={role}
        status={status}
        onSearchChange={setSearch}
        onRoleChange={setRole}
        onStatusChange={setStatus}
        onClearFilters={handleClearFilters}
      />

      {/* Error Message */}
      {error && (
        <div className="bg-red-50/80 border border-red-100 ring-1 ring-red-100 rounded-xl p-4 text-red-700">
          {error}
        </div>
      )}

      {/* Users Table */}
      <UsersTable
        users={users}
        currentUserId={userProfile?.id || ''}
        onAction={handleAction}
        loading={loading}
      />

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between bg-white rounded-xl border border-gray-200 px-6 py-4">
          <div className="text-sm text-gray-600">
            Showing {(page - 1) * limit + 1} to {Math.min(page * limit, total)} of {total} users
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page === 1}
              className="p-2 rounded-full bg-white border border-gray-200 hover:border-gray-200 hover:bg-white shadow-sm disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronLeft className="w-5 h-5 text-gray-600" />
            </button>
            <span className="px-4 py-2 text-sm font-medium text-gray-700">
              Page {page} of {totalPages}
            </span>
            <button
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              disabled={page === totalPages}
              className="p-2 rounded-full bg-white border border-gray-200 hover:border-gray-200 hover:bg-white shadow-sm disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronRight className="w-5 h-5 text-gray-600" />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
