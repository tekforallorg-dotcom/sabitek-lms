'use client'
import Link from 'next/link'
import { useEffect } from 'react'
import PageFailed from '@/components/shell/PageFailed'
import PageWait from '@/components/shell/PageWait'
import shell from '@/components/shell/shell.module.css'
import { homeStore, useHome } from '@/lib/instructor-home/client'
import { plainDate } from '@/lib/instructor-home/dates'
import { STATUS_WORDS } from '@/lib/instructor-home/search'
import css from './home.module.css'

/** Every course this instructor has, as a plain list. Titles open the builder. */
export default function CourseList() {
  const { courses, listStatus } = useHome()
  useEffect(() => {
    homeStore.need('list')
  }, [])
  const retry = () => homeStore.reload('list')

  if (listStatus === 'denied') return <PageFailed denied onRetry={retry} />
  if (!courses) {
    return listStatus === 'failed' ? (
      <PageFailed sentence="We couldn’t open your courses." onRetry={retry} />
    ) : (
      <PageWait title="Courses" text="Opening your courses" />
    )
  }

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
                        · {STATUS_WORDS[course.status]} · {course.lessons} {course.lessons === 1 ? 'lesson' : 'lessons'} ·{' '}
                        {course.learners === null
                          ? 'learners not counted'
                          : `${course.learners} ${course.learners === 1 ? 'learner' : 'learners'}`}
                      </span>
                    </span>
                  )}
                </th>
                <td className={css.offPhone}>{STATUS_WORDS[course.status]}</td>
                <td className={`${css.number} ${css.offPhone}`}>{course.lessons}</td>
                <td className={`${css.number} ${css.offPhone}`}>{course.learners ?? 'Not counted'}</td>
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
