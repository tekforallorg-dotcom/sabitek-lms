'use client'
import { useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { plainLink, Title } from '@/adaptive/ui/parts'
import { isModuleQuiz } from '@/lib/lessons/module-quiz'
import { card, Dot, quietLink } from './parts'
import type { Lesson, Module } from './types'

/** A module, its quiz and its lessons can share an id in the database, and not on a page. */
export const rowId = (kind: 'lesson' | 'quiz' | 'module', id: string) => `outline-${kind}-${id}`

/** One step up or down. It stays in place at the end of the list, so the keyboard does not lose it. */
function Step({ up, what, off, onPress }: { up: boolean; what: string; off: boolean; onPress: () => void }) {
  const Icon = up ? ChevronUp : ChevronDown
  return (
    <button
      type="button"
      aria-label={`Move “${what}” ${up ? 'up' : 'down'}`}
      aria-disabled={off || undefined}
      onClick={() => { if (!off) onPress() }}
      className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full border ${off ? 'border-transparent text-gray-300' : 'cursor-pointer border-gray-300 text-gray-700 hover:border-gray-500'} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600`}
    >
      <Icon aria-hidden="true" className="h-5 w-5" />
    </button>
  )
}

interface OutlineProps {
  modules: Module[]
  /** In the order learners meet them. */
  lessons: Lesson[]
  /** What is missing in a lesson, by its id. */
  missing: Map<string, string>
  /** Lessons with a draft on this device. */
  drafts: Set<string>
  /** A new lesson was begun here and not saved. */
  unfinished: boolean
  at: { course: boolean; lessonId?: string | null; moduleId?: string | null; newIn?: string | null }
  /** What the first row says under "Overview". */
  state: string
  saving: boolean
  /** Said aloud after a move. */
  moved: string
  addingQuizTo: string | null
  onOverview: () => void
  onLesson: (lesson: Lesson) => void
  onAddLesson: (moduleId: string | null) => void
  onModule: (module: Module) => void
  onAddModule: () => void
  onAddQuiz: (module: Module) => void
  onMoveLesson: (id: string, direction: 'up' | 'down') => void
  onMoveModule: (id: string, direction: 'up' | 'down') => void
  className?: string
}

/** The whole course as one list: its modules, and the lessons under each. */
export default function Outline(props: OutlineProps) {
  const { modules, lessons, at, saving, className = '' } = props
  const [ordering, setOrdering] = useState(false)
  const known = new Set(modules.map((module) => module.id))
  const loose = lessons.filter((lesson) => !lesson.module_id || !known.has(lesson.module_id))
  const canOrder = lessons.length > 1 || modules.length > 1
  const change = ordering && canOrder
  const number = new Map(lessons.map((lesson, i) => [lesson.id, i + 1]))

  const rows = (ofModule: Lesson[]) => (
    <ol>
      {ofModule.map((lesson, i) => {
        const quiz = isModuleQuiz(lesson)
        const chosen = at.lessonId === lesson.id
        const next = ofModule[i + 1]
        return (
          <li key={lesson.id} className="flex items-center gap-1">
            <button
              type="button"
              id={rowId(quiz ? 'quiz' : 'lesson', lesson.id)}
              aria-current={chosen || undefined}
              onClick={() => props.onLesson(lesson)}
              className={`flex min-h-12 min-w-0 flex-1 cursor-pointer items-baseline gap-3 rounded-lg px-3 py-3 text-left text-base focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600 ${chosen ? 'bg-gray-100 text-gray-900' : 'text-gray-700 hover:bg-gray-50'}`}
            >
              <span className="w-5 shrink-0 text-right text-sm tabular-nums text-gray-500">{number.get(lesson.id)}</span>
              <span className="min-w-0 flex-1 break-words">
                <span className={chosen ? 'font-medium' : ''}>{lesson.title}</span>
                {props.missing.has(lesson.id) && (
                  <span className="mt-1 flex items-center gap-2 text-sm text-gray-600"><Dot colour="amber" />{props.missing.get(lesson.id)}</span>
                )}
                {props.drafts.has(lesson.id) && !chosen && (
                  <span className="mt-1 flex items-center gap-2 text-sm text-gray-600"><Dot colour="gray" />Draft on this device</span>
                )}
              </span>
            </button>
            {change && !quiz && (
              <>
                <Step up what={lesson.title} off={saving || i === 0} onPress={() => props.onMoveLesson(lesson.id, 'up')} />
                <Step up={false} what={lesson.title} off={saving || !next || isModuleQuiz(next)} onPress={() => props.onMoveLesson(lesson.id, 'down')} />
              </>
            )}
          </li>
        )
      })}
    </ol>
  )

  return (
    <nav aria-label="Course outline" className={`${card} ${className}`}>
      <div className="flex min-h-16 items-center justify-between gap-4 px-5">
        <Title size="text-xl">Course outline</Title>
        {canOrder && (
          <button type="button" className={plainLink} aria-pressed={ordering} onClick={() => setOrdering(!ordering)}>
            {ordering ? 'Done' : 'Change order'}
          </button>
        )}
      </div>
      <p role="status" className={change && saving ? 'px-5 pb-2 text-base text-gray-600' : 'sr-only'}>{change && saving ? 'Saving the order...' : props.moved}</p>

      <div className="hidden border-t border-gray-200 p-2 lg:block">
        <button
          type="button"
          aria-current={at.course || undefined}
          onClick={props.onOverview}
          className={`block min-h-12 w-full cursor-pointer rounded-lg px-3 py-3 text-left text-base text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600 ${at.course ? 'bg-gray-100 font-medium' : 'hover:bg-gray-50'}`}
        >
          Overview
          <span className="mt-1 block text-sm font-normal text-gray-600">{props.state}</span>
        </button>
      </div>

      {modules.map((module, i) => {
        const own = lessons.filter((lesson) => lesson.module_id === module.id)
        return (
          <section key={module.id} aria-labelledby={`${rowId('module', module.id)}-title`} className="border-t border-gray-200 p-2">
            <div className="flex items-center gap-1 pl-3">
              <h3 id={`${rowId('module', module.id)}-title`} className="min-w-0 flex-1 break-words py-3 text-base font-medium text-gray-900">{module.title}</h3>
              {change ? (
                <>
                  <Step up what={module.title} off={saving || i === 0} onPress={() => props.onMoveModule(module.id, 'up')} />
                  <Step up={false} what={module.title} off={saving || i === modules.length - 1} onPress={() => props.onMoveModule(module.id, 'down')} />
                </>
              ) : (
                <button type="button" id={rowId('module', module.id)} aria-label={`Edit module “${module.title}”`} aria-current={at.moduleId === module.id || undefined} onClick={() => props.onModule(module)} className={`${quietLink} px-3 ${at.moduleId === module.id ? 'text-gray-900 underline' : ''}`}>
                  Edit
                </button>
              )}
            </div>
            {rows(own)}
            {!change && (
              <div className="flex flex-wrap gap-x-6 pl-11">
                <button type="button" aria-current={at.newIn === module.id || undefined} className={quietLink} onClick={() => props.onAddLesson(module.id)}>Add a lesson</button>
                {own.length > 0 && !own.some(isModuleQuiz) && (
                  <button type="button" disabled={props.addingQuizTo !== null} className={quietLink} onClick={() => props.onAddQuiz(module)}>
                    {props.addingQuizTo === module.id ? 'Adding the quiz...' : 'Add a quiz'}
                  </button>
                )}
              </div>
            )}
          </section>
        )
      })}

      {loose.length > 0 && (
        <section aria-labelledby="outline-no-module" className="border-t border-gray-200 p-2">
          <h3 id="outline-no-module" className="px-3 py-3 text-base font-medium text-gray-900">{modules.length > 0 ? 'Not in a module' : 'Lessons'}</h3>
          {rows(loose)}
        </section>
      )}

      {!change && (
        <div className="flex flex-wrap gap-x-6 border-t border-gray-200 px-5 py-2">
          {props.unfinished && at.newIn == null && <button type="button" className={plainLink} onClick={() => props.onAddLesson(null)}>Finish your new lesson</button>}
          {modules.length === 0 && <button type="button" className={plainLink} onClick={() => props.onAddLesson(null)}>Add a lesson</button>}
          <button type="button" className={modules.length === 0 ? quietLink : plainLink} onClick={props.onAddModule}>Add a module</button>
        </div>
      )}
    </nav>
  )
}
