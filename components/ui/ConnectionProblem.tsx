'use client'
import { useEffect, useRef } from 'react'

/**
 * Shown when a page's data did not come, in place of "not found" or "nothing
 * here yet": those are only said when the server has said them (lib/ask-server).
 * It tries again by itself when the browser is back online.
 */
export default function ConnectionProblem({
  title = 'We could not open this page.',
  onRetry,
  inPage = false,
}: {
  title?: string
  onRetry: () => void
  /** One part of a page that is otherwise there. */
  inPage?: boolean
}) {
  const retry = useRef(onRetry)
  useEffect(() => {
    retry.current = onRetry
  })
  useEffect(() => {
    const online = () => retry.current()
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [])

  const Heading = inPage ? 'h2' : 'h1'
  return (
    <div
      role="alert"
      className={
        inPage
          ? 'rounded-xl border border-gray-200 bg-white p-8 text-center'
          : 'mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center px-4 text-center'
      }
    >
      <Heading className={`font-medium tracking-tight text-gray-900 ${inPage ? 'text-xl' : 'text-2xl'}`}>{title}</Heading>
      <p className="mb-6 mt-3 text-base text-gray-600">
        Nothing is lost. Check your internet connection, then try again.
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="min-h-12 rounded-full bg-red-600 px-6 text-base font-medium text-white hover:bg-red-700 cursor-pointer"
      >
        Try again
      </button>
    </div>
  )
}
