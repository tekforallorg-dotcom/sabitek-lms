'use client'
import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { card } from './parts'

/** What a lesson has besides the lesson, each under its name. */
export const Folds = ({ children }: { children: ReactNode }) => <div className={`${card} mt-6 divide-y divide-gray-200`}>{children}</div>

/** `waits`: what is inside is not made, or asked for, before it is opened. Once it is, it stays. */
export function Fold({ title, says, open: first = false, waits = false, children }: { title: string; says?: string; open?: boolean; waits?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(first)
  const [opened, setOpened] = useState(first)
  return (
    <details
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open)
        if (event.currentTarget.open) setOpened(true)
      }}
      className="group"
    >
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-lg font-medium text-gray-900 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600 sm:px-8 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">{title}{says && <span className="ml-3 text-base font-normal text-gray-600">{says}</span>}</span>
        <ChevronDown className="h-5 w-5 shrink-0 text-gray-500 group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="px-5 pb-6 pt-1 sm:px-8">{(!waits || opened) && children}</div>
    </details>
  )
}
