'use client'
import { useEffect, useId } from 'react'
import { Icon } from './icons'
import css from './shell.module.css'

/**
 * A page-width layer on a phone (the menu, the search, one learner's record).
 * A native modal dialog, so the browser keeps the focus inside it, closes it on
 * Escape and gives the focus back.
 */
export default function FullLayer({
  label,
  back,
  onClose,
  children,
}: {
  label: string
  /** Show "Back" on the left instead of a close cross on the right. */
  back?: string
  onClose: () => void
  children: (close: () => void) => React.ReactNode
}) {
  const id = useId()
  // Closed through the element, not by removing it, so the focus is given back.
  const close = () => (document.getElementById(id) as HTMLDialogElement | null)?.close()

  useEffect(() => {
    const el = document.getElementById(id) as HTMLDialogElement | null
    if (el && !el.open) {
      el.showModal()
      // A layer with a field starts in it. Children mount before the dialog
      // opens, so they cannot take the focus themselves.
      el.querySelector('input')?.focus()
    }
  }, [id])

  return (
    <dialog id={id} className={css.layer} aria-label={label} onClose={onClose}>
      <div className={css.layerTop}>
        {back ? (
          <button type="button" className={css.back} onClick={close}>
            <Icon name="back" /> {back}
          </button>
        ) : (
          <>
            <span className={css.layerTitle}>{label}</span>
            <button type="button" className={css.iconButton} onClick={close} aria-label={`Close ${label.toLowerCase()}`}>
              <Icon name="close" />
            </button>
          </>
        )}
      </div>
      <div className={css.layerBody}>{children(close)}</div>
    </dialog>
  )
}
