'use client'
import Link from 'next/link'
import { useState } from 'react'
import type { View } from '@/adaptive/blocks/views'
import { count, say, type Words } from '@/adaptive/packs/words'
import { Block, Line, plainLink } from '@/adaptive/ui/parts'
import type { CourseRow, MyCourses as Figures } from './data.server'

/** More than this is opened when they ask. */
const SHOWN = 6

export function courseSays({ behind, closed, lessons, done, started }: CourseRow, words: Words): string {
  if (closed) return 'Not open to you any more.'
  if (behind) return behind.ready ? `Finish ${behind.title} first.` : `Opens after ${behind.title}, which is not ready yet.`
  if (lessons === 0) return `No ${words.lessons} yet`
  if (done === lessons) return lessons === 1 ? `Finished. 1 ${words.lesson}` : `All ${lessons} ${words.lessons} finished`
  return started ? `${done} of ${count(lessons, 'lesson', words)} finished` : `Not started. ${count(lessons, 'lesson', words)}`
}

/** "Digital Skills programme · 1 of 3 courses finished · Sponsored" */
export function programSays(program: NonNullable<Figures['groups'][number]['program']>, words: Words): string {
  const { name, finished, done, courses, sponsored } = program
  const far = finished ? 'Finished' : courses > 0 && `${done} of ${count(courses, 'course', words)} finished`
  return [name, far, sponsored && 'Sponsored'].filter(Boolean).join(' · ')
}

const Row = ({ row, words }: { row: CourseRow; words: Words }) => {
  const shut = row.closed || !!row.behind
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-3 px-5 py-4 sm:px-8 sm:py-5 lg:grid-cols-[minmax(0,1fr)_24rem_4rem]">
      <div className={`min-w-0 ${shut ? 'col-span-2 lg:col-span-3' : ''}`}>
        <h3 className={`break-words text-lg font-medium sm:text-xl ${shut ? 'text-gray-600' : 'text-gray-900'}`}>{row.title}</h3>
        <p className="mt-1 text-base text-gray-600">{courseSays(row, words)}</p>
      </div>
      {!shut && (
        <>
          <div className={`order-last col-span-2 lg:order-none lg:col-span-1 ${row.started ? '' : 'hidden lg:block'}`}>{row.lessons > 0 && <Line of={row.lessons} done={row.done} />}</div>
          <Link href={row.href} className={`${plainLink} min-h-12 justify-end`}>Open<span className="sr-only"> {row.title}</span></Link>
        </>
      )}
    </li>
  )
}

const MyCourses: View<'my_courses'> = ({ figures: { groups }, title, words }) => {
  const [all, setAll] = useState(false)
  const total = groups.reduce((sum, { rows }) => sum + rows.length, 0)
  let room = all ? total : SHOWN
  const shown = groups
    .map(({ program, rows }) => {
      const some = rows.slice(0, room)
      room -= some.length
      return { program, rows: some }
    })
    .filter(({ rows }) => rows.length > 0)
  return (
    <div id="my-courses" tabIndex={-1} className="h-full scroll-mt-24 rounded-xl focus:outline focus:outline-2 focus:outline-offset-8 focus:outline-red-600">
    <Block id="my_courses" title={title} beside={groups.length === 1 && groups[0].program ? programSays(groups[0].program, words) : null}>
      <div className="divide-y divide-gray-200">
        {shown.map(({ program, rows }) => (
          <div key={program?.name ?? ''}>
            {groups.length > 1 && <p className="px-5 pt-5 text-base text-gray-600 sm:px-8">{program ? programSays(program, words) : say('Other {courses}', words)}</p>}
            <ul className="divide-y divide-gray-200">{rows.map((row) => <Row key={row.id} row={row} words={words} />)}</ul>
          </div>
        ))}
        {total > SHOWN && (
          <div className="px-5 py-2 sm:px-8">
            <button type="button" aria-expanded={all} className={`${plainLink} min-h-12`} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${total}`}</button>
          </div>
        )}
      </div>
    </Block>
    </div>
  )
}
export default MyCourses
