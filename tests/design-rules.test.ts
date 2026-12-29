import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import colors from 'tailwindcss/colors'
import { describe, expect, it } from 'vitest'

/**
 * Keeps the interface to the rules in docs/design-rules.md. Each test scans
 * every component and page for one kind of class the rules do not allow, and
 * names the file and line if it finds one.
 */

const ROOT = join(__dirname, '..')
const posix = (p: string) => p.split(sep).join('/')

function sourceFiles(dir: string, out: string[] = [], kind = /\.tsx?$/): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out, kind)
    else if (kind.test(name)) out.push(full)
  }
  return out
}

const load = (dirs: string[], kind?: RegExp) =>
  dirs
    .flatMap((dir) => sourceFiles(join(ROOT, dir), [], kind))
    .map((full) => ({ path: posix(relative(ROOT, full)), lines: readFileSync(full, 'utf8').split('\n') }))

/**
 * Files drawn to the new rules ("The shell" in docs/design-rules.md). The
 * questions page moved into the shell with its old content, so it stays with
 * the old rules until it is redrawn.
 */
const SHELL_DIRS = ['components/shell/', 'components/instructor-home/', 'app/instructor/(shell)/']
const inShell = (path: string) =>
  SHELL_DIRS.some((dir) => path.startsWith(dir)) && path !== 'app/instructor/(shell)/questions/page.tsx'

const FILES = load(['app', 'components'])
  .filter((file) => !inShell(file.path))
  // Social preview images and the emails sent by server routes are documents,
  // not interface.
  .filter((file) => !file.path.endsWith('opengraph-image.tsx') && !file.path.startsWith('app/api/'))

// Class names also live in shared constants (status colours and the like).
// The theme produces no CSS for a colour or weight outside it, so those are
// checked too.
const SHARED = load(['types', 'hooks'])

const isSabiQuiz = (path: string) => path.includes('/sabiquiz/')

function offenders(
  pattern: RegExp,
  options: {
    skipFile?: (path: string) => boolean
    skipLine?: (line: string) => boolean
    files?: typeof FILES
  } = {}
): string[] {
  const found: string[] = []
  for (const file of options.files ?? FILES) {
    if (options.skipFile?.(file.path)) continue
    file.lines.forEach((line, index) => {
      if (options.skipLine?.(line)) return
      const match = line.match(pattern)
      if (match) found.push(`${file.path}:${index + 1}  ${match[0]}`)
    })
  }
  return found
}

const PROPS =
  '(?:bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|from|via|to|shadow|fill|stroke|divide|outline|decoration|placeholder|caret|accent)'
const OFF_PALETTE_HUES = [
  'rose',
  'pink',
  'fuchsia',
  'purple',
  'violet',
  'indigo',
  'sky',
  'cyan',
  'teal',
  'emerald',
  'lime',
  'yellow',
  'orange',
  'slate',
  'zinc',
  'neutral',
  'stone',
] as const
const OFF_PALETTE = `(?:${OFF_PALETTE_HUES.join('|')})`

// The same hues written as hex codes, as charts and inline SVG do.
const OFF_PALETTE_HEX = new Set(
  OFF_PALETTE_HUES.flatMap((hue) => Object.values(colors[hue] as Record<string, string>)).map((hex) =>
    hex.toLowerCase()
  )
)

