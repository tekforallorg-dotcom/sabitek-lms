'use client'
import { useState, type ReactNode } from 'react'
import Link from 'next/link'
import { card, quietLink, Sheet } from './parts'

/**
 * A lesson and what is around it: the way back, where they are, the lesson in a
 * reading column, and the course's lessons beside it, or behind a button on a phone.
 */
export default function LessonFrame({ back, course, place, title, count, outline, banner, children }: {
  back: string
  /** The course's name: somebody may be in two. */
  course?: string
  /** "Lesson 5 of 13 · 12 min" */
  place: string
  title: string
  /** "4 of 13 finished" */
  count: string
  /** The list of lessons. Call `picked` when one is pressed. */
  outline: (picked: () => void) => ReactNode
  banner?: ReactNode
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <div className="min-h-screen bg-gray-50">
      {banner}
      <div className="mx-auto max-w-7xl px-4 pb-24 pt-4 sm:px-6 sm:pt-6 lg:grid lg:grid-cols-[minmax(0,48rem)_19rem] lg:justify-between lg:gap-x-12 lg:px-8">
        <article className="min-w-0">
          <div className="flex items-center justify-between gap-4">
            <Link href={back} prefetch={false} className={quietLink}>Back to course</Link>
            <button type="button" onClick={() => setOpen(true)} className={`${quietLink} rounded-full border border-gray-200 bg-white px-5 lg:hidden`}>Lessons</button>
          </div>
          <header className="mb-6 mt-2">
            {course && <p className="break-words text-lg text-gray-900">{course}</p>}
            <p className="text-lg text-gray-600">{place}</p>
            <h1 className="mt-1 text-balance break-words text-3xl font-medium leading-tight tracking-tight text-gray-900 sm:text-4xl">{title}</h1>
          </header>
          {children}
        </article>

        <nav aria-label="Lessons" className={`${card} hidden self-start overflow-y-auto lg:sticky lg:top-24 lg:mt-4 lg:block lg:max-h-[calc(100vh-8rem)]`}>
          <div className="border-b border-gray-200 px-4 py-4">
            <h2 className="text-xl font-medium tracking-tight text-gray-900">Lessons</h2>
            <p className="mt-1 text-sm text-gray-600">{count}</p>
          </div>
          {outline(close)}
        </nav>

        {open && (
          <Sheet onClose={close} labelledBy="all-lessons" className="m-0 h-full max-h-none w-full max-w-none overflow-y-auto bg-white p-0 backdrop:bg-black/50 sm:ml-auto sm:max-w-md">
            <div className="sticky top-0 flex items-center justify-between gap-4 border-b border-gray-200 bg-white px-4 py-2">
              <div>
                <h2 id="all-lessons" className="text-xl font-medium tracking-tight text-gray-900">Lessons</h2>
                <p className="text-sm text-gray-600">{count}</p>
              </div>
              <button type="button" onClick={close} className={quietLink}>Close</button>
            </div>
            {outline(close)}
          </Sheet>
        )}
      </div>
    </div>
  )
}
