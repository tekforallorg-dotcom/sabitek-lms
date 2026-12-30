'use client'
import { useAdminAuth } from '@/hooks/useAdminAuth'

export default function AdminHeader() {
  const { userProfile } = useAdminAuth()

  return (
    <header className="bg-white border-b border-gray-200 px-6 py-4">
      {/* User Info */}
      <div className="flex items-center justify-end gap-3">
        {userProfile?.avatar_url ? (
          <img
            src={userProfile.avatar_url}
            alt={userProfile.full_name}
            className="w-9 h-9 rounded-full object-cover ring-2 ring-gray-200"
          />
        ) : (
          <div className="w-9 h-9 rounded-full bg-red-50 flex items-center justify-center ring-2 ring-gray-200">
            <span className="text-sm font-medium text-red-600">
              {userProfile?.full_name?.charAt(0)?.toUpperCase() || 'A'}
            </span>
          </div>
        )}

        <div className="hidden md:block">
          <p className="text-sm font-medium text-gray-900">
            {userProfile?.full_name || 'Admin'}
          </p>
          <p className="text-xs text-gray-500">Super Admin</p>
        </div>
      </div>
    </header>
  )
}
