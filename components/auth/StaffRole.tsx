'use client'
import { createContext, useContext } from 'react'
import Link from 'next/link'
import { staffMay, type StaffAction } from '@/lib/permissions'

/** What the person on screen does at their school, from the guard that let them in. */
const Role = createContext<{ role: string | null; everything: boolean }>({ role: null, everything: false })
export const StaffRoleProvider = Role.Provider

/**
 * May the person on screen do this? For showing a control only to those it
 * works for; the server decides again. A platform admin may do everything.
 */
export function useStaffMay(): (action: StaffAction) => boolean {
  const { role, everything } = useContext(Role)
  return (action) => everything || staffMay(role, action)
}

/** The way back to the school's dashboard, for those who have one. */
export function DashboardCrumb({ children }: { children: React.ReactNode }) {
  return useStaffMay()('seeDashboard') ? (
    <Link href="/institution/dashboard" className="hover:text-red-600 transition-colors">
      {children}
    </Link>
  ) : (
    <span>{children}</span>
  )
}