describe('design rules', () => {
  it('has files to check', () => {
    expect(FILES.length).toBeGreaterThan(100)
    expect(SHARED.length).toBeGreaterThan(0)
  })

  it('1. uses no gradients (a black fade over a photo is the one exception)', () => {
    expect(
      offenders(/\bbg-gradient-to-[a-z]+/, { skipLine: (line) => /\bfrom-black\b/.test(line) })
    ).toEqual([])
    expect(
      offenders(/(?:linear|radial|conic)-gradient\(/, {
        // The quiz race track is a two-colour progress bar, not decoration.
        skipFile: isSabiQuiz,
      })
    ).toEqual([])
    expect(offenders(/<(?:linear|radial)Gradient\b/)).toEqual([])
  })

  it('2. uses no blur and no shadow larger than shadow-sm', () => {
    expect(offenders(/\bbackdrop-(?:blur|saturate)\b/)).toEqual([])
    expect(offenders(/(?<![\w-])blur-(?:sm|md|lg|xl|2xl|3xl|\[)/)).toEqual([])
    expect(offenders(/(?<![\w-])(?:drop-)?shadow-(?:md|lg|xl|2xl|\[)/)).toEqual([])
    // A bare `shadow` is one step larger than `shadow-sm`.
    expect(
      offenders(/(?<=[\s"'`:])shadow(?=[\s"'`])/, { skipLine: (line) => /[sS]hadow\s*[:=]/.test(line) })
    ).toEqual([])
  })

  it('3. stays inside the five-colour palette', () => {
    const offPaletteClass = new RegExp(`\\b${PROPS}-${OFF_PALETTE}-\\d{2,3}\\b`)
    expect(offenders(offPaletteClass)).toEqual([])
    expect(offenders(offPaletteClass, { files: SHARED })).toEqual([])

    const offPaletteHex: string[] = []
    for (const file of FILES) {
      file.lines.forEach((line, index) => {
        for (const match of line.matchAll(/#[0-9a-fA-F]{6}\b/g)) {
          if (OFF_PALETTE_HEX.has(match[0].toLowerCase())) {
            offPaletteHex.push(`${file.path}:${index + 1}  ${match[0]}`)
          }
        }
      })
    }
    expect(offPaletteHex).toEqual([])
  })

  it('4. uses only the 400 and 500 font weights', () => {
    const heavyOrLight = /\bfont-(?:thin|extralight|light|semibold|bold|extrabold|black)\b/
    expect(offenders(heavyOrLight)).toEqual([])
    expect(offenders(heavyOrLight, { files: SHARED })).toEqual([])
  })

  it('5. keeps padding, margin and gap on the 4px grid', () => {
    expect(
      offenders(
        /(?<!\w)(?:p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y)-(?:0\.5|1\.5|2\.5|3\.5)(?![\w.])/
      )
    ).toEqual([])
  })

  it('6. rounds corners by at most 12px', () => {
    expect(offenders(/\brounded(?:-[trblse]{1,2})?-(?:2xl|3xl|\[)/)).toEqual([])
  })

  it('7. does not bounce, ping, float or zoom on hover', () => {
    // Only animations that tell the user something are allowed: loading, an
    // error shake, and content arriving or leaving.
    expect(
      offenders(/\banimate-(?!(?:spin|pulse|in|out|none|shake|fade\w*|slide\w*)(?![\w-]))[a-z][\w-]*/)
    ).toEqual([])
    expect(offenders(/\bhover:-?scale-\d/)).toEqual([])
  })

  it('8. uses icons, not emojis', () => {
    expect(offenders(/[\u{1F300}-\u{1FAFF}]|[✅❌✨⭐]/u, { skipFile: isSabiQuiz })).toEqual([])
  })
})

describe('design rules: the shell', () => {
  const TOKENS = 'components/shell/tokens.module.css'
  const CODE = load(['app', 'components']).filter((file) => inShell(file.path))
  const STYLES = load(['app', 'components'], /\.css$/).filter((file) => inShell(file.path))
  const withoutTokens = STYLES.filter((file) => file.path !== TOKENS)
  const css = (pattern: RegExp, files = STYLES) => offenders(pattern, { files })
  const code = (pattern: RegExp) => offenders(pattern, { files: CODE })

  it('has files to check', () => {
    expect(CODE.length).toBeGreaterThan(15)
    expect(STYLES.map((file) => file.path)).toContain(TOKENS)
  })

  it('writes colours only in the tokens file, and only the agreed ones', () => {
    const colour = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(/
    expect(css(colour, withoutTokens)).toEqual([])
    expect(code(colour)).toEqual([])
    const tokens = STYLES.find((file) => file.path === TOKENS)!.lines.join('\n')
    expect([...new Set(tokens.match(/#[0-9a-f]{6}\b/g))].sort()).toEqual(
      [
        '#ffffff', '#f6f6ef', '#ebf2ef', '#132c30', '#4c6060', '#dc2626', '#9f2130',
        '#006553', '#854a00', '#b96a00', '#1550aa', '#738482', '#d4dad6',
      ].sort()
    )
  })

  it('uses its own style sheets, not Tailwind classes', () => {
    expect(code(/className="/)).toEqual([])
  })

  it('keeps red for the main button and the opening', () => {
    const reds = STYLES.flatMap((file) => {
      let selector = ''
      return file.lines.flatMap((line) => {
        if (/\{\s*$/.test(line)) selector = line.replace('{', '').trim()
        return /var\(--red\)/.test(line) ? [selector] : []
      })
    })
    expect(reds.sort()).toEqual(['.opening path', '.primary'])
  })

  it('has no gradient, no blur, and one shadow, for layers', () => {
    expect(css(/gradient\(|backdrop-filter|filter:|blur\(/)).toEqual([])
    const shadows = css(/box-shadow:.*/).filter((found) => !/var\(--layer-shadow\)|inset 3px 0 0/.test(found))
    expect(shadows).toEqual([])
  })

  it('sets upright type of 13px or more, in 400, 600 and 700', () => {
    expect(css(/font-style:\s*italic|text-transform:\s*uppercase/)).toEqual([])
    expect(css(/font-weight:\s*(?!400|600|700)\S+/)).toEqual([])
    const small = STYLES.flatMap((file) =>
      file.lines.flatMap((line) => {
        const size = line.match(/font-size:\s*([\d.]+)(rem|px)/)
        return size && Number(size[1]) * (size[2] === 'rem' ? 16 : 1) < 13 ? [`${file.path} ${line.trim()}`] : []
      })
    )
    expect(small).toEqual([])
  })

  it('moves only transform and opacity', () => {
    expect(css(/transition:\s*(?!transform|opacity)\S+/)).toEqual([])
    for (const file of STYLES) {
      for (const frames of file.lines.join('\n').matchAll(/@keyframes[^{]*\{([\s\S]*?)\n\}/g)) {
        const properties = [...frames[1].matchAll(/^\s+([a-z-]+):/gm)].map((match) => match[1])
        expect(properties.filter((name) => name !== 'opacity' && name !== 'transform')).toEqual([])
      }
    }
  })

  it('draws no symbols but its own eight', () => {
    expect(code(/lucide-react|[\u{1F300}-\u{1FAFF}]/u)).toEqual([])
    const icons = CODE.find((file) => file.path.endsWith('icons.tsx'))!.lines.join('\n')
    expect(icons.match(/^ {2}(\w+): 'M/gm)).toHaveLength(8)
  })

  it('writes plain British English without dashes', () => {
    expect(code(/[\u2013\u2014]/)).toEqual([])
  })
})
