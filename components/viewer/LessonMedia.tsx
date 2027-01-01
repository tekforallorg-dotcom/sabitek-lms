'use client'
import { useEffect, useRef, useState } from 'react'
import { FileText, PlayCircle } from 'lucide-react'
import { card, quietLink, wideButton } from './parts'
import { videoEmbed, videoLink, webAddress } from '@/lib/lessons/video-embed'

export interface LessonMediaProps {
  title: string
  content_type: 'youtube' | 'video' | 'pdf' | 'powerpoint'
  youtube_url?: string | null
  video_url?: string | null
  pdf_url?: string | null
  powerpoint_url?: string | null
}

/** Opened from outside as well, by the button after the lesson. Without these it opens by its own. */
interface Opening {
  open?: boolean
  onOpen?: () => void
}

const FRAME = 'relative aspect-video w-full overflow-hidden rounded-xl border border-gray-200'

/**
 * A lesson's video or file. Nothing is fetched until the pupil asks for it: a
 * class opening a lesson together would otherwise start forty players at once
 * on one school line, whether or not anybody pressed Play.
 *
 * Give it `key={lesson.id}`, so the next lesson starts closed again.
 */
export default function LessonMedia({ open, onOpen, ...lesson }: LessonMediaProps & Opening) {
  const [opened, setOpened] = useState(false)
  const opening = {
    open: opened || !!open,
    onOpen: () => {
      setOpened(true)
      onOpen?.()
    },
  }
  switch (lesson.content_type) {
    case 'youtube':
      return <LinkedVideo title={lesson.title} saved={lesson.youtube_url} {...opening} />
    case 'video':
      return <UploadedVideo title={lesson.title} src={webAddress(lesson.video_url)} {...opening} />
    case 'pdf':
      return <Document title={lesson.title} kind="PDF" file={webAddress(lesson.pdf_url)} {...opening} />
    case 'powerpoint':
      return <Document title={lesson.title} kind="slides" file={webAddress(lesson.powerpoint_url)} {...opening} />
  }
}

/** Whether there is something to open inside the page. If not, there is only a link, or nothing that works. */
export function opensHere(lesson: LessonMediaProps): boolean {
  if (lesson.content_type === 'youtube') return !!videoEmbed(lesson.youtube_url)
  if (lesson.content_type === 'video') return !!webAddress(lesson.video_url)
  const [kind, file] = lesson.content_type === 'pdf' ? (['PDF', webAddress(lesson.pdf_url)] as const) : (['slides', webAddress(lesson.powerpoint_url)] as const)
  return !!file && !!previewAddress(kind, file)
}

function NewTabLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={quietLink}>
      {children}
    </a>
  )
}

/** Says what is wrong with the lesson itself: nothing the pupil does will fix it. */
function NothingToOpen({ what }: { what: string }) {
  return (
    <div className={`${card} px-5 py-8 sm:px-8`}>
      <p className="text-xl font-medium text-gray-900">This {what} cannot be opened</p>
      <p className="mt-2 text-base text-gray-600">Its link is missing or not right. Please tell your instructor.</p>
    </div>
  )
}

