import { createHash } from 'node:crypto'
import { createCanvas, Path2D as CanvasPath2D } from '@napi-rs/canvas'
import jsQR from 'jsqr'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CERTIFICATE_QR_STYLE,
  DEFAULT_QR_STYLE,
  QR_COLORS,
  QR_EYES,
  QR_PRESETS,
  QR_SHAPES,
  alignmentCentres,
  alignmentPatterns,
  buildQrArt,
  crispQrSize,
  drawQrArt,
  functionModules,
  parseQrStyle,
  planLogo,
  qrArtHeight,
  qrArtToSvg,
  qrMatrix,
  qrPngDataUrl,
  randomQrStyle,
  sameQrStyle,
  type QrArt,
  type QrStyle,
} from '@/lib/qr/art'

/**
 * A QR code that looks good and does not scan is worse than a plain one.
 *
 * Every look is drawn both ways the app draws it (as SVG, and on a real canvas
 * with the app's own drawing code), turned into pixels and read back with a
 * decoder. The structure a reader relies on is checked on the pixels too:
 * every module has its standard value at its centre, the quiet zone is empty,
 * and the centre mark touches nothing it should not.
 *
 * Not covered here: a phone camera, a printed page, and the small thumbnails
 * in the look picker (they show the look; nobody scans them).
 */

const INVITE = 'https://www.sabitek.app/join/7f3c9a1e5b2d4f60a8c1e9d3b7f2a4c6'
/** Shaped like the real ones, and the same in every run. */
const secretFor = (value: string) =>
  createHash('sha256').update(value).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5')
const CERTIFICATE = 'https://www.sabitek.app/verify/SABITEK-AI-1760000000000'
const LANDING = 'https://www.sabitek.app/c/federal-government-college-abuja-jss2-ai-literacy'
const LINKS = [INVITE, CERTIFICATE, LANDING]

type Pixels = { data: Uint8ClampedArray; width: number; height: number }

const read = (image: Pixels) => jsQR(image.data, image.width, image.height)?.data ?? null

async function pixelsOf(image: ReturnType<typeof sharp>): Promise<Pixels> {
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height }
}

interface Shot {
  margin?: number
  blur?: number
  /** Put the image on a dark page, as on a slide. */
  dark?: boolean
  /** Scale the drawing down to this width, as the browser does when a large canvas is shown small. */
  shownAt?: number
}

function svgImage(art: QrArt, pixels: number, shot: Shot = {}): ReturnType<typeof sharp> {
  let image = sharp(Buffer.from(qrArtToSvg(art, pixels)))
  if (shot.shownAt) image = image.resize({ width: shot.shownAt })
  if (shot.dark) image = image.extend({ top: 40, bottom: 40, left: 40, right: 40, background: '#111827' })
  if (shot.blur) image = image.blur(shot.blur)
  return image
}

const artOf = (value: string, style: QrStyle, shot: Shot = {}) =>
  buildQrArt(value, style, { margin: shot.margin, labelText: 'Scan to join' })

const decode = async (value: string, style: QrStyle, pixels: number, shot: Shot = {}) =>
  read(await pixelsOf(svgImage(artOf(value, style, shot), pixels, shot)))

/** The app's own canvas drawing, on a real canvas. */
function canvasPixels(art: QrArt, pixels: number): { image: Pixels; drew: 'styled' | 'plain' } {
  const height = qrArtHeight(art, pixels)
  const canvas = createCanvas(pixels, height)
  const ctx = canvas.getContext('2d')
  const drew = drawQrArt(ctx as unknown as CanvasRenderingContext2D, art, pixels)
  const { data } = ctx.getImageData(0, 0, pixels, height)
  return { image: { data: new Uint8ClampedArray(data), width: pixels, height }, drew }
}

/** The real canvas drawing, scaled down to the width it is shown at, on a white page. */
async function canvasShownAt(
  art: QrArt,
  drawn: number,
  shownAt: number,
  frame: { white?: number; kernel?: 'lanczos3' | 'linear' } = {}
): Promise<string | null> {
  const { image, drew } = canvasPixels(art, drawn)
  if (drew !== 'styled') return null
  const white = frame.white ?? 4
  const shown = sharp(Buffer.from(image.data.buffer), { raw: { width: image.width, height: image.height, channels: 4 } })
    .resize({ width: shownAt, kernel: frame.kernel ?? 'lanczos3' })
    .extend({ top: white, bottom: white, left: white, right: white, background: '#ffffff' })
  return read(await pixelsOf(shown))
}

