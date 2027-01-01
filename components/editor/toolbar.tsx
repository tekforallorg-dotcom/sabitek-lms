'use client'
import { useEffect, useRef, type ReactNode } from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'

/** The pieces of the text editor's toolbar. */

const ring = 'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600'

export function Tool({ label, icon: Icon, text, active, disabled, expanded, opens, onPress, className = '' }: {
  label: string
  icon?: LucideIcon
  /** Words on the button itself, where a picture alone would not say it. */
  text?: string
  active?: boolean
  disabled?: boolean
  expanded?: boolean
  /** More comes out from under it. */
  opens?: boolean
  onPress: () => void
  className?: string
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      aria-expanded={expanded}
      disabled={disabled}
      // The caret stays where it was in the text.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPress}
      className={`h-12 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg px-2 text-base sm:px-3 transition-colors disabled:cursor-default disabled:text-gray-300 ${active || expanded ? 'bg-gray-200 text-gray-900' : 'text-gray-700 hover:bg-gray-100'} ${ring} ${/(^|\s)hidden\b/.test(className) ? className : `inline-flex ${className}`}`}
    >
      {Icon && <Icon aria-hidden="true" className="h-5 w-5" />}
      {text}
      {opens && <ChevronDown aria-hidden="true" className={`-ml-1 h-4 w-4 max-[380px]:hidden ${expanded ? 'rotate-180' : ''}`} />}
    </button>
  )
}

export function Choice({ label, value, options, onChoose, className = '' }: {
  label: string
  value: string
  options: { label: string; value: string }[]
  onChoose: (value: string) => void
  className?: string
}) {
  return (
    <select
      aria-label={label}
      title={label}
      value={value}
      onChange={(event) => onChoose(event.target.value)}
      className={`h-12 shrink-0 cursor-pointer rounded-lg border-0 bg-transparent pl-3 pr-2 text-base text-gray-900 hover:bg-gray-100 ${ring} ${className}`}
    >
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  )
}

/** Opens under its button. A press anywhere else, or Escape, closes it. */
export function Menu({ open, onClose, children, className = '' }: { open: boolean; onClose: () => void; children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: Event) => {
      // Its own button closes it by itself.
      if (!box.current?.parentElement?.contains(event.target as Node)) onClose()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      onClose()
      box.current?.parentElement?.querySelector('button')?.focus()
    }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', escape)
    }
  }, [open, onClose])
  if (!open) return null
  return <div ref={box} className={`absolute top-full z-30 mt-1 rounded-xl border border-gray-200 bg-white p-2 shadow-sm ${className}`}>{children}</div>
}
