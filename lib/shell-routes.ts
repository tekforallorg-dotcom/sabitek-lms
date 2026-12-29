/**
 * The pages drawn inside the new shell (components/shell/AppShell.tsx): a
 * margin with the menu, a top bar, no public header or footer.
 *
 * The layout for them is app/instructor/(shell)/layout.tsx, which also mounts
 * the role guard for them. Everything else under /instructor keeps today's
 * header, footer and guard. To move a page across, put its folder in the
 * (shell) group and add its path here; tests/instructor-shell.test.ts checks
 * that the two agree.
 */
export const SHELL_ROUTES = ['/instructor', '/instructor/courses', '/instructor/questions'] as const

export function isShellRoute(pathname: string | null | undefined): boolean {
  const path = (pathname ?? '').replace(/(.)\/$/, '$1')
  return (SHELL_ROUTES as readonly string[]).includes(path)
}
