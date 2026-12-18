/**
 * Styled QR codes.
 *
 * One pure function, buildQrArt(), turns a link and a style into flat vector
 * shapes. The same shapes are drawn on a canvas in the browser (preview, PNG
 * download, the certificate PDF) and written as SVG (SVG download, and the
 * tests, which rasterise every style and decode it again).
 *
 * A QR code is printed and photographed, so it is a document, not interface:
 * shapes are free, but every colour is flat and dark on white. The reader only
 * needs each module to be dark at its centre and the three corner "eyes" to
 * keep their 1:1:3:1:1 rings, which is what every shape here preserves.
 * tests/qr.test.ts decodes every combination; a shape that stops decoding
 * fails CI.
 */
import qrcode from 'qrcode-generator'

export const QR_SHAPES = ['square', 'rounded', 'dots', 'bars', 'diamond', 'star', 'heart'] as const
export const QR_EYES = ['square', 'rounded', 'circle', 'leaf'] as const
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
  circle: 'Round',
  leaf: 'Leaf',
}

export const QR_PRESETS: { id: string; name: string; style: QrStyle }[] = [
  { id: 'classic', name: 'Classic', style: { shape: 'square', eyes: 'square', color: 'ink', logo: false, label: false } },
  { id: 'smooth', name: 'Smooth', style: { shape: 'rounded', eyes: 'rounded', color: 'brand', logo: false, label: false } },
  { id: 'sabi', name: 'Sabi', style: { shape: 'rounded', eyes: 'rounded', color: 'red', logo: true, label: false } },
  { id: 'bubbles', name: 'Bubbles', style: { shape: 'dots', eyes: 'circle', color: 'blue', logo: false, label: false } },
  { id: 'rain', name: 'Rain', style: { shape: 'bars', eyes: 'rounded', color: 'green', logo: false, label: false } },
  { id: 'diamonds', name: 'Diamonds', style: { shape: 'diamond', eyes: 'leaf', color: 'amber', logo: false, label: false } },
  { id: 'stars', name: 'Stars', style: { shape: 'star', eyes: 'circle', color: 'brand', logo: false, label: false } },
  { id: 'hearts', name: 'Hearts', style: { shape: 'heart', eyes: 'leaf', color: 'red', logo: false, label: false } },
]

export const DEFAULT_QR_STYLE: QrStyle = QR_PRESETS[1].style

/** The certificate carries a credential, so its code stays sober. */
export const CERTIFICATE_QR_STYLE: QrStyle = {
  shape: 'rounded',
  eyes: 'rounded',
  color: 'ink',
  logo: false,
  label: false,
}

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
}

export interface QrArtOptions {
  /** Quiet zone in modules. Readers want 4 around a code that is printed or put on a slide. */
  margin?: number
  labelText?: string
}

// ── The code itself ────────────────────────────────────────────────────────────

const utf8 = qrcode.stringToBytesFuncs?.['UTF-8']

const matrixCache = new Map<string, boolean[][]>()

