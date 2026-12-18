'use client'

import { useMemo, useState, useSyncExternalStore } from 'react'
import { Bot, Download, Shuffle, Type } from 'lucide-react'
import { Button } from '@/components/ui/button'
import FunQrCanvas from '@/components/qr/FunQrCanvas'
import {
  DEFAULT_QR_STYLE,
  QR_COLORS,
  QR_EYES,
  QR_EYE_NAMES,
  QR_PALETTE,
  QR_PRESETS,
  QR_SHAPES,
  QR_SHAPE_NAMES,
  buildQrArt,
  drawQrArt,
  qrArtHeight,
  qrArtToSvg,
  randomQrStyle,
  sameQrStyle,
  type QrStyle,
} from '@/lib/qr/art'
import { readQrLook, storedQrLook, subscribeQrLook, writeQrLook } from '@/lib/qr/look-store'

/** Wide enough to print on an A4 poster without visible pixels. */
const DOWNLOAD_PIXELS = 1600

interface QrStudioProps {
  /** The link the code opens. */
  value: string
  /** File name for downloads, without the extension. */
  fileName: string
  /** Caption offered under the code. */
  labelText?: string
  /** What a screen reader says for the picture. */
  title?: string
}

function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  // Give the browser a moment to start the download before the address goes.
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

const chip = (on: boolean) =>
  `inline-flex items-center gap-2 min-h-11 px-4 rounded-full border text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400 ${
    on ? 'border-red-600 bg-red-50 text-red-700' : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
  }`

const option = (on: boolean) =>
  `min-h-11 px-3 rounded-xl border text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400 ${
    on ? 'border-red-600 bg-red-50 text-red-700' : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
  }`

/**
 * A QR code with a choice of looks: presets, "Surprise me", a robot in the
 * middle, a caption, and downloads sized for print. The chosen look is
 * remembered in this browser.
 */
export default function QrStudio({ value, fileName, labelText = 'Scan to join', title = 'QR code' }: QrStudioProps) {
  // The look last chosen in this browser; the default on the server and until one is chosen.
  const stored = useSyncExternalStore(subscribeQrLook, readQrLook, () => null)
  const look = useMemo<QrStyle>(() => storedQrLook(stored) ?? DEFAULT_QR_STYLE, [stored])
  const [error, setError] = useState('')

  const choose = (next: QrStyle) => {
    setError('')
    writeQrLook(next)
  }

  const downloadPng = () => {
    try {
      const art = buildQrArt(value, look, { labelText })
      const canvas = document.createElement('canvas')
      canvas.width = DOWNLOAD_PIXELS
      canvas.height = qrArtHeight(art, DOWNLOAD_PIXELS)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('no canvas')
      drawQrArt(ctx, art, DOWNLOAD_PIXELS)
      canvas.toBlob((blob) => {
        if (blob) saveFile(blob, `${fileName}.png`)
        else setError('Could not make the image. Please try again.')
      }, 'image/png')
    } catch {
      setError('Could not make the image. Please try again.')
    }
  }

  const downloadSvg = () => {
    try {
      const svg = qrArtToSvg(buildQrArt(value, look, { labelText }), DOWNLOAD_PIXELS)
      saveFile(new Blob([svg], { type: 'image/svg+xml' }), `${fileName}.svg`)
    } catch {
      setError('Could not make the file. Please try again.')
    }
  }

  return (
    <div className="w-full space-y-4">
      <div className="flex justify-center">
        <div className="bg-white border border-gray-200 rounded-xl p-2">
          <FunQrCanvas value={value} look={look} size={240} labelText={labelText} title={title} />
        </div>
      </div>

      <div>
        <p className="text-sm font-medium text-gray-700 mb-2">Pick a look</p>
        <div role="group" aria-label="Pick a look" className="grid grid-cols-4 gap-2">
          {QR_PRESETS.map((preset) => {
            // A preset sets the shapes and colour; the caption stays as chosen.
            const target = { ...preset.style, label: look.label }
            const on = sameQrStyle(target, look)
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={on}
                onClick={() => choose(target)}
                className={`flex flex-col items-center gap-1 min-w-0 p-1 sm:p-2 rounded-xl border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400 ${
                  on ? 'border-red-600 bg-red-50' : 'border-gray-200 bg-white hover:bg-gray-50'
                }`}
              >
                <FunQrCanvas value={value} look={preset.style} size={52} pixels={208} margin={1} title="" />
                <span className={`max-w-full truncate text-xs ${on ? 'text-red-700' : 'text-gray-600'}`}>{preset.name}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => choose(randomQrStyle(look))} className={chip(false)}>
          <Shuffle className="w-4 h-4" aria-hidden="true" />
          Surprise me
        </button>
        <button
          type="button"
          aria-pressed={look.logo}
          onClick={() => choose({ ...look, logo: !look.logo })}
          className={chip(look.logo)}
        >
          <Bot className="w-4 h-4" aria-hidden="true" />
          Robot in the middle
        </button>
        <button
          type="button"
          aria-pressed={look.label}
          onClick={() => choose({ ...look, label: !look.label })}
          className={chip(look.label)}
        >
          <Type className="w-4 h-4" aria-hidden="true" />
          Caption
        </button>
      </div>

      <details className="border border-gray-200 rounded-xl bg-white">
        <summary className="cursor-pointer select-none px-4 py-3 text-sm font-medium text-gray-700 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400">
          Make your own
        </summary>
        <div className="px-4 pb-4 space-y-4">
          <div>
            <p className="text-xs text-gray-600 mb-2">Shape</p>
            <div role="group" aria-label="Shape" className="flex flex-wrap gap-2">
              {QR_SHAPES.map((shape) => (
                <button
                  key={shape}
                  type="button"
                  aria-pressed={look.shape === shape}
                  onClick={() => choose({ ...look, shape })}
                  className={option(look.shape === shape)}
                >
                  {QR_SHAPE_NAMES[shape]}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="text-xs text-gray-600 mb-2">Corners</p>
            <div role="group" aria-label="Corners" className="flex flex-wrap gap-2">
              {QR_EYES.map((eyes) => (
                <button
                  key={eyes}
                  type="button"
                  aria-pressed={look.eyes === eyes}
                  onClick={() => choose({ ...look, eyes })}
                  className={option(look.eyes === eyes)}
                >
                  {QR_EYE_NAMES[eyes]}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="text-xs text-gray-600 mb-2">Colour</p>
            <div role="group" aria-label="Colour" className="flex flex-wrap gap-2">
              {QR_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-pressed={look.color === color}
                  onClick={() => choose({ ...look, color })}
                  className={`${option(look.color === color)} inline-flex items-center gap-2`}
                >
                  <span className="flex" aria-hidden="true">
                    <span className="w-3 h-4 rounded-l-full" style={{ backgroundColor: QR_PALETTE[color].modules }} />
                    <span className="w-3 h-4 rounded-r-full" style={{ backgroundColor: QR_PALETTE[color].eyes }} />
                  </span>
                  {QR_PALETTE[color].name}
                </button>
              ))}
            </div>
          </div>
        </div>
      </details>

      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={downloadPng} className="flex-1 h-11 bg-red-600 hover:bg-red-700 text-white">
          <Download className="w-4 h-4 mr-2" aria-hidden="true" />
          Download PNG
        </Button>
        <Button type="button" variant="outline" onClick={downloadSvg} className="h-11">
          SVG for print
        </Button>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  )
}
