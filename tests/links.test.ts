import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/** Every link to a page of this site must lead to a page that exists. */

const ROOT = join(__dirname, '..')
const posix = (p: string) => p.split(sep).join('/')

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) files(full, out)
    else out.push(full)
  }
  return out
}

const appFiles = files(join(ROOT, 'app'))

/** Each page or route handler as its path segments, without (groups). */
const routes = appFiles
  .map((f) => posix(relative(join(ROOT, 'app'), f)))
  .filter((f) => /(?:^|\/)(?:page\.tsx|route\.ts)$/.test(f))
  .map((f) => f.split('/').slice(0, -1).filter((s) => !/^\(.*\)$/.test(s)))

/** `*` stands for a part of the link that is only known when the page runs. */
function leadsSomewhere(path: string): boolean {
  if (existsSync(join(ROOT, 'public', path))) return true
  const parts = path.split('/').filter(Boolean)
  return routes.some(
    (route) =>
      route.length === parts.length &&
      route.every((segment, i) => segment === parts[i] || segment.startsWith('[') || parts[i].includes('*'))
  )
}

// href="/x"  href={`/x/${y}`}  href: '/x'  router.push('/x')  window.open(`/x`)
const LINK = /(?:href(?:=\{?|:\s*)|(?:router\.(?:push|replace)|window\.open|redirect)\(\s*)(?:"(\/[^"]*)"|'(\/[^']*)'|`(\/[^`]*)`)/g

function links(source: string): string[] {
  return [...source.matchAll(LINK)].map((m) =>
    (m[1] ?? m[2] ?? m[3]).replace(/\$\{[^}]*\}/g, '*').replace(/[?#].*$/, '')
  )
}

/** Each link once, with the files it is in. Read before the tests run, like tests/design-rules.test.ts. */
const LINKED_FROM = new Map<string, string[]>()
for (const file of [...appFiles, ...files(join(ROOT, 'components')), ...files(join(ROOT, 'lib'))]) {
  if (!/\.tsx?$/.test(file) || file.includes('node_modules')) continue
  for (const link of new Set(links(readFileSync(file, 'utf8')))) {
    LINKED_FROM.set(link, [...(LINKED_FROM.get(link) ?? []), posix(relative(ROOT, file))])
  }
}

describe('links inside the site', () => {
  it('understands the ways a link is written', () => {
    expect(
      links("<a href=\"/a\"> <Link href={`/b/${id}/edit`}> { href: '/c?x=1' } router.push('/d#top')")
    ).toEqual(['/a', '/b/*/edit', '/c', '/d'])
    expect(leadsSomewhere('/auth/login')).toBe(true)
    expect(leadsSomewhere('/institution/programs/*')).toBe(true)
    expect(leadsSomewhere('/institution/programs/*/edit')).toBe(false)
    expect(leadsSomewhere('/my-courses')).toBe(false)
  })

  it('all lead to a page that exists', () => {
    const dead = [...LINKED_FROM]
      .filter(([link]) => !leadsSomewhere(link))
      .map(([link, from]) => `${link}  linked from ${from.join(', ')}`)
    expect(LINKED_FROM.size).toBeGreaterThan(50)
    expect(dead).toEqual([])
  })
})
