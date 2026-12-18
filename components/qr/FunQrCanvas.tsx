'use client'

import { useEffect, useMemo, useRef } from 'react'
import { buildQrArt, drawQrArt, qrArtHeight, type QrArt, type QrStyle } from '@/lib/qr/art'

interface FunQrCanvasProps {
  /** The link the code opens. */
  value: string
  look: QrStyle
  /** Width on screen, in CSS pixels. With `fluid`, the code fills its parent instead and this only sets how finely it is drawn. */
  size: number
  /** Fill the parent's width (the parent decides the size, for example with responsive classes). */
  fluid?: boolean
  /** Width of the drawing itself. Defaults to three times the screen size so it stays sharp on dense screens. */
  pixels?: number
  /** Quiet zone in modules (4 unless the code is only a thumbnail). */
  margin?: number
  /** Caption drawn under the code when the look asks for one. */
  labelText?: string
  /** What a screen reader says instead of the picture. Empty for a thumbnail inside a labelled button. */
  title?: string
  className?: string
}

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
  fluid = false,
  pixels,
  margin,
  labelText,
  title = 'QR code',
  className,
}: FunQrCanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null)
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

  const width = pixels ?? Math.max(size * 3, 256)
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
      style={{ width: fluid ? '100%' : size, maxWidth: '100%', height: 'auto', display: 'block' }}
    />
  )
}
