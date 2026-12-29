import RouteGuard from '@/components/auth/RouteGuard'
import AppShell from '@/components/shell/AppShell'
import GuardWait from '@/components/shell/GuardWait'

/**
 * The instructor pages drawn in the new shell (see lib/shell-routes.ts). The
 * guard sits inside the shell, so the menu and the heading are on screen while
 * the person's role is still being checked.
 */
export default function ShellLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppShell>
      <RouteGuard require="instructor" waiting={<GuardWait />}>
        {children}
      </RouteGuard>
    </AppShell>
  )
}