const name = (s: QrStyle) => `${s.shape}/${s.eyes}/${s.color}${s.logo ? '/robot' : ''}${s.label ? '/caption' : ''}`

const everyLook = (): QrStyle[] => {
  const looks: QrStyle[] = []
  for (const shape of QR_SHAPES)
    for (const eyes of QR_EYES)
      for (const color of QR_COLORS)
        for (const logo of [false, true]) for (const label of [false, true]) looks.push({ shape, eyes, color, logo, label })
  return looks
}

const isDark = (image: Pixels, x: number, y: number) => {
  const i = (Math.floor(y) * image.width + Math.floor(x)) * 4
  return image.data[i] * 0.2126 + image.data[i + 1] * 0.7152 + image.data[i + 2] * 0.0722 < 140
}

const isWhite = (image: Pixels, x: number, y: number) => {
  const i = (y * image.width + x) * 4
  return image.data[i] >= 250 && image.data[i + 1] >= 250 && image.data[i + 2] >= 250
}

beforeEach(() => {
  vi.stubGlobal('Path2D', CanvasPath2D)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

// Drawing and reading hundreds of pictures takes longer on a busy computer.
vi.setConfig({ testTimeout: 30_000 })

describe('every look still scans', () => {
  it('each preset decodes from thumbnail to print size', async () => {
    for (const preset of QR_PRESETS) {
      for (const pixels of [160, 240, 720, 1600]) {
        expect(await decode(INVITE, preset.style, pixels), `${preset.name} at ${pixels}px`).toBe(INVITE)
      }
    }
  })

  it('each preset decodes slightly out of focus', async () => {
    for (const preset of QR_PRESETS) {
      expect(await decode(INVITE, preset.style, 320, { blur: 1.2 }), preset.name).toBe(INVITE)
    }
  })

  it('all 672 looks decode: every shape, corner and colour, with and without the robot and the caption', async () => {
    const looks = everyLook()
    expect(looks).toHaveLength(672)
    const failures: string[] = []
    for (const style of looks) {
      if ((await decode(INVITE, style, 280)) !== INVITE) failures.push(name(style))
    }
    expect(failures).toEqual([])
  }, 240_000)

  it('links of every length the app makes decode in every shape', async () => {
    const failures: string[] = []
    const base = 'https://www.sabitek.app/c/' + 'federal-government-college-'.repeat(8)
    for (const value of [...LINKS, base.slice(0, 30), base.slice(0, 100), base.slice(0, 150)]) {
      for (const shape of QR_SHAPES) {
        for (const logo of [false, true]) {
          const style: QrStyle = { shape, eyes: 'leaf', color: 'amber', logo, label: true }
          if ((await decode(value, style, 600)) !== value) failures.push(`${name(style)} ${value.length} characters`)
        }
      }
    }
    expect(failures).toEqual([])
  }, 120_000)

  it('letters outside ASCII survive', async () => {
    // A certificate number is built from the first letters of the course title.
    for (const value of [
      'https://www.sabitek.app/verify/SABITEK-ỌA-1760000000000',
      'https://www.sabitek.app/verify/SABITEK-ĀB-1760000000000',
      'https://www.sabitek.app/verify/SABITEK-%E1%BB%8CA-1760000000000',
      'https://www.sabitek.app/c/école-ñandú-学校',
    ]) {
      expect(await decode(value, CERTIFICATE_QR_STYLE, 400), value).toBe(value)
      expect(await decode(value, QR_PRESETS[2].style, 400), value).toBe(value)
    }
  })

  it('the downloaded image still scans on a dark background', async () => {
    for (const preset of QR_PRESETS) {
      for (const label of [false, true]) {
        expect(await decode(INVITE, { ...preset.style, label }, 400, { dark: true }), preset.name).toBe(INVITE)
      }
    }
  })
})

describe('as shown on screen', () => {
  it('the invite code decodes at the size it is shown (720 pixels drawn, 240 shown)', async () => {
    const failures: string[] = []
    for (const style of everyLook()) {
      if ((await decode(INVITE, style, 720, { shownAt: 240 })) !== INVITE) failures.push(name(style))
    }
    expect(failures).toEqual([])
  }, 240_000)

  it('the certificate code decodes as shown, on every kind of screen, for many certificate numbers', async () => {
    const failures: string[] = []
    const values: string[] = []
    // A short abbreviation, the longest, the fallback, and an older number with a letter outside ASCII.
    for (const letters of ['AI', 'ABCDE', 'COURSE', '%E1%BB%8CA']) {
      for (let i = 0; i < 25; i++) values.push(`https://www.sabitek.app/verify/SABITEK-${letters}-${1760000000000 + i * 7919333}`)
    }
    // With the secret each certificate's own link carries.
    for (const value of values.slice()) values.push(`${value}?t=${secretFor(value)}`)
    // One that failed when the code was simply scaled to 112 pixels.
    values.push('https://www.sabitek.app/verify/SABITEK-%E1%BB%8CA-1760451401981')

    // As on the certificate page: two CSS pixels per module on phones, three from the `sm` width up.
    //
    // The decoder used here has isolated blind spots: one clean image, eight pixels to a module,
    // read back in 81 of 90 framings and not in the other 9. A camera never sees one exact framing,
    // so a code passes if it is read in any of three (the white around it varies). First-framing
    // misses are counted for each size and screen density on its own and kept to 2 in 100, so that
    // a real problem, which fails nearly every code at one size, still fails here.
    const missesBySize: string[] = []
    for (const [moduleSize, margin] of [[2, 1], [3, 2]]) {
      for (const density of [1, 1.25, 1.5, 2, 2.625, 3]) {
        let firstFramingMisses = 0
        for (const value of values) {
          const art = buildQrArt(value, CERTIFICATE_QR_STYLE, { margin })
          const { css, pixels } = crispQrSize(art, moduleSize, density)
          // The browser shows the canvas at this many device pixels, smoothing with a linear filter.
          const shown = Math.round(css * density)
          let seen = false
          for (const white of [4, 8, 12]) {
            if ((await canvasShownAt(art, pixels, shown, { white, kernel: 'linear' })) === value) {
              seen = true
              break
            }
            if (white === 4) firstFramingMisses++
          }
          if (!seen) failures.push(`${value}: ${moduleSize}px modules at density ${density}`)
        }
        if (firstFramingMisses > values.length / 50) missesBySize.push(`${moduleSize}px modules at density ${density}: ${firstFramingMisses} of ${values.length}`)
      }
    }
    expect(failures).toEqual([])
    expect(missesBySize).toEqual([])
  }, 180_000)

  it('sizes a small code in whole device pixels per module', () => {
    const art = buildQrArt(CERTIFICATE, CERTIFICATE_QR_STYLE, { margin: 1 })
    expect(art.width).toBe(35)
    // Two CSS pixels per module: 70 pixels wide, which fits a column of a 320-pixel screen.
    expect(crispQrSize(art, 2, 1)).toEqual({ css: 70, pixels: 70 })
    expect(crispQrSize(art, 2, 2)).toEqual({ css: 70, pixels: 140 })
    expect(crispQrSize(art, 2, 2.625)).toEqual({ css: 70, pixels: 175 })
    expect(crispQrSize(art, 3, 1.5)).toEqual({ css: 105, pixels: 175 })
    // Never less than one pixel per module, whatever the browser reports.
    expect(crispQrSize(art, 2, 0)).toEqual({ css: 70, pixels: 70 })
    for (const density of [1, 1.1, 1.25, 1.5, 1.75, 2, 2.625, 3, 3.5]) {
      const { pixels } = crispQrSize(art, 2, density)
      expect(pixels % art.width).toBe(0)
    }
  })

  it('the certificate PDF gets its own image, with the quiet zone, that decodes', async () => {
    // The helper asks the page for a canvas; give it a real one.
    vi.stubGlobal('document', { createElement: () => createCanvas(1, 1) })
    for (const letters of ['AI', 'ABCDE', '%E1%BB%8CA']) {
      const value = `https://www.sabitek.app/verify/SABITEK-${letters}-1760000000000?t=7f3c9a1e-5b2d-4f60-a8c1-e9d3b7f2a4c6`
      const address = qrPngDataUrl(value, CERTIFICATE_QR_STYLE, 600, { margin: 4 })
      expect(address?.startsWith('data:image/png;base64,')).toBe(true)
      const image = await pixelsOf(sharp(Buffer.from(address!.split(',')[1], 'base64')))
      expect([image.width, image.height]).toEqual([600, 600])
      expect(read(image)).toBe(value)
      // Four clear modules: the outer band of the image is white.
      const band = Math.floor((4 * 600) / buildQrArt(value, CERTIFICATE_QR_STYLE).width) - 1
      for (let i = 0; i < 600; i += 7) {
        for (const [x, y] of [[i, band], [band, i], [i, 599 - band], [599 - band, i]]) expect(isWhite(image, x, y)).toBe(true)
      }
    }
    // An empty link has no image, and neither does anything outside a browser.
    expect(qrPngDataUrl('', CERTIFICATE_QR_STYLE, 600)).toBeNull()
    vi.stubGlobal('document', undefined)
    expect(qrPngDataUrl(INVITE, CERTIFICATE_QR_STYLE, 600)).toBeNull()
  })
})

describe('the canvas drawing the browser uses', () => {
  it('draws every preset styled, and it decodes', () => {
    for (const preset of QR_PRESETS) {
      for (const label of [false, true]) {
        for (const pixels of [240, 720, 1600]) {
          const { image, drew } = canvasPixels(artOf(INVITE, { ...preset.style, label }), pixels)
          expect(drew, preset.name).toBe('styled')
          expect(read(image), `${preset.name} at ${pixels}px`).toBe(INVITE)
        }
      }
    }
  }, 60_000)

  it('all 672 looks are drawn styled on the canvas and decode', () => {
    const failures: string[] = []
    for (const style of everyLook()) {
      const { image, drew } = canvasPixels(artOf(INVITE, style), 480)
      if (drew !== 'styled' || read(image) !== INVITE) failures.push(`${name(style)} (${drew})`)
    }
    expect(failures).toEqual([])
  }, 240_000)

  it('all 672 looks decode from the canvas at the size it is shown (720 drawn, 240 shown)', async () => {
    const failures: string[] = []
    for (const style of everyLook()) {
      if ((await canvasShownAt(artOf(INVITE, style), 720, 240)) !== INVITE) failures.push(name(style))
    }
    expect(failures).toEqual([])
  }, 240_000)

  it('falls back to a plain code that scans when vector paths are not available', () => {
    vi.stubGlobal('Path2D', undefined)
    for (const preset of QR_PRESETS) {
      const { image, drew } = canvasPixels(artOf(INVITE, { ...preset.style, label: true }), 480)
      expect(drew).toBe('plain')
      expect(read(image), preset.name).toBe(INVITE)
    }
  })

  it('falls back when the browser accepts a path and draws nothing', () => {
    // Old browsers took the constructor's argument and ignored it.
    vi.stubGlobal(
      'Path2D',
      class extends CanvasPath2D {
        constructor() {
          super()
        }
      }
    )
    const { image, drew } = canvasPixels(artOf(INVITE, QR_PRESETS[6].style), 480)
    expect(drew).toBe('plain')
    expect(read(image)).toBe(INVITE)
  })

  describe('when part of the drawing fails', () => {
    const look: QrStyle = { ...QR_PRESETS[6].style, logo: true, label: true }

    /** Draws with the page's own state set first, and one `fill` call made to misbehave. */
    function drawWith(misbehave: (call: number) => 'skip' | 'throw' | null) {
      const art = artOf(INVITE, look)
      const canvas = createCanvas(480, qrArtHeight(art, 480))
      const ctx = canvas.getContext('2d')
      // A state the page saved earlier, then the state it is drawing with now.
      ctx.setTransform(3, 0, 0, 3, 1, 1)
      ctx.save()
      ctx.setTransform(2, 0, 0, 2, 5, 7)
      const fill = ctx.fill.bind(ctx) as (...args: unknown[]) => void
      let calls = 0
      ;(ctx as unknown as { fill: (...args: unknown[]) => void }).fill = (...args) => {
        const what = misbehave(++calls)
        if (what === 'throw') throw new Error('this browser cannot fill that')
        if (what === 'skip') return
        fill(...args)
      }
      const drew = drawQrArt(ctx as unknown as CanvasRenderingContext2D, art, 480)
      // The state the page was drawing with is back...
      const now = ctx.getTransform()
      const current = [now.a, now.d, now.e, now.f]
      // ...and exactly one saved state is under it: the page's own.
      ctx.restore()
      const under = ctx.getTransform()
      const saved = [under.a, under.d, under.e, under.f]
      const { data } = ctx.getImageData(0, 0, 480, canvas.height)
      const decoded = read({ data: new Uint8ClampedArray(data), width: 480, height: canvas.height })
      return { drew, current, saved, decoded, calls }
    }

    it('draws styled when nothing fails (the control for the cases below)', () => {
      const result = drawWith(() => null)
      expect(result.drew).toBe('styled')
      expect(result.decoded).toBe(INVITE)
      // Modules, eyes, and the two layers of the robot.
      expect(result.calls).toBe(4)
      expect(result.current).toEqual([2, 2, 5, 7])
      expect(result.saved).toEqual([3, 3, 1, 1])
    })

    it('falls back to the plain code when a browser silently leaves the modules out', () => {
      const result = drawWith((call) => (call === 1 ? 'skip' : null))
      expect(result.drew).toBe('plain')
      expect(result.decoded).toBe(INVITE)
      expect(result.current).toEqual([2, 2, 5, 7])
      expect(result.saved).toEqual([3, 3, 1, 1])
    })

    it('falls back and leaves the canvas as it found it when any layer throws, the clipped one included', () => {
      for (const failing of [1, 2, 3, 4]) {
        const result = drawWith((call) => (call === failing ? 'throw' : null))
        expect(result.drew, `layer ${failing}`).toBe('plain')
        expect(result.decoded, `layer ${failing}`).toBe(INVITE)
        expect(result.current, `layer ${failing}`).toEqual([2, 2, 5, 7])
        expect(result.saved, `layer ${failing}`).toEqual([3, 3, 1, 1])
      }
    })

    it('draws at full strength whatever the page had set', () => {
      const art = artOf(INVITE, look)
      const canvas = createCanvas(480, qrArtHeight(art, 480))
      const ctx = canvas.getContext('2d')
      ctx.globalAlpha = 0.3
      expect(drawQrArt(ctx as unknown as CanvasRenderingContext2D, art, 480)).toBe('styled')
      expect(ctx.globalAlpha).toBeCloseTo(0.3, 1)
      const { data } = ctx.getImageData(0, 0, 480, canvas.height)
      expect(read({ data: new Uint8ClampedArray(data), width: 480, height: canvas.height })).toBe(INVITE)
    })
  })
})

describe('what a reader relies on', () => {
  it('every module has its standard value at its centre, in every shape and corner style', async () => {
    const k = 12
    const failures: string[] = []
    for (const value of LINKS) {
      for (const shape of QR_SHAPES) {
        for (const eyes of QR_EYES) {
          for (const logo of [false, true]) {
            const style: QrStyle = { shape, eyes, color: 'ink', logo, label: false }
            const art = artOf(value, style)
            const shots = [await pixelsOf(svgImage(art, art.width * k)), canvasPixels(art, art.width * k).image]
            let wrong = 0
            for (const image of shots) {
              for (let r = 0; r < art.modules; r++) {
                for (let c = 0; c < art.modules; c++) {
                  const z = art.logo
                  if (z && r >= z.start && r < z.start + z.size && c >= z.start && c < z.start + z.size) continue
                  const dark = isDark(image, (art.margin + c + 0.5) * k, (art.margin + r + 0.5) * k)
                  if (dark !== art.cells[r][c]) wrong++
                }
              }
            }
            if (wrong) failures.push(`${name(style)}: ${wrong} modules, ${value.length} characters`)
          }
        }
      }
    }
    expect(failures).toEqual([])
  }, 240_000)

  it('leaves four clear modules on every side, and puts the caption outside them', async () => {
    const k = 10
    const failures: string[] = []
    for (const shape of QR_SHAPES) {
      for (const logo of [false, true]) {
        const style: QrStyle = { shape, eyes: 'leaf', color: 'red', logo, label: true }
        const art = artOf(INVITE, style)
        expect(art.margin).toBe(4)
        const near = art.margin * k
        const far = (art.margin + art.modules) * k
        const shots = [await pixelsOf(svgImage(art, art.width * k)), canvasPixels(art, art.width * k).image]
        for (const image of shots) {
          let ink = 0
          // The four bands around the code; the one below ends where the caption band begins.
          for (let y = 0; y < art.width * k; y++) {
            for (let x = 0; x < art.width * k; x++) {
              const inside = x >= near && x < far && y >= near && y < far
              if (!inside && !isWhite(image, x, y)) ink++
            }
          }
          if (ink) failures.push(`${name(style)}: ${ink} pixels in the quiet zone`)
          // There is a band for the caption below the quiet zone.
          expect(image.height, name(style)).toBeGreaterThan(art.width * k)
        }
        // The caption's letters start below the quiet zone. Checked on the layout as well as on the
        // pixels above, because a machine with no fonts installed (the CI runner) draws no letters.
        // Text centred on a line rises less than 0.6 of its size above it.
        expect(art.label).toBeDefined()
        expect(art.label!.y - art.label!.size * 0.6, name(style)).toBeGreaterThanOrEqual(art.width)
        expect(art.label!.y + art.label!.size * 0.6, name(style)).toBeLessThanOrEqual(art.height)
      }
    }
    expect(failures).toEqual([])
  }, 120_000)

  it('knows where the alignment patterns are, checked against real codes of many sizes', () => {
    const sizes = new Set<number>()
    for (let length = 1; length <= 1200; length += 23) {
      for (const level of ['M', 'Q', 'H'] as const) {
        const matrix = qrMatrix('https://www.sabitek.app/' + 'a'.repeat(length), level)
        const n = matrix.length
        sizes.add(n)
        for (const [r, c] of alignmentPatterns(n)) {
          for (let dr = -2; dr <= 2; dr++) {
            for (let dc = -2; dc <= 2; dc++) {
              const ring = Math.max(Math.abs(dr), Math.abs(dc))
              expect(matrix[r + dr][c + dc], `size ${n}, pattern at ${r},${c}, cell ${dr},${dc}`).toBe(ring !== 1)
            }
          }
        }
      }
    }
    // From the smallest code with a pattern to well past anything a link needs.
    expect(sizes.size).toBeGreaterThan(20)
    expect(alignmentCentres(21)).toEqual([])
    expect(alignmentCentres(25)).toEqual([6, 18])
    expect(alignmentCentres(45)).toEqual([6, 22, 38])
    expect(alignmentCentres(49)).toEqual([6, 24, 42])
    expect(alignmentCentres(109)).toEqual([6, 30, 54, 78, 102])
    expect(alignmentCentres(161)).toEqual([6, 24, 50, 76, 102, 128, 154])
  }, 30_000)

  it('marks the fixed structure of a code: eyes, timing lines and the dark module', () => {
    for (const value of [...LINKS, 'a']) {
      for (const level of ['M', 'H'] as const) {
        const matrix = qrMatrix(value, level)
        const n = matrix.length
        const mask = functionModules(n)
        // The timing lines alternate, starting dark, between the eyes.
        for (let i = 8; i < n - 8; i++) {
          expect(mask[6][i] && mask[i][6]).toBe(true)
          expect(matrix[6][i]).toBe(i % 2 === 0)
          expect(matrix[i][6]).toBe(i % 2 === 0)
        }
        // The dark module, and the eye centres.
        expect(mask[n - 8][8] && matrix[n - 8][8]).toBe(true)
        for (const [r, c] of [[3, 3], [3, n - 4], [n - 4, 3]]) expect(mask[r][c] && matrix[r][c]).toBe(true)
        // Separators are light and part of the structure.
        for (let i = 0; i < 8; i++) expect(mask[7][i] && !matrix[7][i] && mask[i][7] && !matrix[i][7]).toBe(true)
        // Somewhere there is data.
        expect(mask.flat().filter(Boolean).length).toBeLessThan(n * n)
      }
    }
  })
})

describe('the robot in the middle', () => {
  it('touches none of the structure of the code in any size, except a whole alignment pattern near the middle of larger ones', () => {
    for (let n = 21; n <= 177; n += 4) {
      const zone = planLogo(n)
      if (!zone) {
        // Only the smallest code has no room; no link in the app is that short.
        expect(n).toBeLessThan(25)
        continue
      }
      expect(zone.size % 2).toBe(1)
      expect(zone.size).toBeGreaterThanOrEqual(7)
      expect(zone.start).toBe((n - zone.size) / 2)
      // The mark hides well under what the weakest level it is used with (Q, 25%) can restore.
      expect((zone.size * zone.size) / (n * n)).toBeLessThan(0.09)
      const mask = functionModules(n)
      const end = zone.start + zone.size - 1
      const inside = (v: number) => v >= zone.start && v <= end
      // The only structure it may hide is a whole alignment pattern: never a part of one, never anything else.
      const whole = alignmentPatterns(n).filter(([r, c]) => inside(r - 2) && inside(r + 2) && inside(c - 2) && inside(c + 2))
      expect(whole.length).toBe(zone.covered)
      for (let r = zone.start; r <= end; r++) {
        for (let c = zone.start; c <= end; c++) {
          if (!mask[r][c]) continue
          const hidden = whole.some(([pr, pc]) => Math.abs(r - pr) <= 2 && Math.abs(c - pc) <= 2)
          expect(hidden, `size ${n}, cell ${r},${c}`).toBe(true)
        }
      }
      // Every code up to 44 modules hides none.
      if (n < 45) expect(zone.covered).toBe(0)
    }
  })

  it('picks a code with nothing under the mark when one exists', () => {
    // The invite and certificate links fit a code with no alignment pattern in the middle.
    for (const value of [INVITE, CERTIFICATE]) {
      const art = buildQrArt(value, { ...DEFAULT_QR_STYLE, logo: true })
      expect(art.logo?.covered).toBe(0)
      expect(art.modules).toBeLessThanOrEqual(qrMatrix(value, 'H').length)
      expect(art.modules).toBeGreaterThan(buildQrArt(value, { ...DEFAULT_QR_STYLE, logo: false }).modules)
    }
    // A longer link has one at every strong level, so it keeps the strongest.
    const long = 'https://www.sabitek.app/c/' + 'federal-government-college-'.repeat(3)
    expect(planLogo(qrMatrix(long, 'H').length)?.covered).toBe(1)
    expect(planLogo(qrMatrix(long, 'Q').length)?.covered).toBe(1)
    const marked = buildQrArt(long, { ...DEFAULT_QR_STYLE, logo: true })
    expect(marked.modules).toBe(qrMatrix(long, 'H').length)
    expect(marked.logo?.covered).toBe(1)
  })

  it('is left out of a code too small to carry it', () => {
    const art = buildQrArt('a', { ...DEFAULT_QR_STYLE, logo: true })
    expect(art.logo).toBeNull()
    expect(art.modules).toBe(qrMatrix('a', 'M').length)
  })
})

describe('the drawing', () => {
  it('adds the caption only when the look asks for it', () => {
    const off = buildQrArt(INVITE, { ...DEFAULT_QR_STYLE, label: false }, { labelText: 'Scan to join' })
    const on = buildQrArt(INVITE, { ...DEFAULT_QR_STYLE, label: true }, { labelText: 'Scan to join' })
    expect(off.label).toBeUndefined()
    expect(off.height).toBe(off.width)
    expect(on.label?.text).toBe('Scan to join')
    expect(on.height).toBeGreaterThan(on.width)
    // No caption text, no band.
    expect(buildQrArt(INVITE, { ...DEFAULT_QR_STYLE, label: true }).height).toBe(on.width)
  })

  it('writes the caption into the SVG as text, never as markup', () => {
    const art = buildQrArt(INVITE, { ...DEFAULT_QR_STYLE, label: true }, { labelText: '<script>alert(1)</script> & "x"' })
    const svg = qrArtToSvg(art, 400)
    expect(svg).not.toContain('<script>')
    expect(svg).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;')
  })

  it('uses flat colours only', () => {
    for (const preset of QR_PRESETS) {
      const svg = qrArtToSvg(buildQrArt(INVITE, preset.style), 400)
      expect(svg).not.toMatch(/gradient|filter|opacity/i)
    }
  })

  it('keeps the certificate code plain', () => {
    expect(CERTIFICATE_QR_STYLE).toEqual({ shape: 'square', eyes: 'square', color: 'ink', logo: false, label: false })
  })
})

describe('choosing a look', () => {
  it('reads a saved look and refuses anything else', () => {
    expect(parseQrStyle({ shape: 'dots', eyes: 'cut', color: 'blue', logo: true, label: false })).toEqual({
      shape: 'dots',
      eyes: 'cut',
      color: 'blue',
      logo: true,
      label: false,
    })
    expect(parseQrStyle(null)).toBeNull()
    expect(parseQrStyle('dots')).toBeNull()
    expect(parseQrStyle({ shape: 'spiral', eyes: 'cut', color: 'blue' })).toBeNull()
    expect(parseQrStyle({ shape: 'dots', eyes: 'cut', color: 'url(#x)' })).toBeNull()
    // Missing switches are off, not undefined.
    expect(parseQrStyle({ shape: 'dots', eyes: 'cut', color: 'blue' })).toMatchObject({ logo: false, label: false })
  })

  it('"Surprise me" always changes the look and keeps the caption choice', () => {
    let seed = 7
    const random = () => {
      seed = (seed * 16807) % 2147483647
      return seed / 2147483647
    }
    let style: QrStyle = { ...DEFAULT_QR_STYLE, label: true }
    for (let i = 0; i < 50; i++) {
      const next = randomQrStyle(style, random)
      expect(sameQrStyle(next, style)).toBe(false)
      expect(next.label).toBe(true)
      expect(parseQrStyle(next)).toEqual(next)
      style = next
    }
  })

  it('every preset is a valid, distinct look', () => {
    const seen = new Set<string>()
    for (const preset of QR_PRESETS) {
      expect(parseQrStyle(preset.style)).toEqual(preset.style)
      seen.add(name(preset.style))
    }
    expect(seen.size).toBe(QR_PRESETS.length)
  })
})

describe('remembering the look', () => {
  const bubbles = QR_PRESETS[3].style
  const rain = QR_PRESETS[4].style

  function fakeBrowser(options: { refuse?: boolean } = {}) {
    const items = new Map<string, string>()
    const handlers = new Set<(event: { key: string | null }) => void>()
    const window = {
      localStorage: {
        getItem: (key: string) => (items.has(key) ? items.get(key)! : null),
        setItem: (key: string, value: string) => {
          if (options.refuse) throw new Error('storage is blocked')
          items.set(key, value)
        },
      },
      addEventListener: (_: string, handler: (event: { key: string | null }) => void) => handlers.add(handler),
      removeEventListener: (_: string, handler: (event: { key: string | null }) => void) => handlers.delete(handler),
    }
    vi.stubGlobal('window', window)
    return { items, handlers }
  }

  async function freshStore() {
    vi.resetModules()
    return import('@/lib/qr/look-store')
  }

  it('reads back what was chosen and tells every code on the page', async () => {
    fakeBrowser()
    const store = await freshStore()
    const heard = vi.fn()
    const stop = store.subscribeQrLook(heard)
    expect(store.readQrLook()).toBeNull()
    store.writeQrLook(bubbles)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(store.storedQrLook(store.readQrLook())).toEqual(bubbles)
    stop()
  })

  it('sees a look chosen in another tab, even one chosen while this page was not listening', async () => {
    const browser = fakeBrowser()
    const store = await freshStore()
    store.writeQrLook(bubbles)
    // Tab B writes while tab A has no QR code on screen (no listener).
    browser.items.set(store.QR_LOOK_KEY, JSON.stringify(rain))
    expect(store.storedQrLook(store.readQrLook())).toEqual(rain)
  })

  it('hears changes and clears from other tabs', async () => {
    const browser = fakeBrowser()
    const store = await freshStore()
    const heard = vi.fn()
    const stop = store.subscribeQrLook(heard)
    browser.handlers.forEach((handler) => handler({ key: store.QR_LOOK_KEY }))
    browser.handlers.forEach((handler) => handler({ key: null }))
    browser.handlers.forEach((handler) => handler({ key: 'something-else' }))
    expect(heard).toHaveBeenCalledTimes(2)
    stop()
    expect(browser.handlers.size).toBe(0)
  })

  it('keeps the look in memory when the browser refuses storage', async () => {
    fakeBrowser({ refuse: true })
    const store = await freshStore()
    store.writeQrLook(rain)
    expect(store.storedQrLook(store.readQrLook())).toEqual(rain)
  })

  it('falls back to the default for anything it does not recognise', async () => {
    fakeBrowser()
    const store = await freshStore()
    expect(store.storedQrLook('not json')).toBeNull()
    expect(store.storedQrLook('{"shape":"spiral"}')).toBeNull()
    expect(store.storedQrLook(null)).toBeNull()
  })
})