/** Dark and light modules, [row][column]. A centre mark needs the highest error correction. */
export function qrMatrix(value: string, level: 'M' | 'H'): boolean[][] {
  const key = level + value
  const hit = matrixCache.get(key)
  if (hit) return hit
  if (utf8) qrcode.stringToBytes = utf8
  const qr = qrcode(0, level)
  qr.addData(value, 'Byte')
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
 */
function eyePath(kind: QrEyes, x: number, y: number, corner: Corner): string {
  if (kind === 'square') {
    return rect(x, y, 7, 7) + rect(x + 1, y + 1, 5, 5) + rect(x + 2, y + 2, 3, 3)
  }
  if (kind === 'circle') {
    return circle(x + 3.5, y + 3.5, 3.5) + circle(x + 3.5, y + 3.5, 2.5) + circle(x + 3.5, y + 3.5, 1.5)
  }
  if (kind === 'rounded') {
    return (
      roundRect(x, y, 7, 7, 2.2, 2.2, 2.2, 2.2) +
      roundRect(x + 1, y + 1, 5, 5, 1.3, 1.3, 1.3, 1.3) +
      roundRect(x + 2, y + 2, 3, 3, 0.9, 0.9, 0.9, 0.9)
    )
  }
  // Leaf: the corner that points at the middle of the code stays sharp.
  const radii = (r: number): [number, number, number, number] => {
    const tl = corner === 'tl' ? [r, r, 0, r] : corner === 'tr' ? [r, r, r, 0] : [r, 0, r, r]
    return tl as [number, number, number, number]
  }
  return (
    roundRect(x, y, 7, 7, ...radii(3)) +
    roundRect(x + 1, y + 1, 5, 5, ...radii(2)) +
    roundRect(x + 2, y + 2, 3, 3, ...radii(1.2))
  )
}

/** One alignment pattern: a 5x5 ring, a light gap and a single centre module. */
function alignmentPath(kind: QrEyes, cx: number, cy: number): string {
  if (kind === 'square') {
    return rect(cx - 2.5, cy - 2.5, 5, 5) + rect(cx - 1.5, cy - 1.5, 3, 3) + rect(cx - 0.5, cy - 0.5, 1, 1)
  }
  if (kind === 'circle') {
    return circle(cx, cy, 2.5) + circle(cx, cy, 1.5) + circle(cx, cy, 0.55)
  }
  return (
    roundRect(cx - 2.5, cy - 2.5, 5, 5, 1.4, 1.4, 1.4, 1.4) +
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

/** Side of the square cleared for the centre mark: odd, about a quarter of the code. */
export function logoZone(n: number): number {
  return 2 * Math.floor(n * 0.13) + 1
}

// ── Putting it together ───────────────────────────────────────────────────────

export function buildQrArt(value: string, style: QrStyle, options: QrArtOptions = {}): QrArt {
  const margin = options.margin ?? 4
  const matrix = qrMatrix(value, style.logo ? 'H' : 'M')
  const n = matrix.length
  const palette = QR_PALETTE[style.color]

  const inEye = (r: number, c: number) => (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7)

  const zone = style.logo ? logoZone(n) : 0
  const zoneStart = (n - zone) / 2
  const inLogo = (r: number, c: number) =>
    zone > 0 && r >= zoneStart && r < zoneStart + zone && c >= zoneStart && c < zoneStart + zone

  // Alignment patterns that are whole: not under an eye, not under the mark.
  const centres = alignmentCentres(n)
  const alignments: [number, number][] = []
  for (const r of centres) {
    for (const c of centres) {
      const corners: [number, number][] = [
        [r - 2, c - 2],
        [r - 2, c + 2],
        [r + 2, c - 2],
        [r + 2, c + 2],
      ]
      if (corners.some(([cr, cc]) => inEye(cr, cc) || inLogo(cr, cc))) continue
      alignments.push([r, c])
    }
  }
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

  const layers: QrLayer[] = [{ d: modulePath(style.shape, dark, n, margin, margin), fill: palette.modules }]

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
  const labelText = style.label ? options.labelText?.trim() : ''
  if (!labelText) {
    return { width, height: width, background: '#ffffff', layers, modules: n, margin }
  }

  // The caption sits in a band under the code, inside the same white card.
  const size = width * 0.075
  const band = width * 0.13
  return {
    width,
    height: width - margin * 0.5 + band,
    background: '#ffffff',
    layers,
    label: { text: labelText, x: width / 2, y: width - margin * 0.5 + band * 0.42, size, fill: palette.eyes },
    modules: n,
    margin,
  }
}

const QR_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif'

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The art as a standalone SVG file, `pixels` wide. */
export function qrArtToSvg(art: QrArt, pixels: number): string {
  const height = Math.round((pixels * art.height) / art.width)
  const paths = art.layers
    .map((layer) => `<path d="${layer.d}" fill="${layer.fill}"${layer.evenOdd ? ' fill-rule="evenodd"' : ''}/>`)
    .join('')
  const label = art.label
    ? `<text x="${f(art.label.x)}" y="${f(art.label.y)}" font-family='${QR_FONT}' font-size="${f(art.label.size)}" font-weight="500" text-anchor="middle" dominant-baseline="middle" fill="${art.label.fill}">${escapeXml(art.label.text)}</text>`
    : ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f(art.width)} ${f(art.height)}" width="${pixels}" height="${height}">` +
    `<rect width="${f(art.width)}" height="${f(art.height)}" fill="${art.background}"/>` +
    paths +
    label +
    '</svg>'
  )
}

/** Height in pixels of a drawing that is `pixels` wide. */
export function qrArtHeight(art: QrArt, pixels: number): number {
  return Math.round((pixels * art.height) / art.width)
}

/** Draws the art on a canvas context that is `pixels` wide. */
export function drawQrArt(ctx: CanvasRenderingContext2D, art: QrArt, pixels: number): void {
  const scale = pixels / art.width
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, pixels, qrArtHeight(art, pixels))
  ctx.scale(scale, scale)
  ctx.fillStyle = art.background
  ctx.fillRect(0, 0, art.width, art.height)
  for (const layer of art.layers) {
    ctx.fillStyle = layer.fill
    ctx.fill(new Path2D(layer.d), layer.evenOdd ? 'evenodd' : 'nonzero')
  }
  if (art.label) {
    ctx.fillStyle = art.label.fill
    ctx.font = `500 ${art.label.size}px ${QR_FONT}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(art.label.text, art.label.x, art.label.y, art.width - art.margin)
  }
  ctx.restore()
}
