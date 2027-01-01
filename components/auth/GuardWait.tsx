'use client'
import { useEffect, useState } from 'react'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { arrived, enter } from '@/lib/enter'

const LONG_MS = 15_000

/**
 * What a guard shows while it finds out who somebody is. It never waits without
 * a word: after a while, or at once when `stuck`, there is a way out.
 */
export default function GuardWait({ text, stuck = false }: { text: string; stuck?: boolean }) {
  const [long, setLong] = useState(false)
  useEffect(() => {
    const wait = setTimeout(() => setLong(true), LONG_MS)
    return () => clearTimeout(wait)
  }, [])

  if (!stuck && !long) return <SabiPageLoader text={text} />

  return (
    <div role="alert" className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center px-4 text-center">
      <h1 className="text-2xl font-medium tracking-tight text-gray-900">
        {stuck ? 'We could not open this page.' : 'This is taking too long.'}
      </h1>
      <p className="mb-6 mt-3 text-base text-gray-600">
        {stuck ? 'Try again. If it happens again, log out and sign in.' : 'Check your internet connection, then try again.'}
      </p>
      <button
        type="button"
        onClick={() => {
          arrived()
          window.location.reload()
        }}
        className="min-h-12 rounded-full bg-red-600 px-6 text-base font-medium text-white hover:bg-red-700 cursor-pointer"
      >
        Try again
      </button>
      <button
        type="button"
        onClick={() => enter('/')}
        className="mt-2 min-h-12 px-4 text-base font-medium text-gray-700 underline underline-offset-4 hover:text-red-600 cursor-pointer"
      >
        Go to the front page
      </button>
    </div>
  )
}
