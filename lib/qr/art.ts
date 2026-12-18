/**
 * Styled QR codes.
 *
 * One pure function, buildQrArt(), turns a link and a style into flat vector
 * shapes. The same shapes are drawn on a canvas in the browser (preview, PNG
 * download, the certificate PDF) and written as SVG (SVG download, and the
 * tests, which rasterise every style and decode it again).
 *
 * A QR code is printed and photographed, so it is a document, not interface:
 * shapes are free, but every colour is flat and dark on white. What a reader
 * needs is kept exactly:
 *   - every module, data or structure, has its standard value at its centre;
 *   - the corner eyes and the alignment squares are drawn solid;
 *   - the centre mark never touches the code's structure, with one stated
 *     exception: in larger codes it may hide an alignment square near the
 *     middle, always the whole square, never part of one (see planLogo);
 *   - four clear modules all round, with the caption outside them.
 * tests/qr.test.ts checks each of these on rendered pixels and decodes every
 * combination; a shape that breaks one fails CI.
 */
import qrcode from 'qrcode-generator'

export const QR_SHAPES = ['square', 'rounded', 'dots', 'bars', 'diamond', 'star', 'heart'] as const
export const QR_EYES = ['square', 'rounded', 'cut', 'leaf'] as const
export const QR_COLORS = ['ink', 'brand', 'red', 'blue', 'green', 'amber'] as const

export type QrShape = (typeof QR_SHAPES)[number]
export type QrEyes = (typeof QR_EYES)[number]
export type QrColor = (typeof QR_COLORS)[number]

export interface QrStyle {
  shape: QrShape
  eyes: QrEyes
  color: QrColor
  /** The Sabi robot head in the middle. */
  logo: boolean
  /** A caption under the code ("Scan to join"). */
  label: boolean
}

const INK = '#111827'
const RED = '#dc2626'

/** Module colour and eye colour. The product's five colours, dark shades only. */
export const QR_PALETTE: Record<QrColor, { name: string; modules: string; eyes: string }> = {
  ink: { name: 'Ink', modules: INK, eyes: INK },
  brand: { name: 'Sabitek', modules: INK, eyes: RED },
  red: { name: 'Red', modules: RED, eyes: RED },
  blue: { name: 'Blue', modules: '#1d4ed8', eyes: '#1d4ed8' },
  green: { name: 'Green', modules: '#15803d', eyes: '#15803d' },
  amber: { name: 'Amber', modules: '#b45309', eyes: '#b45309' },
}

export const QR_SHAPE_NAMES: Record<QrShape, string> = {
  square: 'Squares',
  rounded: 'Smooth',
  dots: 'Dots',
  bars: 'Bars',
  diamond: 'Diamonds',
  star: 'Stars',
  heart: 'Hearts',
}

export const QR_EYE_NAMES: Record<QrEyes, string> = {
  square: 'Square',
  rounded: 'Rounded',
  cut: 'Cut',
  leaf: 'Leaf',
}

export const QR_PRESETS: { id: string; name: string; style: QrStyle }[] = [
  { id: 'classic', name: 'Classic', style: { shape: 'square', eyes: 'square', color: 'ink', logo: false, label: false } },
  { id: 'smooth', name: 'Smooth', style: { shape: 'rounded', eyes: 'rounded', color: 'brand', logo: false, label: false } },
  { id: 'sabi', name: 'Sabi', style: { shape: 'rounded', eyes: 'rounded', color: 'red', logo: true, label: false } },
  { id: 'bubbles', name: 'Bubbles', style: { shape: 'dots', eyes: 'rounded', color: 'blue', logo: false, label: false } },
  { id: 'rain', name: 'Rain', style: { shape: 'bars', eyes: 'leaf', color: 'green', logo: false, label: false } },
  { id: 'diamonds', name: 'Gems', style: { shape: 'diamond', eyes: 'cut', color: 'amber', logo: false, label: false } },
  { id: 'stars', name: 'Stars', style: { shape: 'star', eyes: 'cut', color: 'brand', logo: false, label: false } },
  { id: 'hearts', name: 'Hearts', style: { shape: 'heart', eyes: 'leaf', color: 'red', logo: false, label: false } },
]

