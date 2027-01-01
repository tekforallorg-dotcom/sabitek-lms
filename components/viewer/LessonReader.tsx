'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { cleanLessonHtml } from '@/lib/lessons/clean-html'
import { holdPictures, showPicture } from '@/lib/lessons/low-data'
import { useLowData } from '@/hooks/useLowData'
import { card, quietLink } from './parts'
import '@/styles/lesson-content.css'
import './reading.css'

interface TocItem {
  id: string
  text: string
  level: number
}

/**
 * A text lesson to read: how long it takes, what is on the page, printing it,
 * low-data pictures, captions under pictures, and a picture on its own when it
 * is pressed.
 */
export default function LessonReader({ content }: { content: string }) {
  // Written by somebody else: cleaned every time it is shown, never trusted as stored.
  const [lowData, setLowData] = useLowData()
  const html = useMemo(() => {
    const clean = cleanLessonHtml(content)
    return lowData ? holdPictures(clean) : clean
  }, [content, lowData])
  const articleRef = useRef<HTMLDivElement>(null)
  const [toc, setToc] = useState<TocItem[]>([])
  const [tocOpen, setTocOpen] = useState(false)
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
  const [readingMinutes, setReadingMinutes] = useState(1)

  // Post-process the rendered HTML: heading ids for the TOC, figure
  // wrapping for captions, lightbox handlers, reading time.
  useEffect(() => {
    const root = articleRef.current
    if (!root) return

    // Reading time (~200 wpm)
    const words = (root.textContent || '').trim().split(/\s+/).filter(Boolean).length
    setReadingMinutes(Math.max(1, Math.round(words / 200)))

    // Headings -> TOC
    const headings = Array.from(root.querySelectorAll('h1, h2, h3'))
    const items: TocItem[] = headings.map((h, i) => {
      const text = h.textContent?.trim() || `Section ${i + 1}`
      const id = `section-${i}-${text.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`
      h.id = id
      return { id, text, level: Number(h.tagName[1]) }
    })
    setToc(items)

    // Wrap captioned images (title attr) in real figures
    root.querySelectorAll('img[title]').forEach((el) => {
      const img = el as HTMLImageElement
      if (img.closest('figure')) return
      const caption = img.getAttribute('title')
      if (!caption) return
      const figure = document.createElement('figure')
      // carry the alignment class up to the figure
      Array.from(img.classList)
        .filter((c) => c.startsWith('img-'))
        .forEach((c) => figure.classList.add(c))
      img.parentNode?.insertBefore(figure, img)
      figure.appendChild(img)
      const figcaption = document.createElement('figcaption')
      figcaption.textContent = caption
      figure.appendChild(figcaption)
    })

    // Lightbox on click
    const onClick = (e: Event) => {
      const target = e.target as HTMLElement
      if (showPicture(target)) return
      if (target.tagName === 'IMG') {
        setLightboxSrc((target as HTMLImageElement).src)
      }
    }
    root.addEventListener('click', onClick)
    return () => root.removeEventListener('click', onClick)
  }, [html])

  const jumpTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ block: 'start' })
    setTocOpen(false)
  }

  const tool = `${quietLink} !text-gray-600 hover:!text-gray-900`

  return (
    <div className={`lesson-print-root ${card}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 border-b border-gray-200 px-5 py-1 sm:px-8">
        <p className="flex min-h-12 items-center text-base text-gray-600">{readingMinutes} min read</p>
        <div className="lesson-print-hide flex flex-wrap items-center gap-x-3 sm:gap-x-6">
          {toc.length > 1 && (
            <button type="button" aria-expanded={tocOpen} onClick={() => setTocOpen(!tocOpen)} className={tool}>On this page</button>
          )}
          <button type="button" onClick={() => setLowData(!lowData)} aria-pressed={lowData} title="Words first. Each picture loads when you tap it." className={tool}>
            Low data{lowData ? ': on' : ''}
          </button>
          <button type="button" onClick={() => window.print()} title="Print this lesson, or save it as a PDF for when there is no internet" className={tool}>
            Print or save
          </button>
        </div>
      </div>

      {tocOpen && toc.length > 1 && (
        <nav aria-label="On this page" className="lesson-print-hide border-b border-gray-200 px-5 py-3 sm:px-8">
          <ul>
            {toc.map((item) => (
              <li key={item.id} style={{ paddingLeft: `${(item.level - 1) * 12}px` }}>
                <button type="button" onClick={() => jumpTo(item.id)} className={`${quietLink} text-left`}>{item.text}</button>
              </li>
            ))}
          </ul>
        </nav>
      )}

      {/* The article */}
      <div
        ref={articleRef}
        className="lesson-content lesson-reading px-5 py-6 sm:px-8 sm:py-8"
        dangerouslySetInnerHTML={{ __html: html }}
      />

      {/* Lightbox */}
      {lightboxSrc && (
        <div
          className="fixed inset-0 z-[90] bg-black/80 flex items-center justify-center p-4 cursor-zoom-out"
          onClick={() => setLightboxSrc(null)}
        >
          <button
            className="absolute top-4 right-4 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightboxSrc}
            alt=""
            className="max-w-full max-h-full rounded-xl shadow-sm"
          />
        </div>
      )}
    </div>
  )
}
