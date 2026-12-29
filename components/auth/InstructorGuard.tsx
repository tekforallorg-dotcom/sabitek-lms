'use client'
import { usePathname } from 'next/navigation'
import RouteGuard from '@/components/auth/RouteGuard'
import { isShellRoute } from '@/lib/shell-routes'

/**
 * The guard for everything under /instructor. Pages in the new shell mount the
 * same guard themselves, inside the shell (app/instructor/(shell)/layout.tsx);
 * every other page is guarded here, so a page added later is guarded too.
 */
export default function InstructorGuard({ children }: { children: React.ReactNode }) {
  if (isShellRoute(usePathname())) return <>{children}</>
  return <RouteGuard require="instructor">{children}</RouteGuard>
}