export const DEFAULT_QR_STYLE: QrStyle = QR_PRESETS[1].style

/** The certificate carries a credential and its code is small, so it stays the plain standard code. */
export const CERTIFICATE_QR_STYLE: QrStyle = QR_PRESETS[0].style

/** Reads a style saved in the browser (or anything else untrusted). */
export function parseQrStyle(raw: unknown): QrStyle | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (!QR_SHAPES.includes(r.shape as QrShape)) return null
  if (!QR_EYES.includes(r.eyes as QrEyes)) return null
  if (!QR_COLORS.includes(r.color as QrColor)) return null
  return {
    shape: r.shape as QrShape,
    eyes: r.eyes as QrEyes,
    color: r.color as QrColor,
    logo: r.logo === true,
    label: r.label === true,
  }
}

export function sameQrStyle(a: QrStyle, b: QrStyle): boolean {
  return a.shape === b.shape && a.eyes === b.eyes && a.color === b.color && a.logo === b.logo && a.label === b.label
}

/** A different look each time, from the combinations the tests decode. */
export function randomQrStyle(current: QrStyle, random: () => number = Math.random): QrStyle {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length) % list.length]
  for (let i = 0; i < 20; i++) {
    const next: QrStyle = {
      shape: pick(QR_SHAPES),
      eyes: pick(QR_EYES),
      color: pick(QR_COLORS),
      logo: random() < 0.35,
      label: current.label,
    }
    if (!sameQrStyle(next, current)) return next
  }
  return current
}

export interface QrLayer {
  /** SVG path data, in module units. */
  d: string
  fill: string
  evenOdd?: boolean
  /** Cut off at the edge of the code, so no shape reaches into the quiet zone. */
  clipped?: boolean
}

export interface QrArt {
  /** Size in module units, quiet zone included. */
  width: number
  height: number
  background: string
  layers: QrLayer[]
  label?: { text: string; x: number; y: number; size: number; fill: string }
  /** Modules per side, without the quiet zone. */
  modules: number
  margin: number
  /** The code as plain dark and light modules, [row][column]: what is drawn if the styled drawing cannot be. */
  cells: boolean[][]
  /** The square cleared for the centre mark, in modules, when there is one. */
  logo: LogoZone | null
}

export interface QrArtOptions {
  /** Quiet zone in modules. Readers want 4 around a code that is printed or put on a slide. */
  margin?: number
  labelText?: string
}

// ── The code itself ────────────────────────────────────────────────────────────

const matrixCache = new Map<string, boolean[][]>()

/**
 * The text as UTF-8, one character per byte. The library's own conversion
 * keeps only the low byte of each character, which breaks any link with a
 * letter outside ASCII (a certificate number built from "Ọrọ" for one).
 */
function utf8ByteString(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i])
  return out
}

/** Dark and light modules, [row][column], at error correction level M (15%), Q (25%) or H (30%). */
export function qrMatrix(value: string, level: 'M' | 'Q' | 'H'): boolean[][] {
  const key = level + value
  const hit = matrixCache.get(key)
  if (hit) return hit
  const qr = qrcode(0, level)
  qr.addData(utf8ByteString(value), 'Byte')
  qr.make()
  const n = qr.getModuleCount()
  const rows: boolean[][] = []
  for (let r = 0; r < n; r++) {
    const row: boolean[] = []
    for (let c = 0; c < n; c++) row.push(qr.isDark(r, c))
    rows.push(row)
  }
  if (matrixCache.size > 50) matrixCache.clear()
  matrixCache.set(key, rows)
  return rows
}

