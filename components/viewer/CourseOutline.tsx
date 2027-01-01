'use client'
import { Check, ChevronDown, Lock } from 'lucide-react'
import type { LockInfo } from '@/lib/lesson-gating'

export interface OutlineLesson {
  id: string
  title: string
  slug: string
  content_type?: string | null
  duration_minutes?: number | null
  module_id?: string | null
}

const TYPES: Record<string, string> = { text: 'Reading', youtube: 'Video', video: 'Video', pdf: 'PDF', powerpoint: 'Slides', quiz: 'Quiz' }

/** "Video · 5 min" */
export const aboutLesson = ({ content_type, duration_minutes }: OutlineLesson) =>
  [TYPES[content_type || 'text'], duration_minutes ? `${duration_minutes} min` : null].filter(Boolean).join(' · ')

/**
 * Every lesson of the course in the order they are taken, grouped by module:
 * done, the one they are at, still to come, and locked. Narrow beside a lesson,
 * roomy on the course page. Names are never cut.
 */
export default function CourseOutline<L extends OutlineLesson>({ lessons, modules, done, locks, allLocked = false, here, hereSays, expanded, onToggle, onOpen, quizzesLeft, roomy = false }: {
  /** In the order of buildLessonSequence. */
  lessons: L[]
  modules: { id: string; title?: string }[]
  done: ReadonlySet<string>
  locks: ReadonlyMap<string, LockInfo>
  allLocked?: boolean
  /** Lessons that are done, with a quiz still to pass: they are not called finished. */
  quizzesLeft?: ReadonlySet<string>
  /** The lesson on screen, or the one to go on with. */
  here?: string | null
  /** What the one to go on with says: "Start", "Continue". */
  hereSays?: string
  expanded: ReadonlySet<string>
  onToggle: (moduleId: string) => void
  onOpen: (lesson: L, locked: boolean) => void
  roomy?: boolean
}) {
  const number = new Map(lessons.map((lesson, i) => [lesson.id, i + 1]))
  const known = new Set(modules.map(({ id }) => id))
  const loose = lessons.filter(({ module_id }) => !module_id || !known.has(module_id))
  const side = roomy ? 'px-5 sm:px-8' : 'px-4'

  const rows = (list: L[]) => (
    <ol className={roomy ? 'divide-y divide-gray-200' : 'pb-2'}>
      {list.map((lesson) => {
        const quizLeft = done.has(lesson.id) && !!quizzesLeft?.has(lesson.id)
        const finished = done.has(lesson.id) && !quizLeft
        const locked = allLocked || !!locks.get(lesson.id)?.locked
        const isHere = lesson.id === here
        return (
          <li key={lesson.id}>
            <button
              type="button"
              onClick={() => onOpen(lesson, locked)}
              aria-current={isHere && !roomy ? 'page' : undefined}
              className={`flex min-h-12 w-full cursor-pointer items-start gap-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600 ${side} ${roomy ? 'py-4' : 'py-3'} ${isHere && !roomy ? 'bg-red-50' : 'hover:bg-gray-50'}`}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center text-sm tabular-nums text-gray-600" aria-hidden="true">
                {finished ? <Check className="h-5 w-5 text-green-600" /> : locked ? <Lock className="h-4 w-4 text-gray-400" /> : <span className={isHere ? 'font-medium text-red-600' : ''}>{number.get(lesson.id)}</span>}
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block break-words ${roomy ? 'text-lg leading-6' : 'text-sm leading-6'} ${isHere ? 'font-medium' : ''} ${isHere && !roomy ? 'text-red-700' : locked ? 'text-gray-500' : 'text-gray-900'}`}>{lesson.title}</span>
                {roomy && <span className="mt-1 block text-base text-gray-600">{aboutLesson(lesson)}</span>}
                {quizLeft && <span className={`mt-1 block font-medium text-gray-900 ${roomy ? 'text-base' : 'text-sm'}`}>Quiz to pass</span>}
                {(finished || locked) && <span className="sr-only">{finished ? 'Finished' : 'Locked'}</span>}
              </span>
              {roomy && isHere && hereSays && <span className="shrink-0 text-base font-medium leading-6 text-red-600">{hereSays}</span>}
            </button>
          </li>
        )
      })}
    </ol>
  )

  return (
    <div className="divide-y divide-gray-200">
      {modules.map((module) => {
        const own = lessons.filter(({ module_id }) => module_id === module.id)
        if (own.length === 0) return null
        const finished = own.filter(({ id }) => done.has(id)).length
        const quizzes = own.filter(({ id }) => done.has(id) && quizzesLeft?.has(id)).length
        const open = expanded.has(module.id)
        return (
          <section key={module.id}>
            <h3>
              <button
                type="button"
                aria-expanded={open}
                onClick={() => onToggle(module.id)}
                className={`flex min-h-12 w-full cursor-pointer items-start justify-between gap-4 text-left hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600 ${side} ${roomy ? 'py-5' : 'py-3'}`}
              >
                <span className="min-w-0">
                  <span className={`block break-words font-medium text-gray-900 ${roomy ? 'text-xl' : 'text-base'}`}>{module.title}</span>
                  <span className={`mt-1 block text-gray-600 ${roomy ? 'text-base' : 'text-sm'}`}>{finished < own.length ? `${finished} of ${own.length} finished` : quizzes === 0 ? 'Finished' : quizzes === 1 ? 'One quiz remains' : `${quizzes} quizzes remain`}</span>
                </span>
                <ChevronDown className={`mt-1 h-5 w-5 shrink-0 text-gray-500 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
            </h3>
            {open && <div className={roomy ? 'border-t border-gray-200' : ''}>{rows(own)}</div>}
          </section>
        )
      })}
      {loose.length > 0 && (
        <section>
          {loose.length < lessons.length && <h3 className={`py-3 font-medium text-gray-900 ${side} ${roomy ? 'text-xl' : 'text-base'}`}>More lessons</h3>}
          {rows(loose)}
        </section>
      )}
    </div>
  )
}
