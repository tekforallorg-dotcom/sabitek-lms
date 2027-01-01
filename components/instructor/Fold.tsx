import { ChevronDown } from 'lucide-react'

/** Something that folds open, with an arrow that says so. */
export default function Fold({
  title,
  children,
  className = '',
  quiet = false,
}: {
  title: React.ReactNode
  children: React.ReactNode
  className?: string
  /** A heading of its own, and not a link in a card. */
  quiet?: boolean
}) {
  return (
    <details className={`group ${className}`}>
      <summary
        className={`flex min-h-12 cursor-pointer list-none items-center justify-between gap-4 rounded-xl px-5 py-3 text-base font-medium focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600 sm:px-8 [&::-webkit-details-marker]:hidden ${
          quiet ? 'text-gray-900' : 'text-red-600 underline-offset-4 hover:underline'
        }`}
      >
        <span className="min-w-0">{title}</span>
        <ChevronDown aria-hidden="true" className={`h-5 w-5 shrink-0 group-open:rotate-180 ${quiet ? 'text-gray-500' : ''}`} />
      </summary>
      {children}
    </details>
  )
}