/**
 * Centres of the alignment patterns (the small squares inside larger codes)
 * for a code with `n` modules per side. Readers use them to correct for the
 * angle of the camera, so they are drawn solid like the corner eyes instead of
 * in the module shape.
 */
export function alignmentCentres(n: number): number[] {
  const version = (n - 17) / 4
  if (version < 2) return []
  const count = Math.floor(version / 7) + 2
  const step = version === 32 ? 26 : Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2
  const result = [6]
  for (let pos = n - 7; result.length < count; pos -= step) result.splice(1, 0, pos)
  return result
}

/** Centres [row, column] of the alignment patterns a code really has (none under the corner eyes). */
export function alignmentPatterns(n: number): [number, number][] {
  const centres = alignmentCentres(n)
  const out: [number, number][] = []
  for (const r of centres) {
    for (const c of centres) {
      if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) continue
      out.push([r, c])
    }
  }
  return out
}

/**
 * True where a module belongs to the code's fixed structure and not to its
 * data: eyes and their separators, format and version information, the timing
 * lines, the alignment patterns and the dark module.
 */
export function functionModules(n: number): boolean[][] {
  const mask = Array.from({ length: n }, () => new Array<boolean>(n).fill(false))
  const set = (r: number, c: number) => {
    if (r >= 0 && c >= 0 && r < n && c < n) mask[r][c] = true
  }
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 8; j++) {
      set(i, j)
      set(i, n - 1 - j)
      set(n - 1 - i, j)
    }
  }
  for (let i = 0; i < 9; i++) {
    set(8, i)
    set(i, 8)
  }
  for (let i = 0; i < 8; i++) {
    set(8, n - 1 - i)
    set(n - 1 - i, 8)
  }
  for (let i = 0; i < n; i++) {
    set(6, i)
    set(i, 6)
  }
  for (const [r, c] of alignmentPatterns(n)) {
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc)
  }
  if (n >= 45) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        set(i, n - 11 + j)
        set(n - 11 + j, i)
      }
    }
  }
  return mask
}

export interface LogoZone {
  /** First row and column of the cleared square. */
  start: number
  /** Its side, in modules (odd, so it is centred exactly). */
  size: number
  /** Alignment patterns hidden under it, each of them whole. */
  covered: number
}

/**
 * Where the centre mark may go: a centred square, up to about a quarter of the
 * code, that touches none of the code's structure. The one thing it may hide
 * is an alignment pattern near the middle, and then all of it, never a part
 * (readers take their bearings from the ones that remain, above all the one
 * by the corner without an eye). Of the squares that fit, the one hiding the
 * fewest patterns wins, then the largest. Returns null for a code too small
 * to carry a mark.
 */
export function planLogo(n: number): LogoZone | null {
  const mask = functionModules(n)
  const patterns = alignmentPatterns(n)
  let best: LogoZone | null = null
  for (let size = 2 * Math.floor(n * 0.13) + 1; size >= 7; size -= 2) {
    const start = (n - size) / 2
    const end = start + size - 1
    const within = (v: number) => v >= start && v <= end
    // Patterns wholly inside the square; any other structure inside it rules the square out.
    const whole = patterns.filter(([r, c]) => within(r - 2) && within(r + 2) && within(c - 2) && within(c + 2))
    const inWhole = (r: number, c: number) => whole.some(([pr, pc]) => Math.abs(r - pr) <= 2 && Math.abs(c - pc) <= 2)
    let clear = true
    for (let r = start; r <= end && clear; r++) {
      for (let c = start; c <= end; c++) {
        if (mask[r][c] && !inWhole(r, c)) {
          clear = false
          break
        }
      }
    }
    if (clear && (!best || whole.length < best.covered)) best = { start, size, covered: whole.length }
  }
  return best
}

/**
 * The code for a look with a centre mark. The mark hides data, so the code
 * needs strong error correction: H, or Q when that gives a code where the mark
 * hides no alignment pattern (and a smaller code too).
 */
