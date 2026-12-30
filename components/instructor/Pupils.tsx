'use client'
import { useState } from 'react'
import { initials, plainLearner, type Standing } from '@/lib/instructor-home/plain'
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

export default function Pupils({
  selected,
  courses,
  show,
  onShow,
  onCourse,
}: {
  selected: HomeSelected
  courses: HomeCourse[]
  show: Show
  onShow: (show: Show) => void
  onCourse: (id: string) => void
}) {
  const [all, setAll] = useState(false)
  const { words, lessons, course } = selected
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
  const choices = courses.filter((c) => c.learners || c.id === course.id)

  return (
    <section aria-labelledby="pupils" className="mt-10 sm:mt-12">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h2 id="pupils" tabIndex={-1} className="scroll-mt-24 text-2xl font-medium tracking-tight outline-none">
          Your <span className="font-serif text-3xl italic text-red-600">{words.many}</span>
        </h2>
        {choices.length > 1 ? (
          <label className="flex min-w-0 max-w-full items-center gap-2 text-base text-gray-600">
            in
            <select
              value={course.id}
              onChange={(event) => onCourse(event.target.value)}
              className="min-h-12 min-w-0 max-w-full truncate rounded-xl border border-gray-300 bg-white px-3 text-base text-gray-900 sm:max-w-96"
            >
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="text-base text-gray-600">{course.title}</p>
        )}
      </div>

      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
        <div role="group" aria-label="Show" className="flex justify-between border-b border-gray-200 px-4 sm:justify-start sm:gap-8 sm:px-6">
          {groups.map((group) => (
            <button
              key={group.key}
              type="button"
              aria-pressed={group === chosen}
              onClick={() => onShow(group.key)}
              className={`-mb-px min-h-12 whitespace-nowrap border-b-2 text-sm font-medium transition-colors cursor-pointer sm:text-base ${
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
          <p className="px-5 py-8 text-base text-gray-600 sm:px-6">
            {show === 'help' ? 'Nobody needs help right now.' : 'Nobody has finished yet.'}
          </p>
        ) : (
          <ul className="divide-y divide-gray-200">
            {visible.map(({ learner, standing, done, words: status }) => (
              <li
                key={learner.id}
                className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 px-5 py-4 sm:grid-cols-[auto_1fr_14rem_14rem] sm:px-6"
              >
                <span
                  aria-hidden="true"
                  className="row-span-2 flex h-10 w-10 items-center justify-center self-start rounded-full bg-gray-100 text-sm font-medium text-gray-700 sm:row-span-1"
                >
                  {initials(learner.name)}
                </span>
                <span className="min-w-0 break-words text-base font-medium text-gray-900">{learner.name}</span>
                <span className="col-start-2 flex items-center gap-3 sm:col-start-auto">
                  <span aria-hidden="true" className="h-2 w-20 shrink-0 overflow-hidden rounded-full bg-gray-200">
                    <span
                      className={`block h-full rounded-full ${BAR[standing]}`}
                      style={{ width: `${lessons.length ? (100 * done) / lessons.length : 0}%` }}
                    />
                  </span>
                  <span className="whitespace-nowrap text-base text-gray-600">
                    {done} of {lessons.length} done
                  </span>
                </span>
                <span className={`col-start-2 text-base sm:col-start-auto sm:text-right ${TONE[standing]}`}>
                  {status}
                </span>
              </li>
            ))}
          </ul>
        )}
        {chosen.rows.length > FIRST && (
          <div className="border-t border-gray-200 px-5 sm:px-6">
            <button
              type="button"
              onClick={() => setAll(!all)}
              className="min-h-12 text-base font-medium text-red-600 underline underline-offset-4 hover:text-red-700 cursor-pointer"
            >
              {all ? 'Show fewer' : `Show all ${chosen.rows.length}`}
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
