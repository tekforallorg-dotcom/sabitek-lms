'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { useAuth } from '@/hooks/useAuth'
import { homeStore, useHome } from '@/lib/instructor-home/client'
import { greeting, plainLead } from '@/lib/instructor-home/plain'
import CourseCards from './CourseCards'
import Pupils, { type Show } from './Pupils'
import Steps from './Steps'
import Welcome, { redButton } from './Welcome'

/**
 * The teacher's home page: the one thing to do next, their courses, and how
 * each learner is doing. Three areas, in everyday words.
 */
export default function TeacherHome() {
  const router = useRouter()
  const { user, userProfile } = useAuth()
  const { courses, questions, selected, setup, status, opening } = useHome()
  const [show, setShow] = useState<Show>('all')
  const [note, setNote] = useState<string | null>(null)
  const userId = user?.id ?? null

  useEffect(() => {
    homeStore.start(userId)
    if (userId) homeStore.need('register')
  }, [userId])

  const waiting = status === 'loading' && !selected
  // Choosing another course keeps the page and changes only the parts about it.
  if (waiting && !(opening && courses)) return <SabiPageLoader text="Opening your dashboard..." />

  const name = userProfile?.full_name?.trim().split(/\s+/)[0]
  const known = name && !name.includes('@') ? name : null

  // A refresh that failed leaves the last copy on the page.
  if (status === 'denied' || (status === 'failed' && !selected)) {
    return (
      <div className="min-h-screen bg-gray-50">
        <div role="alert" className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
          <h1 className="text-3xl font-medium tracking-tight">We could not open your dashboard.</h1>
          <p className="mb-6 mt-3 text-lg text-gray-600">
            {status === 'failed'
              ? 'Check your internet connection, then try again.'
              : 'This account cannot see it. Sign in again, or ask your school for help.'}
          </p>
          <button
            type="button"
            className={redButton}
            onClick={() => (status === 'failed' ? homeStore.reload('register') : router.push('/auth/login'))}
          >
            {status === 'failed' ? 'Try again' : 'Sign in'}
          </button>
        </div>
      </div>
    )
  }

  const lead = plainLead(selected, questions)
  const nobodyYet = courses?.every((course) => course.learners === 0)
  const press = async () => {
    setNote(null)
    switch (lead.action) {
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
        {!waiting && <Welcome lead={lead} note={note} onPress={press} />}
        {nobodyYet && setup && <Steps steps={setup} />}
        {courses && courses.length > 0 && <CourseCards courses={courses} words={selected?.words} />}
        {waiting ? (
          <SabiPageLoader text="Opening the course..." />
        ) : (
          selected &&
          selected.learners.length > 0 && (
            <Pupils
              key={selected.course.id}
              selected={selected}
              courses={courses ?? []}
              show={show}
              onShow={setShow}
              onCourse={(id) => {
                setShow('all')
                setNote(null)
                homeStore.choose(id)
              }}
            />
          )
        )}
      </div>
    </div>
  )
}
