'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { mainButton, plainLink, Title } from '@/adaptive/ui/parts'
import SabiLoader, { SabiPageLoader } from '@/components/ui/SabiLoader'
import { useAuth } from '@/hooks/useAuth'
import { homeStore, keepFresh, useHome } from '@/lib/instructor-home/client'
import { greeting, plainLead } from '@/lib/instructor-home/plain'
import CourseList from './CourseList'
import NextStep from './NextStep'
import Pupils, { Register, type Show } from './Pupils'
import Steps from './Steps'

export default function TeacherHome() {
  const { user } = useAuth()
  // Another person starts from nothing: no note, no filter and no course of the last one.
  return <HomeOf key={user?.id} />
}

/**
 * The instructor's home page: the one thing to do next, their courses, and how
 * each learner is doing. Three areas, in everyday words.
 *
 * The courses and one course's learners load and fail apart: when the learners
 * cannot be read, the courses are still there, and so is every other course.
 */
function HomeOf() {
  const router = useRouter()
  const { userProfile, institutionName } = useAuth()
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
          <h1 className="text-3xl font-medium tracking-tight text-gray-900 sm:text-5xl">We could not open your dashboard.</h1>
          <p className="mb-6 mt-3 text-lg text-gray-600">
            {status === 'denied'
              ? 'This account cannot see it. Sign in again, or ask your organisation for help.'
              : 'Check your internet connection, then try again.'}
          </p>
          <button
            type="button"
            className={mainButton}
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
  const old = status === 'failed' || listStatus === 'failed'
  const asking = status === 'loading' || listStatus === 'loading'
  const found = plainLead({ courses, selected, waiting: questions, doubt: unsure ? 'answer' : old || asking ? 'old' : null })
  // Not known yet is not the same as not to be had: while an answer is on its way, it is waited for.
  const lead = found?.action === 'retry' && asking ? null : found
  const nobodyYet = courses.every((course) => course.learners === 0)
  const about = selected?.course.id ?? opening
  const title = selected?.course.title ?? courses.find((course) => course.id === about)?.title ?? null
  const showPupils = selected ? selected.learners.length > 0 || !nobodyYet : courses.length > 0
  // What may be wrong with the figures, unless the sentence says so itself.
  const warning =
    !ready || lead?.action === 'retry'
      ? null
      : old
        ? { says: 'This may be out of date. We could not get the latest.', button: 'Try again' }
        : unsure
          ? { says: 'We are still checking if an answer you sent was saved. The number of questions may change.', button: 'Check again' }
          : questions === null && listStatus === 'ready'
            ? { says: 'We could not count the questions waiting for you.', button: 'Try again' }
            : null

  const press = async () => {
    setNote(null)
    switch (lead?.action) {
      case 'create':
        return router.push('/instructor/courses/create')
      case 'course':
        return router.push(`/instructor/courses/${lead.course!.slug}`)
      case 'questions':
        return router.push(lead.course ? `/instructor/questions?course=${lead.course.id}` : '/instructor/questions')
      case 'retry':
        return retry()
      case 'pupils': {
        setShow(lead.people.length ? 'help' : 'all')
        const heading = document.getElementById('pupils')
        heading?.scrollIntoView({ block: 'start' })
        heading?.focus({ preventScroll: true })
        return
      }
      case 'share': {
        const link = `${window.location.origin}/courses/${lead.course!.slug}`
        try {
          await navigator.clipboard.writeText(link)
          setNote('Copied. Now paste it in WhatsApp or an email.')
        } catch {
          setNote(`Here is the link: ${link}`)
        }
      }
    }
  }

  const hello = greeting(new Date().getHours())
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-7xl px-4 pb-24 pt-8 sm:px-6 sm:pt-10 lg:px-8">
        {institutionName && <p className="mb-2 break-words text-lg text-gray-600">{institutionName}</p>}
        {known ? (
          <Title as="h1" size="text-4xl sm:text-5xl">{`${hello}, ${known}`}</Title>
        ) : (
          <h1 className="text-4xl font-medium tracking-tight text-gray-900 sm:text-5xl">{hello}</h1>
        )}
        {warning && (
          <div role="alert" className="mt-6 flex flex-wrap items-center gap-x-4 rounded-xl border border-gray-200 bg-white px-5 py-1 text-base text-gray-700 sm:px-8">
            {warning.says}
            <button type="button" onClick={retry} className={`${plainLink} min-h-12`}>
              {warning.button}
            </button>
          </div>
        )}
        <div className="mt-8 space-y-10">
          {lead ? (
            <div>
              <NextStep lead={lead} note={note} onPress={press} />
              {nobodyYet && setup && <Steps steps={setup} />}
            </div>
          ) : (
            asking && (
              <div className="rounded-xl border border-gray-200 bg-white">
                <SabiLoader text="Looking at what needs you..." className="py-16" />
              </div>
            )
          )}
          {courses.length > 0 && <CourseList courses={courses} words={selected?.words} />}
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
                <Register
                  key={selected.course.id}
                  selected={selected}
                  show={show}
                  onShow={setShow}
                  link={
                    <Link href={`/instructor/courses/${selected.course.slug}/analytics`} className={`${plainLink} min-h-12`}>
                      See this course’s results
                    </Link>
                  }
                />
              ) : loading ? (
                <div className="rounded-xl border border-gray-200 bg-white">
                  <SabiLoader text="Opening the course..." className="py-16" />
                </div>
              ) : (
                <div role="alert" className="rounded-xl border border-gray-200 bg-white px-5 py-6 sm:px-8">
                  <p className="text-base text-gray-900">We could not open this list. Your courses are not affected.</p>
                  <button type="button" className={`${mainButton} mt-4`} onClick={retry}>
                    Try again
                  </button>
                </div>
              )}
            </Pupils>
          )}
        </div>
      </div>
    </div>
  )
}