function matrixForLogo(value: string): boolean[][] {
  const high = qrMatrix(value, 'H')
  const highPlan = planLogo(high.length)
  if (highPlan && highPlan.covered === 0) return high
  const quarter = qrMatrix(value, 'Q')
  const quarterPlan = planLogo(quarter.length)
  return quarterPlan && quarterPlan.covered === 0 ? quarter : high
}

// ── Path helpers (module units) ────────────────────────────────────────────────

const f = (v: number) => String(Math.round(v * 1000) / 1000)

function rect(x: number, y: number, w: number, h: number): string {
  return `M${f(x)} ${f(y)}H${f(x + w)}V${f(y + h)}H${f(x)}Z`
}

/** Rounded rectangle with a radius per corner: top-left, top-right, bottom-right, bottom-left. */
function roundRect(x: number, y: number, w: number, h: number, tl: number, tr: number, br: number, bl: number): string {
  const arc = (r: number, ex: number, ey: number) => (r > 0 ? `A${f(r)} ${f(r)} 0 0 1 ${f(ex)} ${f(ey)}` : '')
  return (
    `M${f(x + tl)} ${f(y)}` +
    `H${f(x + w - tr)}` +
    arc(tr, x + w, y + tr) +
    `V${f(y + h - br)}` +
    arc(br, x + w - br, y + h) +
    `H${f(x + bl)}` +
    arc(bl, x, y + h - bl) +
    `V${f(y + tl)}` +
    arc(tl, x + tl, y) +
    'Z'
  )
}

/** Rectangle with its four corners cut off by `cut` along each side. */
function cutRect(x: number, y: number, w: number, h: number, cut: number): string {
  return polygon([
    [x + cut, y],
    [x + w - cut, y],
    [x + w, y + cut],
    [x + w, y + h - cut],
    [x + w - cut, y + h],
    [x + cut, y + h],
    [x, y + h - cut],
    [x, y + cut],
  ])
}

function circle(cx: number, cy: number, r: number): string {
  return `M${f(cx - r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx + r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx - r)} ${f(cy)}Z`
}