function LinkedVideo({ title, saved, open, onOpen }: { title: string; saved?: string | null } & Required<Opening>) {
  const video = videoEmbed(saved)

  if (!video) {
    const link = videoLink(saved)
    if (!link) return <NothingToOpen what="video" />
    return (
      <div className={`${card} px-5 py-8 sm:px-8`}>
        <p className="text-lg text-gray-900">This video is on another website.</p>
        <NewTabLink href={link}>Open the video</NewTabLink>
      </div>
    )
  }

  return (
    <div className="w-full">
      <div className={`${FRAME} bg-black`}>
        {open ? (
          <iframe
            src={video.src}
            title={`Video: ${title}`}
            className="absolute inset-0 w-full h-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        ) : (
          <button
            type="button"
            onClick={onOpen}
            aria-label={`Play video: ${title}`}
            className="absolute inset-0 w-full h-full flex flex-col items-center justify-center gap-3 p-4 text-white cursor-pointer focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-red-500"
          >
            <PlayCircle className="h-16 w-16" strokeWidth={1.25} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3">
        <p className="text-base text-gray-600">Does it not play here?</p>
        <NewTabLink href={video.page}>Open on {video.service}</NewTabLink>
      </div>
    </div>
  )
}

function UploadedVideo({ title, src, open, onOpen }: { title: string; src: string | null } & Required<Opening>) {
  const player = useRef<HTMLVideoElement>(null)
  const [failed, setFailed] = useState(false)
  // Each try is a new player: a player that has failed does not fetch again.
  const [tries, setTries] = useState(0)
  // Started by the button after the lesson. Its own Play has it running already.
  useEffect(() => {
    if (open && player.current?.paused) player.current.play()?.catch(() => {})
  }, [open])
  if (!src) return <NothingToOpen what="video" />

  return (
    <div className={`${FRAME} bg-black`}>
      {failed ? (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-white">
          <p className="text-base">The video did not load. Check your internet connection, then try again.</p>
          <button
            type="button"
            className={wideButton}
            onClick={() => {
              setFailed(false)
              setTries((count) => count + 1)
            }}
          >
            Try again
          </button>
        </div>
      ) : (
        <video
          key={tries}
          ref={player}
          src={src}
          controls
          preload="none"
          autoPlay={tries > 0}
          aria-label={`Video: ${title}`}
          onPlay={onOpen}
          onError={() => setFailed(true)}
          className="absolute inset-0 w-full h-full"
        >
          Your browser cannot play this video.
        </video>
      )}
    </div>
  )
}

const isPowerPoint = (url: URL) => /\.pptx?$/i.test(url.pathname)

/** A file uploaded for a course. That bucket takes pictures, PDFs and slides only; others take anything. */
function isOurs(url: URL): boolean {
  const storage = new URL('/storage/v1/object/public/course-materials/', process.env.NEXT_PUBLIC_SUPABASE_URL)
  return url.origin === storage.origin && url.pathname.startsWith(storage.pathname)
}

/**
 * Where a file can be read inside the page. Null when it can only be opened in
 * a tab of its own: what is at another website's address can be any page, and
 * inside our frame its sign-in form would look like ours.
 */
export function previewAddress(kind: 'PDF' | 'slides', file: string): string | null {
  const url = new URL(file)
  if (kind === 'PDF') {
    // No sandbox on this frame: Chrome's own PDF reader refuses to open in one.
    return isOurs(url) && /\.pdf$/i.test(url.pathname) ? `${url.href}#toolbar=1&navpanes=0&scrollbar=1&view=FitH` : null
  }
  if (isPowerPoint(url) && (url.protocol === 'https:' || isOurs(url))) {
    return `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(url.href)}`
  }
  if (url.protocol !== 'https:') return null
  if (url.hostname === 'docs.google.com' && url.pathname.startsWith('/presentation/')) {
    url.pathname = url.pathname.replace(/\/(edit|view|preview)$/, '/embed')
    return url.href
  }
  if (url.hostname === 'onedrive.live.com') {
    url.pathname = url.pathname.replace(/^\/(edit|view)(\.aspx)?$/, '/embed')
    return url.pathname === '/embed' ? url.href : null
  }
  return url.hostname === 'view.officeapps.live.com' && url.pathname === '/op/embed.aspx' ? url.href : null
}

function Document({ title, kind, file, open, onOpen }: { title: string; kind: 'PDF' | 'slides'; file: string | null } & Required<Opening>) {
  if (!file) return <NothingToOpen what={kind === 'PDF' ? 'PDF' : 'presentation'} />
  const url = new URL(file)
  const preview = previewAddress(kind, file)
  const isFile = kind === 'PDF' || isPowerPoint(url)
  const what = kind === 'PDF' ? 'This lesson is a PDF' : 'This lesson is a set of slides'

  if (!preview) {
    return (
      <div className={`${card} px-5 py-8 sm:px-8`}>
        <p className="break-words text-lg text-gray-900">
          {what}
          {isOurs(url) ? '.' : ` on another website: ${url.hostname}`}
        </p>
        <NewTabLink href={file}>Open the file in a new tab</NewTabLink>
      </div>
    )
  }

  return (
    <div className="w-full">
      {open ? (
        // A page of text needs height; slides have the shape of a screen.
        <div className={`${FRAME} bg-gray-100 ${kind === 'PDF' ? '!aspect-auto h-[80vh]' : ''}`}>
          <iframe
            src={preview}
            title={`${kind === 'PDF' ? 'PDF' : 'Slides'}: ${title}`}
            className="absolute inset-0 w-full h-full"
            allow="fullscreen; autoplay"
            allowFullScreen
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          className={`${card} flex min-h-48 w-full cursor-pointer flex-col items-center justify-center gap-3 px-5 py-8 text-center hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600`}
        >
          <FileText className="h-12 w-12 text-gray-400" strokeWidth={1.25} aria-hidden="true" />
          <span className="text-lg font-medium text-red-600">{kind === 'PDF' ? 'Open the PDF' : 'Open the slides'}</span>
        </button>
      )}
      <div className="mt-1 flex flex-wrap gap-x-6">
        <NewTabLink href={file}>Open in new tab</NewTabLink>
        {isFile && (
          <a href={file} download={`${title}.${kind === 'PDF' ? 'pdf' : 'pptx'}`} target="_blank" rel="noopener noreferrer" className={quietLink}>
            Download {kind === 'PDF' ? 'PDF' : 'PowerPoint'}
          </a>
        )}
      </div>
    </div>
  )
}
