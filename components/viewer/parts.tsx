'use client'
import { useEffect, useRef, type ReactNode } from 'react'
import { mainButton, plainLink } from '@/adaptive/ui/parts'

/** What the course page, the lesson page and their preview are made of. The look is that of adaptive/ui/parts.tsx. */

export const card = 'rounded-xl border border-gray-200 bg-white'
export const inside = 'px-5 py-6 sm:px-8 sm:py-8'
/** The one main button: as wide as the screen on a phone. */
export const wideButton = `${mainButton} w-full text-center sm:w-auto`
/** For saving something beside the main button, not instead of it. */
export const plainButton =
  'inline-flex min-h-12 w-full items-center justify-center rounded-full border border-gray-300 bg-white px-6 text-base font-medium text-gray-900 transition-colors hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50 cursor-pointer sm:w-auto'
export const quietLink = `${plainLink} min-h-12`

/**
 * A main button with its quiet links. On a phone the SabiBot button floats over
 * the right-hand edge, so nothing that has to be pressed reaches under it.
 */
export const actionRow = 'flex flex-wrap items-center gap-x-6 gap-y-2 pe-12 sm:pe-0'

/** In place of the page: what is the matter, and the one thing to do. */
export function Notice({ title, text, button, onPress, alert = false, children }: { title: string; text?: string; button: string; onPress: () => void; alert?: boolean; /** A quiet link under the button. */ children?: ReactNode }) {
  return (
    <div className="min-h-screen bg-gray-50">
      <div role={alert ? 'alert' : undefined} className="mx-auto flex min-h-[70vh] max-w-xl flex-col items-center justify-center px-4 text-center">
        <h1 className="text-balance break-words text-2xl font-medium leading-tight tracking-tight text-gray-900 sm:text-3xl">{title}</h1>
        {text && <p className="mt-3 text-pretty text-lg text-gray-600">{text}</p>}
        <button type="button" onClick={onPress} className={`${mainButton} mt-6`}>{button}</button>
        {children}
      </div>
    </div>
  )
}

/** Keeps the page behind it still and the keyboard inside, by the browser itself. */
export function Sheet({ onClose, className, labelledBy, role, children }: { onClose: () => void; className: string; labelledBy: string; role?: string; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = box.current
    // A phone from before dialogs: it is simply shown.
    if (dialog?.showModal) dialog.showModal()
    else dialog?.setAttribute?.('open', '')
    return () => dialog?.close?.()
  }, [])
  return (
    <dialog ref={box} role={role} aria-labelledby={labelledBy} onCancel={onClose} onClick={(event) => event.target === box.current && onClose()} className={className}>
      {children}
    </dialog>
  )
}

export interface Message {
  isOpen: boolean
  title: string
  message: string
  type?: 'info' | 'success' | 'error' | 'warning'
  actions?: { label: string; onClick: () => void; variant?: 'primary' | 'secondary' }[]
}

/** Something to read, and an answer to give. */
export function MessageBox({ isOpen, title, message, type, actions, onClose }: Message & { onClose: () => void }) {
  if (!isOpen) return null
  const buttons = actions ?? [{ label: 'OK', onClick: onClose, variant: 'primary' as const }]
  return (
    <Sheet
      onClose={onClose}
      labelledBy="message-title"
      role={type === 'error' || type === 'warning' ? 'alertdialog' : undefined}
      className={`${card} m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto p-0 backdrop:bg-black/50`}
    >
      <div className={inside}>
        <h2 id="message-title" className="text-balance break-words text-2xl font-medium leading-tight tracking-tight text-gray-900">{title}</h2>
        {message && <p className="mt-3 whitespace-pre-line break-words text-base text-gray-600">{message}</p>}
        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2">
          {/* The answer that does something comes first. */}
          {[...buttons].sort((a, b) => Number(a.variant === 'secondary') - Number(b.variant === 'secondary')).map((one) => (
            <button key={one.label} type="button" onClick={one.onClick} className={one.variant === 'secondary' ? quietLink : wideButton}>{one.label}</button>
          ))}
        </div>
      </div>
    </Sheet>
  )
}

/** Lessons done and still to do, one piece each. The sentence beside it has the figures. */
export function LessonLine({ done, total }: { done: number; total: number }) {
  if (total === 0) return null
  return (
    <div aria-hidden="true" className="flex h-2 w-full max-w-xl gap-1">
      {total <= 30 ? (
        Array.from({ length: total }, (_, i) => <span key={i} className={`min-w-0 flex-1 rounded-full ${i < done ? 'bg-red-600' : 'bg-gray-200'}`} />)
      ) : (
        <span className="h-2 w-full overflow-hidden rounded-full bg-gray-200">
          <span className="block h-2 bg-red-600" style={{ width: `${(done / total) * 100}%` }} />
        </span>
      )}
    </div>
  )
}