function polygon(points: [number, number][]): string {
  return points.map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${f(px)} ${f(py)}`).join('') + 'Z'
}

function star(cx: number, cy: number, outer: number, inner: number): string {
  const points: [number, number][] = []
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? outer : inner
    const angle = (-90 + i * 36) * (Math.PI / 180)
    points.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)])
  }
  return polygon(points)
}

function heart(x: number, y: number): string {
  // Drawn on a unit cell, then enlarged a little around the cell's centre so
  // the middle of the module is well inside the shape.
  const k = 1.16
  const p = (u: number, v: number) => `${f(x + 0.5 + (u - 0.5) * k)} ${f(y + 0.5 + (v - 0.54) * k)}`
  return (
    `M${p(0.5, 0.95)}` +
    `C${p(0.05, 0.66)} ${p(-0.06, 0.3)} ${p(0.22, 0.14)}` +
    `C${p(0.38, 0.06)} ${p(0.5, 0.2)} ${p(0.5, 0.32)}` +
    `C${p(0.5, 0.2)} ${p(0.62, 0.06)} ${p(0.78, 0.14)}` +
    `C${p(1.06, 0.3)} ${p(0.95, 0.66)} ${p(0.5, 0.95)}Z`
  )
}

// ── Modules ───────────────────────────────────────────────────────────────────

/** Neighbouring cells are stretched into each other by this much so no hairline shows between them. */
const SEAM = 0.02

function modulePath(shape: QrShape, dark: (r: number, c: number) => boolean, n: number, ox: number, oy: number): string {
  let d = ''

  if (shape === 'bars') {
    // Each vertical run of dark modules becomes one pill.
    for (let c = 0; c < n; c++) {
      let r = 0
      while (r < n) {
        if (!dark(r, c)) {
          r++
          continue
        }
        let end = r
        while (end + 1 < n && dark(end + 1, c)) end++
        d += roundRect(ox + c + 0.06, oy + r + 0.03, 0.88, end - r + 1 - 0.06, 0.44, 0.44, 0.44, 0.44)
        r = end + 1
      }
    }
    return d
  }

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!dark(r, c)) continue
      const x = ox + c
      const y = oy + r
      switch (shape) {
        case 'square': {
          d += rect(x, y, 1 + (dark(r, c + 1) ? SEAM : 0), 1 + (dark(r + 1, c) ? SEAM : 0))
          break
        }
        case 'rounded': {
          // A corner is rounded only where the shape ends, so runs of modules
          // join into smooth strokes.
          const top = dark(r - 1, c)
          const bottom = dark(r + 1, c)
          const left = dark(r, c - 1)
          const right = dark(r, c + 1)
          const k = 0.5
          d += roundRect(
            x,
            y,
            1 + (right ? SEAM : 0),
            1 + (bottom ? SEAM : 0),
            !top && !left ? k : 0,
            !top && !right ? k : 0,
            !bottom && !right ? k : 0,
            !bottom && !left ? k : 0
          )
          break
        }
        case 'dots':
          d += circle(x + 0.5, y + 0.5, 0.5)
          break
        case 'diamond':
          d += polygon([
            [x + 0.5, y - 0.12],
            [x + 1.12, y + 0.5],
            [x + 0.5, y + 1.12],
            [x - 0.12, y + 0.5],
          ])
          break
        case 'star':
          d += star(x + 0.5, y + 0.53, 0.68, 0.4)
          break
        case 'heart':
          d += heart(x, y)
          break
      }
    }
  }
  return d
}

// ── Eyes ──────────────────────────────────────────────────────────────────────

type Corner = 'tl' | 'tr' | 'bl'

/**
 * One finder pattern: a 7x7 ring, a light 5x5 gap and a 3x3 centre, drawn as
 * three nested outlines filled with the even-odd rule.
 *
 * Corners are rounded or cut only as far as leaves every one of the 49
 * modules with its standard value at its centre: a radius above about 1.7
 * modules, or a cut above 1, would turn a corner module light. So there is no
 * circular eye; a round centre in a rounded ring was tried and read back less
 * reliably than these.
 */
function eyePath(kind: QrEyes, x: number, y: number, corner: Corner): string {
  if (kind === 'square') {
    return rect(x, y, 7, 7) + rect(x + 1, y + 1, 5, 5) + rect(x + 2, y + 2, 3, 3)
  }
  if (kind === 'cut') {
    return cutRect(x, y, 7, 7, 0.9) + cutRect(x + 1, y + 1, 5, 5, 0.7) + cutRect(x + 2, y + 2, 3, 3, 0.7)
  }
  if (kind === 'rounded') {
    return (
      roundRect(x, y, 7, 7, 1.5, 1.5, 1.5, 1.5) +
      roundRect(x + 1, y + 1, 5, 5, 1.2, 1.2, 1.2, 1.2) +
      roundRect(x + 2, y + 2, 3, 3, 0.9, 0.9, 0.9, 0.9)
    )
  }
  // Leaf: the corner that points at the middle of the code stays sharp.
  const radii = (r: number): [number, number, number, number] => {
    const tl = corner === 'tl' ? [r, r, 0, r] : corner === 'tr' ? [r, r, r, 0] : [r, 0, r, r]
    return tl as [number, number, number, number]
  }
  return (
    roundRect(x, y, 7, 7, ...radii(1.5)) +
    roundRect(x + 1, y + 1, 5, 5, ...radii(1.2)) +
    roundRect(x + 2, y + 2, 3, 3, ...radii(1))
  )
}

/** One alignment pattern: a 5x5 ring, a light gap and a single centre module. */
function alignmentPath(kind: QrEyes, cx: number, cy: number): string {
  if (kind === 'square') {
    return rect(cx - 2.5, cy - 2.5, 5, 5) + rect(cx - 1.5, cy - 1.5, 3, 3) + rect(cx - 0.5, cy - 0.5, 1, 1)
  }
  if (kind === 'cut') {
    return cutRect(cx - 2.5, cy - 2.5, 5, 5, 0.8) + cutRect(cx - 1.5, cy - 1.5, 3, 3, 0.5) + rect(cx - 0.5, cy - 0.5, 1, 1)
  }
  return (
    roundRect(cx - 2.5, cy - 2.5, 5, 5, 1.2, 1.2, 1.2, 1.2) +
    roundRect(cx - 1.5, cy - 1.5, 3, 3, 0.7, 0.7, 0.7, 0.7) +
    roundRect(cx - 0.5, cy - 0.5, 1, 1, 0.3, 0.3, 0.3, 0.3)
  )
}

// ── Centre mark ───────────────────────────────────────────────────────────────

/** The robot head of the loader (components/ui/SabiLoader.tsx), on a 24-unit grid. */
function robotHead(x: number, y: number, size: number): { dark: string; light: string } {
  const s = size / 24
  const px = (u: number) => x + u * s
  const py = (v: number) => y + v * s
  const q = (u: number, v: number) => `${f(px(u))} ${f(py(v))}`
  const r = 3 * s
  const dark =
    roundRect(px(4), py(6), 16 * s, 14 * s, r, r, r, r) + rect(px(11), py(2), 2 * s, 4 * s) + circle(px(12), py(2), 2 * s)
  const light =
    circle(px(9), py(11), 2 * s) +
    circle(px(15), py(11), 2 * s) +
    `M${q(8, 14.9)}Q${q(12, 17.6)} ${q(16, 14.9)}Q${q(16.7, 15.4)} ${q(16.3, 16.1)}Q${q(12, 19.1)} ${q(7.7, 16.1)}Q${q(7.3, 15.4)} ${q(8, 14.9)}Z`
  return { dark, light }
}

// ── Putting it together ───────────────────────────────────────────────────────

export function buildQrArt(value: string, style: QrStyle, options: QrArtOptions = {}): QrArt {
  const margin = options.margin ?? 4
  const palette = QR_PALETTE[style.color]

  let matrix = qrMatrix(value, 'M')
  let logo: LogoZone | null = null
  if (style.logo) {
    const strong = matrixForLogo(value)
    logo = planLogo(strong.length)
    // A code too small for a mark is drawn without one.
    if (logo) matrix = strong
  }
  const n = matrix.length

  const inEye = (r: number, c: number) => (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7)

  const zone = logo ? logo.size : 0
  const zoneStart = logo ? logo.start : 0
  const inLogo = (r: number, c: number) =>
    zone > 0 && r >= zoneStart && r < zoneStart + zone && c >= zoneStart && c < zoneStart + zone

  // Every alignment pattern is drawn solid, except one hidden whole by the mark.
  const alignments = alignmentPatterns(n).filter(([r, c]) => !inLogo(r, c))
  const inAlignment = (r: number, c: number) =>
    alignments.some(([ar, ac]) => Math.abs(r - ar) <= 2 && Math.abs(c - ac) <= 2)

  const dark = (r: number, c: number) =>
    r >= 0 &&
    c >= 0 &&
    r < n &&
    c < n &&
    matrix[r][c] &&
    !inEye(r, c) &&
    !inLogo(r, c) &&
    !inAlignment(r, c)

  const layers: QrLayer[] = [
    { d: modulePath(style.shape, dark, n, margin, margin), fill: palette.modules, clipped: true },
  ]

  layers.push({
    d:
      eyePath(style.eyes, margin, margin, 'tl') +
      eyePath(style.eyes, margin + n - 7, margin, 'tr') +
      eyePath(style.eyes, margin, margin + n - 7, 'bl') +
      alignments.map(([r, c]) => alignmentPath(style.eyes, margin + c + 0.5, margin + r + 0.5)).join(''),
    fill: palette.eyes,
    evenOdd: true,
  })

  if (zone > 0) {
    const head = robotHead(margin + zoneStart + 0.6, margin + zoneStart + 0.6, zone - 1.2)
    layers.push({ d: head.dark, fill: palette.eyes })
    layers.push({ d: head.light, fill: '#ffffff' })
  }

  const width = n + margin * 2
  const base = { width, background: '#ffffff', layers, modules: n, margin, cells: matrix, logo }
  const labelText = style.label ? options.labelText?.trim() : ''
  if (!labelText) return { ...base, height: width }

  // The caption sits in a band under the code and its whole quiet zone.
  const size = width * 0.075
  const band = width * 0.12
  return {
    ...base,
    height: width + band,
    label: { text: labelText, x: width / 2, y: width + band * 0.42, size, fill: palette.eyes },
  }
}

const QR_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif'

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The art as a standalone SVG file, `pixels` wide. */
export function qrArtToSvg(art: QrArt, pixels: number): string {
  // Not rounded: a rounded height would stretch the drawing a hair and smear its edges.
  const height = f((pixels * art.height) / art.width)
  const paths = art.layers
    .map(
      (layer) =>
        `<path d="${layer.d}" fill="${layer.fill}"${layer.evenOdd ? ' fill-rule="evenodd"' : ''}${layer.clipped ? ' clip-path="url(#qr-symbol)"' : ''}/>`
    )
    .join('')
  const label = art.label
    ? `<text x="${f(art.label.x)}" y="${f(art.label.y)}" font-family='${QR_FONT}' font-size="${f(art.label.size)}" font-weight="500" text-anchor="middle" dominant-baseline="middle" fill="${art.label.fill}">${escapeXml(art.label.text)}</text>`
    : ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f(art.width)} ${f(art.height)}" preserveAspectRatio="xMinYMin meet" width="${pixels}" height="${height}">` +
    `<defs><clipPath id="qr-symbol"><rect x="${f(art.margin)}" y="${f(art.margin)}" width="${art.modules}" height="${art.modules}"/></clipPath></defs>` +
    `<rect width="${f(art.width)}" height="${f(art.height)}" fill="${art.background}"/>` +
    paths +
    label +
    '</svg>'
  )
}

