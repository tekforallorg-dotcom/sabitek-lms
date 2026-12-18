'use client'

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { buildQrArt, crispQrSize, drawQrArt, qrArtHeight, type QrArt, type QrStyle } from '@/lib/qr/art'

interface FunQrCanvasProps {
  /** The link the code opens. */
  value: string
  look: QrStyle
  /** Width on screen, in CSS pixels. Ignored when `moduleSize` is given. */
  size: number
  /**
   * For a small code: CSS pixels per module. The code is then exactly that
   * many pixels per module wide and drawn so each module is a whole number of
   * device pixels. A small code scaled by an arbitrary amount reads back or
   * not depending on where module edges fall between pixels.
   */
  moduleSize?: number
  /** Width of the drawing itself. Defaults to three times the screen size so it stays sharp on dense screens. */
  pixels?: number
  /** Quiet zone in modules (4 unless the code sits on a white card of its own). */
  margin?: number
  /** Caption drawn under the code when the look asks for one. */
  labelText?: string
  /** What a screen reader says instead of the picture. Empty for a thumbnail inside a labelled button. */
  title?: string
  className?: string
}

function watchDensity(onChange: () => void): () => void {
  // Zooming the page, or moving the window to another screen, changes it. The
  // media query fires when the density stops being what it was; it is asked
  // again each time, for the new value.
  let query: MediaQueryList | null = null
  const changed = () => {
    listen()
    onChange()
  }
  function listen() {
    query?.removeEventListener('change', changed)
    query = typeof window.matchMedia === 'function' ? window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`) : null
    query?.addEventListener('change', changed)
  }
  listen()
  window.addEventListener('resize', onChange)
  return () => {
    query?.removeEventListener('change', changed)
    window.removeEventListener('resize', onChange)
  }
}

const readDensity = () => window.devicePixelRatio || 1
const serverDensity = () => 1

/**
 * A styled QR code drawn on a canvas, larger than it is shown so it stays
 * sharp. If the styled drawing is not possible in this browser the code is
 * drawn plain (see drawQrArt), and if the link cannot be made into a code at
 * all the reader is told so instead of being shown an empty box.
 */
export default function FunQrCanvas({
  value,
  look,
  size,
  moduleSize,
  pixels,
  margin,
  labelText,
  title = 'QR code',
  className,
}: FunQrCanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  const density = useSyncExternalStore(watchDensity, readDensity, serverDensity)
  const { shape, eyes, color, logo, label } = look

  const art = useMemo<QrArt | null>(() => {
    if (!value) return null
    try {
      return buildQrArt(value, { shape, eyes, color, logo, label }, { margin, labelText })
    } catch {
      // A link too long for a QR code. Nothing in the app makes one.
      return null
    }
  }, [value, shape, eyes, color, logo, label, margin, labelText])

  const crisp = art && moduleSize ? crispQrSize(art, moduleSize, density) : null
  const shown = crisp ? crisp.css : size
  const width = crisp ? crisp.pixels : (pixels ?? Math.max(size * 3, 256))
  const height = art ? qrArtHeight(art, width) : width

  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx || !art) return
    drawQrArt(ctx, art, width)
  }, [art, width, height])

  if (!value) return null

  if (!art) {
    return title ? (
      <p role="alert" className="text-xs text-gray-600">
        This link is too long for a QR code.
      </p>
    ) : null
  }

  return (
    <canvas
      ref={ref}
      width={width}
      height={height}
      role={title ? 'img' : undefined}
      aria-label={title || undefined}
      aria-hidden={title ? undefined : true}
      className={className}
      style={{ width: shown, maxWidth: crisp ? undefined : '100%', height: 'auto', display: 'block' }}
    />
  )
}
