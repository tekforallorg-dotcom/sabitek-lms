import jsQR from 'jsqr'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import {
  CERTIFICATE_QR_STYLE,
  alignmentCentres,
  DEFAULT_QR_STYLE,
  QR_COLORS,
  QR_EYES,
  QR_PRESETS,
  QR_SHAPES,
  buildQrArt,
  logoZone,
  parseQrStyle,
  qrArtToSvg,
  qrMatrix,
  randomQrStyle,
  sameQrStyle,
  type QrStyle,
} from '@/lib/qr/art'

/**
 * A QR code that looks good and does not scan is worse than a plain one. Every
 * style is drawn the way the browser draws it (the same vector shapes), turned
 * into pixels and read back with a decoder. If a new shape or colour stops
 * decoding, this fails.
 */

const INVITE = 'https://www.sabitek.app/join/7f3c9a1e5b2d4f60a8c1e9d3b7f2a4c6'
const CERTIFICATE = 'https://www.sabitek.app/verify/SBT-2026-000184-9F2C7A1B'
const LANDING = 'https://www.sabitek.app/c/federal-government-college-abuja-jss2-ai-literacy'

async function decode(value: string, style: QrStyle, pixels: number, options: { blur?: number; margin?: number; dark?: boolean } = {}) {
  const art = buildQrArt(value, style, { margin: options.margin, labelText: 'Scan to join' })
  let image = sharp(Buffer.from(qrArtToSvg(art, pixels)))
  if (options.dark) {
    // As when the downloaded image is dropped on a dark slide.
    image = image.extend({ top: 40, bottom: 40, left: 40, right: 40, background: '#111827' })
  }
  if (options.blur) image = image.blur(options.blur)
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const found = jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), info.width, info.height)
  return found?.data ?? null
}

const label = (s: QrStyle) => `${s.shape}/${s.eyes}/${s.color}${s.logo ? '/logo' : ''}${s.label ? '/label' : ''}`

describe('every style still scans', () => {
  it('each preset decodes at thumbnail, screen and print sizes', async () => {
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

  it('every shape, eye and colour combination decodes, with and without the centre mark', async () => {
    const failures: string[] = []
    for (const shape of QR_SHAPES) {
      for (const eyes of QR_EYES) {
        for (const color of QR_COLORS) {
          for (const logo of [false, true]) {
            const style: QrStyle = { shape, eyes, color, logo, label: false }
            if ((await decode(INVITE, style, 280)) !== INVITE) failures.push(label(style))
          }
        }
      }
    }
    expect(failures).toEqual([])
  }, 120_000)

  it('longer links decode in every shape', async () => {
    for (const value of [CERTIFICATE, LANDING]) {
      for (const shape of QR_SHAPES) {
        for (const logo of [false, true]) {
          const style: QrStyle = { shape, eyes: 'rounded', color: 'brand', logo, label: true }
          expect(await decode(value, style, 320), `${label(style)} ${value}`).toBe(value)
        }
      }
    }
  })

  it('the downloaded image still scans on a dark background', async () => {
    for (const preset of QR_PRESETS) {
      expect(await decode(INVITE, preset.style, 400, { dark: true }), preset.name).toBe(INVITE)
    }
  })

  it('the certificate code decodes at the size it is printed', async () => {
    expect(await decode(CERTIFICATE, CERTIFICATE_QR_STYLE, 416, { margin: 1 })).toBe(CERTIFICATE)
    expect(await decode(CERTIFICATE, CERTIFICATE_QR_STYLE, 120, { margin: 1 })).toBe(CERTIFICATE)
  })
})

describe('the drawing', () => {
  it('keeps a quiet zone of four modules unless told otherwise', () => {
    const art = buildQrArt(INVITE, DEFAULT_QR_STYLE)
    expect(art.margin).toBe(4)
    expect(art.width).toBe(art.modules + 8)
    expect(art.height).toBe(art.width)
    expect(buildQrArt(INVITE, DEFAULT_QR_STYLE, { margin: 1 }).width).toBe(art.modules + 2)
  })

  it('uses the strongest error correction when the centre is covered', () => {
    const plain = buildQrArt(INVITE, { ...DEFAULT_QR_STYLE, logo: false })
    const marked = buildQrArt(INVITE, { ...DEFAULT_QR_STYLE, logo: true })
    expect(marked.modules).toBeGreaterThan(plain.modules)
    expect(marked.modules).toBe(qrMatrix(INVITE, 'H').length)
    // The mark covers well under the 30% the code can lose.
    const zone = logoZone(marked.modules)
    expect(zone % 2).toBe(1)
    expect((zone * zone) / (marked.modules * marked.modules)).toBeLessThan(0.09)
  })

  it('knows where the alignment patterns are in every code size', () => {
    const sizes = new Set<number>()
    for (let length = 1; length <= 1200; length += 23) {
      for (const level of ['M', 'H'] as const) {
        const matrix = qrMatrix('https://www.sabitek.app/' + 'a'.repeat(length), level)
        const n = matrix.length
        sizes.add(n)
        const centres = alignmentCentres(n)
        for (const r of centres) {
          for (const c of centres) {
            // The three that would sit on a corner eye are left out by the standard.
            if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) continue
            for (let dr = -2; dr <= 2; dr++) {
              for (let dc = -2; dc <= 2; dc++) {
                const ring = Math.max(Math.abs(dr), Math.abs(dc))
                expect(matrix[r + dr][c + dc], `size ${n}, pattern at ${r},${c}, cell ${dr},${dc}`).toBe(ring !== 1)
              }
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
    expect(alignmentCentres(161)).toEqual([6, 24, 50, 76, 102, 128, 154])
  })

  it('adds the caption only when the style asks for it', () => {
    const off = buildQrArt(INVITE, { ...DEFAULT_QR_STYLE, label: false }, { labelText: 'Scan to join' })
    const on = buildQrArt(INVITE, { ...DEFAULT_QR_STYLE, label: true }, { labelText: 'Scan to join' })
    expect(off.label).toBeUndefined()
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
})

describe('choosing a style', () => {
  it('reads a saved style and refuses anything else', () => {
    expect(parseQrStyle({ shape: 'dots', eyes: 'circle', color: 'blue', logo: true, label: false })).toEqual({
      shape: 'dots',
      eyes: 'circle',
      color: 'blue',
      logo: true,
      label: false,
    })
    expect(parseQrStyle(null)).toBeNull()
    expect(parseQrStyle('dots')).toBeNull()
    expect(parseQrStyle({ shape: 'spiral', eyes: 'circle', color: 'blue' })).toBeNull()
    expect(parseQrStyle({ shape: 'dots', eyes: 'circle', color: 'url(#x)' })).toBeNull()
    // Missing switches are off, not undefined.
    expect(parseQrStyle({ shape: 'dots', eyes: 'circle', color: 'blue' })).toMatchObject({ logo: false, label: false })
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

  it('every preset is a valid, distinct style', () => {
    const seen = new Set<string>()
    for (const preset of QR_PRESETS) {
      expect(parseQrStyle(preset.style)).toEqual(preset.style)
      seen.add(label(preset.style))
    }
    expect(seen.size).toBe(QR_PRESETS.length)
  })
})
