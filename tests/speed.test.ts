import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const posix = (p: string) => p.split(sep).join('/')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name)
    if (statSync(join(ROOT, rel)).isDirectory()) out.push(...sourceFiles(rel))
    else if (/\.tsx?$/.test(name)) out.push(posix(relative(ROOT, join(ROOT, rel))))
  }
  return out
}

const FILES = [...sourceFiles('app'), ...sourceFiles('components')]

/**
 * The database is in Frankfurt. When server code runs anywhere else, every
 * query crosses an ocean and a page that makes ten of them is slow however
 * fast the database is.
 */
describe('server code runs next to the database', () => {
  it('pins Vercel functions to Frankfurt (fra1), where the Supabase project is', () => {
    expect(JSON.parse(read('vercel.json')).regions).toEqual(['fra1'])
  })
})

describe('sign-in state is loaded once per page, not once per component', () => {
  it('useAuth reads the shared store instead of keeping its own copy', () => {
    const hook = read('hooks/useAuth.ts')
    expect(hook).toContain('useSyncExternalStore')
    // The per-component version fetched these inside an effect in every caller.
    expect(hook).not.toMatch(/useEffect\(/)
  })

  it('route guards redirect on the confirmed home route, never the remembered one', () => {
    const guard = read('components/auth/RouteGuard.tsx')
    expect(guard).toContain('confirmedHomeRoute: homeRoute')
    expect(guard).toContain('revalidateHomeRoute()')
  })

  it('accepting a staff invite re-reads the role before moving on', () => {
    expect(read('app/join/team/[token]/page.tsx')).toMatch(/await refresh\(\)\s+router\.push/)
  })

  it('the home-route lookup reports a database error instead of answering "learner"', () => {
    const route = read('app/api/auth/resolve-route/route.ts')
    expect(route).toMatch(/if \(profileResult\.error \|\| membershipResult\.error\) \{[\s\S]*?ApiErrors\.internal/)
  })

  it('the home-route lookup runs its two database reads together', () => {
    expect(read('app/api/auth/resolve-route/route.ts')).toMatch(/Promise\.all\(\[/)
  })
})

describe('opening a lesson downloads one lesson, not the whole course', () => {
  it('the lesson loader keeps the body of the opened lesson only', () => {
    const route = read('app/api/learner/lesson-data/route.ts')
    expect(route).toMatch(/canView && l\.slug === lessonSlug \? l : stripLessonBody\(l\)/)
  })

  it('the chat widget does not look the lesson up until it is opened', () => {
    expect(read('components/chat/sabibot.tsx')).toMatch(/if \(!isOpen\) \{\s+setLessonCtx\(null\)[\s\S]{0,60}?return/)
  })
})

describe('a profile that has not loaded is never saved over the stored one', () => {
  it('the profile page refuses to save, and to start editing, without a loaded profile', () => {
    const page = read('app/profile/page.tsx')
    expect(page).toMatch(/if \(!userProfile\) \{\s+setError\('Your profile has not loaded yet/)
    expect(page).toMatch(/onClick=\{\(\) => setIsEditing\(true\)\}\s+disabled=\{!userProfile\}/)
  })

  it('a message sent straight after opening the chat still carries the lesson', () => {
    expect(read('components/chat/sabibot.tsx')).toContain('lessonCtx?.id ?? (await lessonLookup.current)?.id')
  })
})

describe('one loader for the whole platform', () => {
  it('a click shows the robot loader straight away (app/loading.tsx)', () => {
    expect(read('app/loading.tsx')).toContain('SabiPageLoader')
  })

  it('has a single robot loader: no page keeps its own copy', () => {
    const copies = FILES.filter((path) => path !== 'components/ui/SabiLoader.tsx').filter((path) => {
      const source = read(path)
      return (
        /function (SabiBotLoader|InviteLoader|LoadingFallback)\b/.test(source) ||
        /@keyframes (sabibotPulse|sabiPulse|sabiDot)\b/.test(source)
      )
    })
    expect(copies).toEqual([])
  })

  it('no page fills the screen with a bare spinner while it loads', () => {
    // A full-height wrapper whose only child is a spinner is a page loader:
    // it should be <SabiPageLoader />. Spinners inside buttons are fine.
    const pageSpinner =
      /<div className="[^"]*\bmin-h-screen\b[^"]*">\s*(?:<div[^>]*>\s*)?(?:<Loader2\b[^>]*animate-spin|<div className="[^"]*animate-spin)/
    const offenders = FILES.filter((path) => pageSpinner.test(read(path)))
    expect(offenders).toEqual([])
  })

  it('the chat widget is loaded after the page, not with it', () => {
    const layout = read('components/layout/ConditionalLayout.tsx')
    expect(layout).toMatch(/dynamic\(\(\) => import\('@\/components\/chat\/sabibot'\)/)
    expect(layout).not.toMatch(/^import SabiBot from/m)
  })
})
