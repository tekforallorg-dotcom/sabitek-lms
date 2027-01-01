'use client'
import { displaySignInName } from '@/lib/class-accounts'
import { useState } from 'react'
import { useAuth } from '@/hooks/useAuth'

/**
 * On a page that does something for whoever is signed in: who that is, and a
 * way to be somebody else. After signing out it is the same page again, which
 * offers both signing in and making an account, and brings them back to it.
 */
export function SignedInAs() {
  const { user, userProfile, signOut } = useAuth()
  const [leaving, setLeaving] = useState(false)
  if (!user) return null

  const name = userProfile?.full_name
  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 text-center text-sm text-gray-600">
      <p className="break-words">
        You are signed in as{' '}
        <span className="font-medium text-gray-900">{name ? `${name} (${displaySignInName(user.email ?? '')})` : displaySignInName(user.email ?? '')}</span>
      </p>
      <button
        type="button"
        disabled={leaving}
        onClick={() => {
          setLeaving(true)
          void signOut(window.location.pathname)
        }}
        className="mt-1 py-2 font-medium text-red-600 hover:text-red-700 disabled:opacity-50 cursor-pointer"
      >
        {leaving ? 'Signing out...' : 'Not you? Switch account'}
      </button>
    </div>
  )
}
