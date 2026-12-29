'use client'
import Link from 'next/link'
import { useEffect } from 'react'
import PageFailed from '@/components/shell/PageFailed'
import PageWait from '@/components/shell/PageWait'
import shell from '@/components/shell/shell.module.css'
import { homeStore, useHome } from '@/lib/instructor-home/client'
import { plainDate } from '@/lib/instructor-home/dates'
import type { HomeCourse } from '@/lib/instructor-home/types'
import css from './home.module.css'

const STATUS: Record<HomeCourse['status'], string> = { published: 'Published', draft: 'Draft', archived: 'Archived' }

/** Every course this instructor has, as a plain list. Titles open the builder. */
export default function CourseList() {
  const { home, status } = useHome()
  useEffect(() => {
    homeStore.refresh()
  }, [])

  if (!home) {
    return status === 'failed' ? (
      <PageFailed sentence="We couldn’t open your courses." onRetry={homeStore.reload} />
    ) : (
      <PageWait title="Courses" text="Opening your courses" />
    )
  }

  const { courses } = home
  return (
    <div className={shell.page}>
      <div className={css.opener}>
        <div>
          <h1 className={shell.h1}>Courses</h1>
          {courses.length === 0 && (
            <p className={shell.support}>You have no courses yet. Nobody sees a course until you publish it.</p>
          )}
        </div>
        <Link className={shell.primary} href="/instructor/courses/create">
          Create a course
        </Link>
      </div>

      {courses.length > 0 && (
        <table className={css.courses}>
          <thead>
            <tr>
              <th scope="col">Course</th>
              <th scope="col">Status</th>
              <th scope="col" className={css.number}>
                Lessons
              </th>
              <th scope="col" className={css.number}>
                Learners
              </th>
              <th scope="col">
                <span className={shell.srOnly}>Open</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {courses.map((course) => (
              <tr key={course.id}>
                <th scope="row">
                  <Link href={`/instructor/courses/${course.slug}`}>{course.title}</Link>
                  {course.createdAt && (
                    <span className={shell.quiet}>
                      Created {plainDate(course.createdAt)}
                      <span className={css.onPhone}>
                        {' '}
                        · {STATUS[course.status]} · {course.lessons} {course.lessons === 1 ? 'lesson' : 'lessons'} ·{' '}
                        {course.learners} {course.learners === 1 ? 'learner' : 'learners'}
                      </span>
                    </span>
                  )}
                </th>
                <td className={css.offPhone}>{STATUS[course.status]}</td>
                <td className={`${css.number} ${css.offPhone}`}>{course.lessons}</td>
                <td className={`${css.number} ${css.offPhone}`}>{course.learners}</td>
                <td>
                  <span className={css.courseLinks}>
                    <Link href="/instructor" onClick={() => homeStore.choose(course.id)} aria-label={`Register for ${course.title}`}>
                      Register
                    </Link>
                    <Link href={`/instructor/courses/${course.slug}/analytics`} aria-label={`Analytics for ${course.title}`}>
                      Analytics
                    </Link>
                    <Link href={`/courses/${course.slug}`} aria-label={`Preview ${course.title}`}>
                      Preview
                    </Link>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
