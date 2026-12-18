'use client'

import { useEffect, useMemo, useRef } from 'react'
import { buildQrArt, drawQrArt, qrArtHeight, type QrArt, type QrStyle } from '@/lib/qr/art'

interface FunQrCanvasProps {
  /** The link the code opens. */
  value: string
  look: QrStyle
  /** Width on screen, in CSS pixels. */
  size: number
  /** Width of the drawing itself. Defaults to three times the screen size so it stays sharp when saved or printed. */
  pixels?: number
  /** Quiet zone in modules (4 unless the code sits on its own white card). */
  margin?: number
  /** Caption drawn under the code when the look asks for one. */
  labelText?: string
  /** What a screen reader says instead of the picture. Empty for a thumbnail inside a labelled button. */
  title?: string
  className?: string
}

/**
 * A styled QR code drawn on a canvas. The canvas is what "Download PNG" and
 * the certificate PDF read, so it is drawn larger than it is shown.
 */
export default function FunQrCanvas({
  value,
  look,
  size,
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

  if (!art) return null

  return (
    <canvas
      ref={ref}
      width={width}
      height={height}
      role={title ? 'img' : undefined}
      aria-label={title || undefined}
      aria-hidden={title ? undefined : true}
      className={className}
      style={{ width: size, maxWidth: '100%', height: 'auto' }}
    />
  )
}
