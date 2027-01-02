'use client'
import { useState } from 'react'
import { plainLink, Title } from '@/adaptive/ui/parts'
import { plainLearner, type Standing } from '@/lib/instructor-home/plain'
import { sortByName } from '@/lib/instructor-home/states'
import type { HomeCourse, HomeSelected } from '@/lib/instructor-home/types'

export type Show = 'all' | 'help' | 'finished'
const FIRST = 8

const TONE: Record<Standing, string> = {
  help: 'text-amber-700',
  finished: 'text-green-700',
  learning: 'text-gray-700',
  waiting: 'text-gray-600',
}
const BAR: Record<Standing, string> = {
  help: 'bg-amber-500',
  finished: 'bg-green-600',
  learning: 'bg-red-600',
  waiting: 'bg-red-600',
}
/** The ones who need help come first, then those who have not started. */
const ORDER: Record<Standing, number> = { help: 0, waiting: 1, learning: 2, finished: 3 }

/** A strip at the foot of a card, for "Show all" and a link. */
export const strip = 'flex flex-wrap items-center justify-between gap-x-6 border-t border-gray-200 px-5 sm:px-8'

/** The heading and the choice of course. It stays whatever happens to the course below it. */
export default function Pupils({
  course,
  title,
  courses,
  many,
  onCourse,
  children,
}: {
  /** The course shown, or on its way; null when it is not known which. */
  course: string | null
  title: string | null
  courses: HomeCourse[]
  many: string
  onCourse: (id: string) => void
  children: React.ReactNode
}) {
  // A course whose learners could not be counted is offered: it may have some.
  const choices = courses.filter((c) => c.learners !== 0 || c.id === course)
  return (
    <section aria-labelledby="pupils">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        {/* Home's button brings the focus here. */}
        <div id="pupils" tabIndex={-1} className="scroll-mt-24 outline-none">
          <Title>{`Your ${many}`}</Title>
        </div>
        {choices.length > 1 || (course === null && choices.length > 0) ? (
          <label className="flex w-full min-w-0 items-center gap-3 text-base text-gray-600 sm:w-auto sm:max-w-full">
            Course
            <select
              value={course ?? ''}
              onChange={(event) => onCourse(event.target.value)}
              className="min-h-12 min-w-0 flex-1 truncate rounded-xl border border-gray-300 bg-white px-3 text-base text-gray-900 sm:max-w-96 sm:flex-none"
            >
              {course === null && (
                <option value="" disabled>
                  Choose a course
                </option>
              )}
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>
        ) : (
          title && <p className="min-w-0 break-words text-base text-gray-600">{title}</p>
        )}
      </div>
      {children}
    </section>
  )
}

export function Register({
  selected,
  show,
  onShow,
  more,
  link,
}: {
  selected: Pick<HomeSelected, 'words' | 'lessons' | 'learners'>
  show: Show
  onShow: (show: Show) => void
  /** Something else to say about a learner, under their name. */
  more?: (id: string) => string | null
  link?: React.ReactNode
}) {
  const [all, setAll] = useState(false)
  const { words, lessons } = selected
  const rows = sortByName(selected.learners)
    .map((learner) => ({ learner, ...plainLearner(learner, lessons.length) }))
    .sort((a, b) => ORDER[a.standing] - ORDER[b.standing])
  const groups: { key: Show; text: string; rows: typeof rows }[] = [
    { key: 'all', text: 'Everyone', rows },
    { key: 'help', text: 'Need help', rows: rows.filter((row) => row.standing === 'help') },
    { key: 'finished', text: 'Finished', rows: rows.filter((row) => row.standing === 'finished') },
  ]
  const chosen = groups.find((group) => group.key === show) ?? groups[0]
  const visible = all ? chosen.rows : chosen.rows.slice(0, FIRST)

  if (rows.length === 0) {
    return (
      <p className="rounded-xl border border-gray-200 bg-white px-5 py-6 text-base text-gray-600 sm:px-8">
        No {words.many} have joined this course yet.
      </p>
    )
  }

  return (
    <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
      <div role="group" aria-label="Show" className="flex flex-wrap gap-x-4 border-b border-gray-200 px-5 sm:gap-x-8 sm:px-8">
        {groups.map((group) => (
          <button
            key={group.key}
            type="button"
            aria-pressed={group === chosen}
            onClick={() => onShow(group.key)}
            className={`-mb-px min-h-12 whitespace-nowrap border-b-2 text-sm font-medium sm:text-base transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-600 ${
              group === chosen
                ? 'border-red-600 text-red-600'
                : 'border-transparent text-gray-600 hover:text-gray-900'
            }`}
          >
            {group.text} ({group.rows.length})
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="px-5 py-6 text-base text-gray-600 sm:px-8">
          {show === 'help' ? 'Nobody needs help with a quiz right now.' : 'Nobody has finished yet.'}
        </p>
      ) : (
        <ul className="divide-y divide-gray-200">
          {visible.map(({ learner, standing, done, words: status }) => (
            <li
              key={learner.id}
              className="grid items-center gap-x-6 gap-y-1 px-5 py-4 sm:px-8 lg:grid-cols-[minmax(0,1fr)_14rem_16rem]"
            >
              <span className="min-w-0 break-words text-base">
                <span className="font-medium text-gray-900">{learner.name}</span>
                {more && <span className="block text-gray-600">{more(learner.id)}</span>}
              </span>
              {lessons.length > 0 && (
                <span className="flex flex-wrap items-center gap-x-3">
                  <span aria-hidden="true" className="h-2 w-20 shrink-0 overflow-hidden rounded-full bg-gray-200">
                    <span
                      className={`block h-full rounded-full ${BAR[standing]}`}
                      style={{ width: `${(100 * done) / lessons.length}%` }}
                    />
                  </span>
                  <span className="whitespace-nowrap text-base text-gray-600">
                    {done} of {lessons.length} done
                  </span>
                </span>
              )}
              <span className={`text-base lg:col-start-3 lg:text-right ${TONE[standing]}`}>
                {status}
              </span>
            </li>
          ))}
        </ul>
      )}
      {(chosen.rows.length > FIRST || link) && (
        <div className={strip}>
          {chosen.rows.length > FIRST && (
            <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={`${plainLink} min-h-12`}>
              {all ? 'Show fewer' : `Show all ${chosen.rows.length}`}
            </button>
          )}
          {link}
        </div>
      )}
    </div>
  )
}
