'use client'
import Link from 'next/link'
import { useState } from 'react'
import { Block, plainLink } from '@/adaptive/ui/parts'
import { inUseFirst } from '@/lib/instructor-home/plain'
import type { HomeCourse, HomeSelected } from '@/lib/instructor-home/types'

const FIRST = 3
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const STATE: Record<HomeCourse['status'], string> = {
  published: 'Published',
  draft: 'Draft',
  unpublished: 'Not published',
  archived: 'Archived',
}

/** Their courses, the ones in use first. The whole row opens the course. */
export default function CourseList({
  courses,
  words = { one: 'learner', many: 'learners' },
}: {
  courses: HomeCourse[]
  /** What this organisation calls its learners. */
  words?: HomeSelected['words']
}) {
  const [all, setAll] = useState(false)
  const inOrder = inUseFirst(courses)
  return (
    <Block id="courses" title="Your courses" link={{ href: '/instructor/courses/create', label: 'New course' }}>
      <ul className="divide-y divide-gray-200">
        {(all ? inOrder : inOrder.slice(0, FIRST)).map((course) => (
          <li key={course.id} className="first:[&>a]:rounded-t-xl last:[&>a]:rounded-b-xl">
            <Link
              href={`/instructor/courses/${course.slug}`}
              className="group grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 px-5 py-5 text-gray-900 hover:bg-gray-50 hover:text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600 sm:px-8 lg:grid-cols-[minmax(0,1fr)_12rem_6rem]"
            >
              <span className="min-w-0">
                <span className="block break-words text-lg font-medium sm:text-xl">{course.title}</span>
                <span className="mt-1 block text-base text-gray-600">
                  {course.learners === null ? `${cap(words.many)} not counted` : course.learners === 0 ? `No ${words.many} yet` : count(course.learners, words.one, words.many)}
                  {' · '}
                  {course.lessons === null ? 'lessons not counted' : count(course.lessons, 'lesson', 'lessons')}
                </span>
              </span>
              <span className="order-last col-span-2 mt-1 text-base text-gray-600 lg:order-none lg:col-span-1 lg:mt-0">
                <span className="sr-only">, </span>
                {STATE[course.status]}
              </span>
              <span className="text-base font-medium text-red-600 underline-offset-4 group-hover:underline lg:text-right">Open</span>
            </Link>
          </li>
        ))}
      </ul>
      {courses.length > FIRST && (
        <div className="border-t border-gray-200 px-5 sm:px-8">
          <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={`${plainLink} min-h-12`}>
            {all ? 'Show fewer' : `Show all ${courses.length}`}
          </button>
        </div>
      )}
    </Block>
  )
}

const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)
