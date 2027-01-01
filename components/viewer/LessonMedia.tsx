'use client'
import { useState } from 'react'
import { AlertTriangle, ExternalLink, FileText, PlayCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { videoEmbed, videoLink, webAddress } from '@/lib/lessons/video-embed'

export interface LessonMediaProps {
  title: string
  content_type: 'youtube' | 'video' | 'pdf' | 'powerpoint'
  youtube_url?: string | null
  video_url?: string | null
  pdf_url?: string | null
  powerpoint_url?: string | null
}

const FRAME = 'relative aspect-video w-full rounded-xl overflow-hidden border border-gray-200'
const QUIET_BUTTON =
  'inline-flex items-center gap-2 h-9 px-3 text-xs font-medium text-gray-900 bg-white border border-gray-200 hover:bg-gray-50 rounded-full shadow-sm'
const MAIN_BUTTON = 'bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all'

/**
 * A lesson's video or file. Nothing is fetched until the pupil asks for it: a
 * class opening a lesson together would otherwise start forty players at once
 * on one school line, whether or not anybody pressed Play.
 *
 * Give it `key={lesson.id}`, so the next lesson starts closed again.
 */
export default function LessonMedia(props: LessonMediaProps) {
  switch (props.content_type) {
    case 'youtube':
      return <LinkedVideo title={props.title} saved={props.youtube_url} />
    case 'video':
      return <UploadedVideo title={props.title} src={webAddress(props.video_url)} />
    case 'pdf':
      return <Document title={props.title} kind="PDF" file={webAddress(props.pdf_url)} />
    case 'powerpoint':
      return <Document title={props.title} kind="slides" file={webAddress(props.powerpoint_url)} />
  }
}

function NewTabLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={QUIET_BUTTON}>
      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
      {children}
    </a>
  )
}

/** Says what is wrong with the lesson itself: nothing the pupil does will fix it. */
function NothingToOpen({ what }: { what: string }) {
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-6 text-center">
      <p className="text-sm font-medium text-gray-900">This {what} cannot be opened</p>
      <p className="mt-1 text-sm text-gray-500">Its link is missing or not right. Please tell your teacher.</p>
    </div>
  )
}

function LinkedVideo({ title, saved }: { title: string; saved?: string | null }) {
  const [playing, setPlaying] = useState(false)
  const video = videoEmbed(saved)

  if (!video) {
    const link = videoLink(saved)
    if (!link) return <NothingToOpen what="video" />
    return (
      <div className="bg-white rounded-xl border border-gray-200 p-6 text-center">
        <p className="text-sm text-gray-600 mb-4">This video is on another website.</p>
        <NewTabLink href={link}>Open the video</NewTabLink>
      </div>
    )
  }

  return (
    <div className="w-full">
      <div className={`${FRAME} bg-black`}>
        {playing ? (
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
            onClick={() => setPlaying(true)}
            aria-label={`Play video: ${title}`}
            className="absolute inset-0 w-full h-full flex flex-col items-center justify-center gap-3 p-4 text-white cursor-pointer focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-red-500"
          >
            <PlayCircle className="w-14 h-14 text-red-500" aria-hidden="true" />
            <span className="text-sm font-medium">Play video</span>
          </button>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <NewTabLink href={video.page}>Open on {video.service}</NewTabLink>
        <p className="text-xs text-gray-500">Use this if the video does not play here.</p>
      </div>
    </div>
  )
}

function UploadedVideo({ title, src }: { title: string; src: string | null }) {
  const [failed, setFailed] = useState(false)
  // Each try is a new player: a player that has failed does not fetch again.
  const [tries, setTries] = useState(0)
  if (!src) return <NothingToOpen what="video" />

  return (
    <div className={`${FRAME} bg-black`}>
      {failed ? (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-white">
          <AlertTriangle className="w-8 h-8 text-amber-500" aria-hidden="true" />
          <p className="text-sm">The video did not load. Check your internet connection, then try again.</p>
          <Button
            size="sm"
            className={MAIN_BUTTON}
            onClick={() => {
              setFailed(false)
              setTries((count) => count + 1)
            }}
          >
            Try again
          </Button>
        </div>
      ) : (
        <video
          key={tries}
          src={src}
          controls
          preload="none"
          autoPlay={tries > 0}
          aria-label={`Video: ${title}`}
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

function Document({ title, kind, file }: { title: string; kind: 'PDF' | 'slides'; file: string | null }) {
  const [open, setOpen] = useState(false)
  if (!file) return <NothingToOpen what={kind === 'PDF' ? 'PDF' : 'presentation'} />
  const url = new URL(file)
  const preview = previewAddress(kind, file)
  const isFile = kind === 'PDF' || isPowerPoint(url)
  const what = kind === 'PDF' ? 'This lesson is a PDF' : 'This lesson is a set of slides'

  if (!preview) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 p-6 sm:p-8 text-center">
        <FileText className="w-8 h-8 mx-auto mb-3 text-red-500" aria-hidden="true" />
        <p className="text-sm text-gray-600 mb-4 break-words">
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
        <div className={`${FRAME} bg-gray-100`}>
          <iframe
            src={preview}
            title={`${kind === 'PDF' ? 'PDF' : 'Slides'}: ${title}`}
            className="absolute inset-0 w-full h-full"
            allow="fullscreen; autoplay"
            allowFullScreen
          />
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 p-6 sm:p-8 text-center">
          <FileText className="w-8 h-8 mx-auto mb-3 text-red-500" aria-hidden="true" />
          <p className="text-sm text-gray-600 mb-4">{what}.</p>
          <Button className={MAIN_BUTTON} onClick={() => setOpen(true)}>
            {kind === 'PDF' ? 'Open the PDF' : 'Open the slides'}
          </Button>
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <NewTabLink href={file}>Open in new tab</NewTabLink>
        {isFile && (
          <a href={file} download={`${title}.${kind === 'PDF' ? 'pdf' : 'pptx'}`} target="_blank" rel="noopener noreferrer" className={QUIET_BUTTON}>
            Download {kind === 'PDF' ? 'PDF' : 'PowerPoint'}
          </a>
        )}
      </div>
    </div>
  )
}