/**
 * Sizes for a small code shown at `moduleSize` CSS pixels per module on a
 * screen with `density` device pixels per CSS pixel: its width on screen, and
 * the width to draw it at so every module is a whole number of device pixels.
 *
 * A small code scaled by an arbitrary amount is unreliable: at about one and a
 * half pixels per module, whether it reads back depends on where the module
 * edges fall between pixels (62 pixels wide can work where 64 does not).
 */
export function crispQrSize(art: QrArt, moduleSize: number, density: number): { css: number; pixels: number } {
  const perModule = Math.max(1, Math.round(moduleSize * (density > 0 ? density : 1)))
  return { css: art.width * moduleSize, pixels: art.width * perModule }
}

/** Height in pixels of a drawing that is `pixels` wide. */
export function qrArtHeight(art: QrArt, pixels: number): number {
  return Math.round((pixels * art.height) / art.width)
}

function drawStyled(ctx: CanvasRenderingContext2D, art: QrArt, pixels: number): void {
  const scale = pixels / art.width
  ctx.save()
  try {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.clearRect(0, 0, pixels, qrArtHeight(art, pixels))
    ctx.scale(scale, scale)
    ctx.fillStyle = art.background
    ctx.fillRect(0, 0, art.width, art.height)
    for (const layer of art.layers) {
      ctx.fillStyle = layer.fill
      const path = new Path2D(layer.d)
      const rule = layer.evenOdd ? 'evenodd' : 'nonzero'
      if (layer.clipped) {
        ctx.save()
        try {
          const edge = new Path2D()
          edge.rect(art.margin, art.margin, art.modules, art.modules)
          ctx.clip(edge)
          ctx.fill(path, rule)
        } finally {
          ctx.restore()
        }
      } else {
        ctx.fill(path, rule)
      }
    }
    if (art.label) {
      ctx.fillStyle = art.label.fill
      ctx.font = `500 ${art.label.size}px ${QR_FONT}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(art.label.text, art.label.x, art.label.y, art.width - art.margin)
    }
  } finally {
    ctx.restore()
  }
}

/** The same code as plain dark squares on whole pixels, with nothing a browser could fail to draw. */
function drawPlain(ctx: CanvasRenderingContext2D, art: QrArt, pixels: number): void {
  const cell = pixels / art.width
  ctx.save()
  try {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, pixels, qrArtHeight(art, pixels))
    ctx.fillStyle = INK
    for (let r = 0; r < art.modules; r++) {
      for (let c = 0; c < art.modules; c++) {
        if (!art.cells[r][c]) continue
        const x0 = Math.round((art.margin + c) * cell)
        const y0 = Math.round((art.margin + r) * cell)
        const x1 = Math.round((art.margin + c + 1) * cell)
        const y1 = Math.round((art.margin + r + 1) * cell)
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0)
      }
    }
  } finally {
    ctx.restore()
  }
}

/**
 * True when the styled drawing really is on the canvas: the middle of the
 * top-left eye and a handful of dark data modules came out dark. Each is dark
 * at its centre in every look.
 */
function wasDrawn(ctx: CanvasRenderingContext2D, art: QrArt, pixels: number): boolean {
  const darkAt = (row: number, column: number) => {
    const x = Math.floor(((art.margin + column + 0.5) * pixels) / art.width)
    const y = Math.floor(((art.margin + row + 0.5) * pixels) / art.width)
    const [red, green, blue, alpha] = ctx.getImageData(x, y, 1, 1).data
    return alpha > 200 && red + green + blue < 600
  }
  if (!darkAt(3, 3)) return false
  const structure = functionModules(art.modules)
  const zone = art.logo
  let checked = 0
  // Spread over the code: one dark data module from each of a few rows.
  for (let r = 9; r < art.modules - 9 && checked < 5; r += Math.max(1, Math.floor(art.modules / 6))) {
    for (let c = 9; c < art.modules; c++) {
      const inZone = zone && r >= zone.start && r < zone.start + zone.size && c >= zone.start && c < zone.start + zone.size
      if (!art.cells[r][c] || structure[r][c] || inZone) continue
      if (!darkAt(r, c)) return false
      checked++
      break
    }
  }
  return true
}

/**
 * Draws the art on a canvas context that is `pixels` wide. If the styled
 * drawing fails, or leaves the eyes or the modules out (a browser without
 * vector paths on canvas), the code is drawn plain instead, so there is always
 * a code that scans. The context is left as it was found. Returns which one
 * was drawn.
 */
export function drawQrArt(ctx: CanvasRenderingContext2D, art: QrArt, pixels: number): 'styled' | 'plain' {
  try {
    drawStyled(ctx, art, pixels)
    if (wasDrawn(ctx, art, pixels)) return 'styled'
  } catch {
    // Fall through to the plain code.
  }
  drawPlain(ctx, art, pixels)
  return 'plain'
}

/**
 * The code as a PNG data address, drawn off screen (browser only). Used where
 * a file is being made, such as the certificate PDF, so the result does not
 * depend on how large the code happens to be shown on the page.
 */
export function qrPngDataUrl(value: string, style: QrStyle, pixels: number, options: QrArtOptions = {}): string | null {
  if (typeof document === 'undefined' || !value) return null
  try {
    const art = buildQrArt(value, style, options)
    const canvas = document.createElement('canvas')
    canvas.width = pixels
    canvas.height = qrArtHeight(art, pixels)
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    drawQrArt(ctx, art, pixels)
    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}
