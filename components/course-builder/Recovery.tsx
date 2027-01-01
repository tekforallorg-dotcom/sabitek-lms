'use client'
import { useState, type ReactNode } from 'react'
import { plainLink } from '@/adaptive/ui/parts'
import { Dialog, Dot, Fold, quietLink, secondButton } from './parts'
import type { Copy, Work } from './work'

const clock = (at: number) => {
  const then = new Date(at)
  const time = then.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return then.toDateString() === new Date().toDateString() ? `today at ${time}` : `${then.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })} at ${time}`
}

/** What is true about the text on the page, for the foot of every form. Null: nothing to say. */
export function standing(work: Work<never, never>, { live, idle = null }: { live: boolean; idle?: ReactNode }): ReactNode {
  const { state, conflict, uploads, differs, onDevice, fault } = work
  const kept = differs && onDevice ? ', and on this device' : ''
  if (state === 'saving') return 'Saving...'
  if (uploads > 0) return 'A file is still uploading. Wait for it, then save.'
  if (conflict) return `Not saved. Your version is still here${kept}.`
  if (fault) return `Not saved. ${fault.question === undefined ? fault.message : `Question ${fault.question + 1}: ${fault.message.charAt(0).toLowerCase()}${fault.message.slice(1)}`}`
  if (state === 'failed') return `Not saved. What you typed is still here${kept}. Check your connection, then try again.`
  if (differs) return `${onDevice ? 'Draft saved on this device, not in the course yet.' : 'Not saved yet.'}${live ? ' Learners will see these changes when you save.' : ''}`
  return state === 'saved' ? 'Saved.' : idle
}

/**
 * The versions that are not on the page: the one somebody else saved meanwhile,
 * and the drafts and older versions that wait on this device. Nothing here goes
 * without being asked about.
 */
export default function Recovery<T extends object, R>({ work, what, tell, className = '' }: {
  work: Work<T, R>
  /** "lesson", "quiz", "module", "course". */
  what: string
  /** A version in words, to compare two by. */
  tell: (form: T) => ReactNode
  className?: string
}) {
  const [asking, setAsking] = useState<{ title: string; message: string; no: string; yes: string; go: () => void } | null>(null)
  const { conflict, copies, busy } = work
  /** False from `go`: this device has no room for what is on the page. */
  const swap = (go: (anyway?: boolean) => boolean) => {
    if (go()) return
    setAsking({ title: 'There is no room to keep your version', message: 'This device cannot hold both. If you go on, the version on the page is gone.', no: 'Keep mine on the page', yes: 'Go on without it', go: () => go(true) })
  }
  const forget = (copy: Copy<T>) =>
    setAsking({ title: copy.kind === 'draft' ? 'Delete this draft?' : 'Delete the other version?', message: 'It is only kept on this device. This cannot be undone.', no: 'Keep it', yes: 'Delete it', go: () => work.forget(copy) })

  return (
    <>
      {asking && (
        <Dialog title={asking.title} message={asking.message} onClose={() => setAsking(null)} actions={[
          { label: asking.no, onClick: () => setAsking(null) },
          { label: asking.yes, main: true, onClick: () => { setAsking(null); asking.go() } },
        ]} />
      )}
      {conflict && (
        <section role="alert" className={`border-b border-gray-200 pb-5 ${className}`}>
          <h2 className="flex items-center gap-3 text-xl font-medium tracking-tight text-gray-900">
            <Dot colour="amber" />
            {conflict.now ? `This ${what} was changed somewhere else` : `This ${what} was deleted somewhere else`}
          </h2>
          <p className="mb-4 mt-2 text-base text-gray-600">
            {!conflict.now ? 'Your text is still here. You can save it as a new one.'
            : conflict.noRoom ? 'This device has no room to keep the other version. Copy what you need from it below. Saving yours again replaces it.'
            : 'Another tab or device saved it after you opened it here. Your version has not replaced it. Whichever you choose, the other one is kept on this device.'}
          </p>
          {conflict.form && (
            <>
              <Fold title="See the other version" open={conflict.noRoom}>
                <div className="max-h-80 overflow-y-auto rounded-xl bg-gray-50 p-4 text-base text-gray-700">{tell(conflict.form)}</div>
              </Fold>
              <button type="button" disabled={busy} className={secondButton} onClick={() => swap((anyway) => work.takeTheirs(anyway))}>Use the other version</button>
            </>
          )}
        </section>
      )}
      {!conflict && copies.map((copy) => (
        <div key={copy.key} className={`flex flex-wrap items-center gap-x-5 border-b border-gray-200 pb-2 text-base text-gray-600 ${className}`}>
          <span className="min-w-0">
            {copy.kind === 'draft' ? `A draft from ${clock(copy.at)} is on this device. It is not in the course.` : `Another version of this ${what}, from ${clock(copy.at)}, is kept on this device.`}
          </span>
          <button type="button" disabled={busy} className={plainLink} onClick={() => swap((anyway) => work.bringBack(copy, anyway))}>Bring it back</button>
          <button type="button" className={quietLink} onClick={() => forget(copy)}>Delete it</button>
        </div>
      ))}
    </>
  )
}
