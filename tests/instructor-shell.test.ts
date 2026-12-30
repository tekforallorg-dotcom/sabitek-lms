import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { SHELL_ROUTES, isShellRoute } from '@/lib/shell-routes'
import { getProtectedArea } from '@/lib/route-access'

vi.mock('@/components/chat/sabibot', () => ({ default: () => null }))

const ROOT = join(__dirname, '..')
const SHELL = join(ROOT, 'app/instructor/(shell)')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

function pages(dir: string, path = '/instructor'): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return pages(full, `${path}/${name}`)
    return name === 'page.tsx' ? [path] : []
  })
}

describe('pages in the new shell', () => {
  it('are exactly the pages in the (shell) folder', () => {
    // Listed but not in the folder: no guard and no header. In the folder but
    // not listed: two headers.
    expect(pages(SHELL).sort()).toEqual([...SHELL_ROUTES].sort())
  })

  it('leave every other page as it was', () => {
    expect(isShellRoute('/instructor')).toBe(true)
    expect(isShellRoute('/instructor/courses/')).toBe(true)
    for (const path of ['/', '/dashboard', '/instructor/courses/basic-science', '/instructor/courses/create', '/instructor/billing', null]) {
      expect(isShellRoute(path), String(path)).toBe(false)
    }
  })

  it('are guarded, on the server and in the browser', () => {
    for (const path of SHELL_ROUTES) expect(getProtectedArea(path)).toBe('instructor')
    expect(read('app/instructor/(shell)/layout.tsx')).toMatch(/<RouteGuard require="instructor"/)
    expect(read('components/auth/InstructorGuard.tsx')).toMatch(/<RouteGuard require="instructor"/)
    expect(read('app/instructor/layout.tsx')).toMatch(/<InstructorGuard>/)
  })

  it('do not ask ahead for the typefaces of the other pages', () => {
    // next/font in the root layout would preload them on every page there is.
    expect(read('app/layout.tsx')).not.toMatch(/next\/font/)
    expect(read('components/layout/ConditionalLayout.tsx')).toMatch(/if \(!inShell\) \{\s*for \(const href of FONTS\) preload/)
  })

  it('link only to pages that exist', () => {
    const files = ['shell/AppShell.tsx', 'shell/Account.tsx', 'instructor-home/Home.tsx', 'instructor-home/CourseList.tsx', 'instructor-home/Questions.tsx']
    const links = files.flatMap((file) =>
      [...read(`components/${file}`).matchAll(/href(?:=|: )"?'?(\/[a-z/-]*)["']/g)].map((match) => match[1])
    )
    expect(links.length).toBeGreaterThan(5)
    for (const link of new Set(links)) {
      const found = ['app', 'app/instructor/(shell)'].some((base) => {
        const path = base === 'app' ? link : link.replace('/instructor', '')
        return existsSync(join(ROOT, base, path, 'page.tsx'))
      })
      expect(found, link).toBe(true)
    }
  })
})

describe('opening SabiBot from a named button', () => {
  it('asks once for each press and gives the focus back', async () => {
    const bot = await import('@/lib/sabibot-control')
    const heard = vi.fn()
    const button = { focus: vi.fn() } as unknown as HTMLElement
    const stop = bot.subscribeToSabiBot(heard)
    expect(bot.takeSabiBotRequest()).toBe(false)
    bot.openSabiBot(button)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(bot.takeSabiBotRequest()).toBe(true)
    // Mounted again later, the panel does not open by itself.
    expect(bot.takeSabiBotRequest()).toBe(false)
    bot.returnFocusFromSabiBot()
    bot.returnFocusFromSabiBot()
    expect(button.focus).toHaveBeenCalledTimes(1)
    stop()
  })
})
