'use client'
import Image from 'next/image'
import Link from 'next/link'
import { useState } from 'react'
import { resolveImage } from '@/lib/image-loader'
import { coverFor } from '@/lib/instructor-home/covers'
import { inUseFirst } from '@/lib/instructor-home/plain'
import type { HomeCourse, HomeSelected } from '@/lib/instructor-home/types'

const FIRST = 3
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const STATUS: Record<HomeCourse['status'], string | null> = {
  published: null,
  draft: 'Not published yet',
  unpublished: 'Closed to new learners',
  archived: 'Archived',
}

export default function CourseCards({
  courses,
  words = { one: 'learner', many: 'learners' },
}: {
  courses: HomeCourse[]
  /** What this school calls its learners. */
  words?: HomeSelected['words']
}) {
  const [all, setAll] = useState(false)
  const inOrder = inUseFirst(courses)
  return (
    <section aria-labelledby="courses" className="mt-10 sm:mt-12">
      <div className="mb-4 flex items-baseline justify-between gap-4">
        <h2 id="courses" className="text-2xl font-medium tracking-tight">
          Your <span className="font-serif text-3xl italic text-red-600">courses</span>
        </h2>
        <Link href="/instructor/courses/create" className="py-2 text-base font-medium underline underline-offset-4">
          New course
        </Link>
      </div>
      <ul className="grid gap-4 sm:grid-cols-2 sm:gap-6 lg:grid-cols-3">
        {(all ? inOrder : inOrder.slice(0, FIRST)).map((course) => (
          <li key={course.id}>
            <Link
              href={`/instructor/courses/${course.slug}`}
              className="group flex h-full overflow-hidden sm:block rounded-xl border border-gray-200 bg-white text-gray-900 transition-colors hover:border-gray-400 hover:text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
            >
              <span className="relative block min-h-28 w-2/5 shrink-0 bg-gray-100 sm:h-44 sm:w-auto">
                <Cover course={course} />
              </span>
              <span className="block min-w-0 flex-1 p-4 sm:p-5">
                <span className="line-clamp-2 text-lg font-medium leading-snug group-hover:underline group-hover:underline-offset-4">
                  {course.title}
                </span>
                <span className="mt-1 block text-base text-gray-600">
                  {STATUS[course.status] ??
                    (course.learners === null
                      ? count(course.lessons, 'lesson', 'lessons')
                      : `${count(course.learners, words.one, words.many)}, ${count(course.lessons, 'lesson', 'lessons')}`)}
                </span>
                {course.status === 'draft' && (
                  <span className="mt-2 block text-base font-medium text-red-600">Finish it</span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {courses.length > FIRST && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="mt-4 py-2 text-base font-medium text-red-600 underline underline-offset-4 hover:text-red-700 cursor-pointer"
        >
          {all ? 'Show fewer' : `Show all ${courses.length} courses`}
        </button>
      )}
    </section>
  )
}

/** The course's own picture, or a drawn one when it has none, may not be loaded or does not load. */
function Cover({ course }: { course: HomeCourse }) {
  const [broken, setBroken] = useState(false)
  const own = course.cover && !broken ? resolveImage(course.cover) : null
  return (
    <Image
      src={own ?? coverFor(course.title)}
      alt=""
      fill
      sizes="(max-width: 640px) 40vw, 400px"
      onError={() => setBroken(true)}
      className="object-cover"
    />
  )
}
