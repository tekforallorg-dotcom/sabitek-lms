'use client'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { mainButton } from '@/adaptive/ui/parts'

/** What the builder's pages are made of, besides adaptive/ui/parts.tsx. */

const ring = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600'
export const field =
  'w-full rounded-xl border border-gray-300 bg-white px-4 text-base text-gray-900 placeholder:text-gray-500 hover:border-gray-400 focus:border-red-600 focus:outline-none focus:ring-1 focus:ring-red-600 aria-[invalid=true]:border-red-600'
export const oneLine = `${field} h-12`
export const manyLines = `${field} py-3 leading-relaxed`
export const secondButton = `inline-flex min-h-12 items-center justify-center rounded-full border border-gray-300 bg-white px-6 text-base font-medium text-gray-900 transition-colors hover:border-gray-400 disabled:opacity-50 cursor-pointer ${ring}`
/** For what is there when it is looked for, and no louder. */
export const quietLink = `inline-flex min-h-12 items-center text-base text-gray-600 underline-offset-4 hover:text-gray-900 hover:underline cursor-pointer ${ring}`
export const card = 'rounded-xl border border-gray-200 bg-white'

export function Field({ label, hint, problem, children }: {
  label: string
  hint?: ReactNode
  problem?: string | null
  /** Gets the id for the label, and what describes the control. */
  children: (control: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode
}) {
  const id = useId()
  const described = [problem && `${id}-problem`, hint && `${id}-hint`].filter(Boolean).join(' ')
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4">
        <label htmlFor={id} className="text-base font-medium text-gray-900">{label}</label>
        {hint && <span id={`${id}-hint`} className="text-sm text-gray-600">{hint}</span>}
      </div>
      {children({ id, 'aria-describedby': described || undefined, 'aria-invalid': problem ? true : undefined })}
      {problem && <p id={`${id}-problem`} className="mt-2 text-base text-red-700">{problem}</p>}
    </div>
  )
}

/** Something most people never need, one press away. `now`: how it is set, so nobody has to open it to know. */
export function Fold({ title, now, open, children }: { title: string; now?: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="group border-t border-gray-200" open={open || undefined}>
      <summary className={`flex min-h-14 cursor-pointer list-none flex-wrap items-center justify-between gap-x-6 py-3 text-base [&::-webkit-details-marker]:hidden ${ring}`}>
        <span className="font-medium text-gray-900">
          {title}
          <span aria-hidden="true" className="ml-2 inline-block text-gray-500 transition-transform group-open:rotate-90">›</span>
        </span>
        {now && <span className="text-gray-600 group-open:hidden">{now}</span>}
      </summary>
      <div className="space-y-6 pb-6 pt-2">{children}</div>
    </details>
  )
}

export const Dot = ({ colour }: { colour: 'green' | 'amber' | 'gray' }) => (
  <span aria-hidden="true" className={`inline-block h-3 w-3 shrink-0 rounded-full ${{ green: 'bg-green-600', amber: 'bg-amber-400', gray: 'bg-gray-400' }[colour]}`} />
)

export interface DialogAction {
  label: string
  onClick: () => void
  main?: boolean
}

/** A question that has to be answered first. The browser keeps the focus inside it, and Escape is the way out. */
export function Dialog({ title, message, actions, onClose }: { title: string; message: string; actions?: DialogAction[]; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    box.current?.showModal?.()
    return () => before?.focus?.()
  }, [])
  return (
    <dialog
      ref={box}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === box.current) onClose()
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-xl border border-gray-200 bg-white p-0 text-left backdrop:bg-black/50"
    >
      <div className="p-6 sm:p-8">
        <h2 id={id} className="text-2xl font-medium tracking-tight text-gray-900">{title}</h2>
        <p role="status" className="mt-3 whitespace-pre-line text-base leading-relaxed text-gray-600">{message}</p>
        <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:flex-wrap sm:justify-end">
          {(actions ?? [{ label: 'OK', onClick: onClose, main: true }]).map((action) => (
            <button key={action.label} type="button" onClick={action.onClick} className={action.main ? mainButton : secondButton}>
              {action.label}
            </button>
          ))}
        </div>
      </div>
    </dialog>
  )
}

/** How much of the bottom of the page a phone's keyboard covers. */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const view = window.visualViewport
    if (!view) return
    const look = () => setHeight(view.scale > 1.01 ? 0 : Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop)))
    view.addEventListener('resize', look)
    view.addEventListener('scroll', look)
    return () => {
      view.removeEventListener('resize', look)
      view.removeEventListener('scroll', look)
    }
  }, [])
  return height
}

/**
 * The save button and what is true about it, always in reach: the last thing
 * inside what it saves. Room is left for SabiBot's button. `alone`: not at the
 * foot of a card but a card of its own.
 */
export function SaveBar({ button, children, alone = false }: { button: ReactNode; children: ReactNode; alone?: boolean }) {
  const keyboard = useKeyboardHeight()
  return (
    <div style={{ bottom: keyboard }} className={`sticky z-30 flex flex-wrap items-center gap-x-4 gap-y-1 border-gray-200 bg-white py-2 pl-4 pr-20 sm:gap-x-6 sm:py-3 sm:pl-8 ${alone ? 'rounded-t-xl border sm:rounded-xl' : 'rounded-b-xl border-t'}`}>
      {button}
      <p role="status" className="min-w-0 flex-1 basis-40 text-sm text-gray-600 empty:hidden sm:text-base">{children}</p>
    </div>
  )
}
