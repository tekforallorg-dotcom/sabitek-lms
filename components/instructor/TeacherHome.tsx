'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import SabiLoader, { SabiPageLoader } from '@/components/ui/SabiLoader'
import { useAuth } from '@/hooks/useAuth'
import { homeStore, keepFresh, useHome } from '@/lib/instructor-home/client'
import { greeting, plainLead } from '@/lib/instructor-home/plain'
import CourseCards from './CourseCards'
import Pupils, { Register, type Show } from './Pupils'
import Steps from './Steps'
import Welcome, { redButton } from './Welcome'

/**
 * The teacher's home page: the one thing to do next, their courses, and how
 * each learner is doing. Three areas, in everyday words.
 *
 * The courses and one course's learners load and fail apart: when the learners
 * cannot be read, the courses are still there, and so is every other course.
 */
export default function TeacherHome() {
  const router = useRouter()
  const { userProfile } = useAuth()
  const { courses, questions, selected, setup, status, listStatus, opening, unsure } = useHome()
  const [show, setShow] = useState<Show>('all')
  const [note, setNote] = useState<string | null>(null)
  const failed = status === 'failed' && !selected

  useEffect(() => {
    homeStore.reload('register')
    return keepFresh()
  }, [])

  const name = userProfile?.full_name?.trim().split(/\s+/)[0]
  const known = name && !name.includes('@') ? name : null
  const retry = () => homeStore.reload('register')

  if (status === 'denied' || (failed && !courses?.length && listStatus === 'failed')) {
    return (
      <div className="min-h-screen bg-gray-50">
        <div role="alert" className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
          <h1 className="text-3xl font-medium tracking-tight">We could not open your dashboard.</h1>
          <p className="mb-6 mt-3 text-lg text-gray-600">
            {status === 'denied'
              ? 'This account cannot see it. Sign in again, or ask your school for help.'
              : 'Check your internet connection, then try again.'}
          </p>
          <button
            type="button"
            className={redButton}
            onClick={() => (status === 'denied' ? router.push('/auth/login') : retry())}
          >
            {status === 'denied' ? 'Sign in' : 'Try again'}
          </button>
        </div>
      </div>
    )
  }

  const loading = status === 'loading' && !selected
  // Having no course is said only when the server has said it.
  const none = courses?.length === 0 && listStatus === 'ready'
  if (!courses || (courses.length === 0 && !none)) return <SabiPageLoader text="Opening your dashboard..." />

  const ready = selected !== null || none
  const lead = ready ? plainLead(selected, questions) : null
  const nobodyYet = courses.every((course) => course.learners === 0)
  const about = selected?.course.id ?? opening
  const title = selected?.course.title ?? courses.find((course) => course.id === about)?.title ?? null
  const showPupils = selected ? selected.learners.length > 0 || !nobodyYet : courses.length > 0

  const press = async () => {
    setNote(null)
    switch (lead?.action) {
      case 'create':
        return router.push('/instructor/courses/create')
      case 'course':
        return router.push(`/instructor/courses/${selected!.course.slug}`)
      case 'questions':
        return router.push(questions ? '/instructor/questions' : `/instructor/questions?course=${selected!.course.id}`)
      case 'pupils': {
        setShow(lead.people.length ? 'help' : 'all')
        const heading = document.getElementById('pupils')
        heading?.scrollIntoView({ block: 'start' })
        heading?.focus({ preventScroll: true })
        return
      }
      case 'share': {
        const link = `${window.location.origin}/courses/${selected!.course.slug}`
        try {
          await navigator.clipboard.writeText(link)
          setNote('Copied. Now paste it in WhatsApp or an email.')
        } catch {
          setNote(`Here is the link: ${link}`)
        }
      }
    }
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-7xl px-4 pb-24 pt-8 sm:px-6 sm:pt-10 lg:px-8">
        <h1 className="mb-6 text-3xl font-medium tracking-tight sm:text-4xl">
          {greeting(new Date().getHours())}
          {known && (
            <>
              , <span className="font-serif text-4xl italic text-red-600 sm:text-5xl">{known}</span>
            </>
          )}
        </h1>
        {(status === 'failed' || unsure) && ready && (
          <div role="alert" className="mb-6 flex flex-wrap items-center gap-x-4 rounded-xl border border-gray-200 bg-white px-5 py-2 text-base text-gray-700">
            {status === 'failed'
              ? 'This may be out of date. We could not get the latest.'
              : 'We are still checking if an answer you sent was saved. The number of questions may change.'}
            <button
              type="button"
              onClick={retry}
              className="min-h-12 font-medium text-red-600 underline underline-offset-4 hover:text-red-700 cursor-pointer"
            >
              {status === 'failed' ? 'Try again' : 'Check again'}
            </button>
          </div>
        )}
        {lead && <Welcome lead={lead} note={note} onPress={press} />}
        {nobodyYet && setup && <Steps steps={setup} />}
        {courses.length > 0 && <CourseCards courses={courses} words={selected?.words} />}
        {showPupils && (
          <Pupils
            course={about}
            title={title}
            courses={courses}
            many={selected?.words.many ?? 'learners'}
            onCourse={(id) => {
              setShow('all')
              setNote(null)
              homeStore.choose(id)
            }}
          >
            {selected ? (
              <Register key={selected.course.id} selected={selected} show={show} onShow={setShow} />
            ) : loading ? (
              <SabiLoader text="Opening the course..." className="py-16" />
            ) : (
              <div role="alert" className="rounded-xl border border-gray-200 bg-white px-5 py-8 sm:px-6">
                <p className="mb-4 text-base text-gray-900">
                  We could not open this list. Your courses are not affected.
                </p>
                <button type="button" className={redButton} onClick={retry}>
                  Try again
                </button>
              </div>
            )}
          </Pupils>
        )}
      </div>
    </div>
  )
}
