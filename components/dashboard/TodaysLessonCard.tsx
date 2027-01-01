'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, CheckCircle } from 'lucide-react'
import { authFetch } from '@/lib/auth-fetch'
import type { PupilToday } from '@/lib/cohorts/today'

const SAYS: Record<PupilToday['state'], string> = {
  open: 'Start',
  done: 'Look again',
  locked: 'Finish the lessons before it first',
}

/** The lesson the teacher chose for today, first on the pupil's home screen. Nothing when there is none. */
export default function TodaysLessonCard() {
  const [lessons, setLessons] = useState<PupilToday[]>([])

  useEffect(() => {
    let gone = false
    authFetch('/api/learner/today')
      .then(async (res) => {
        if (!res.ok) return
        const json = await res.json()
        if (!gone) setLessons((json.data ?? json).lessons)
      })
      // The rest of the page says so when the connection is down.
      .catch(() => {})
    return () => {
      gone = true
    }
  }, [])

  return lessons.map((lesson) => (
    <Link
      key={lesson.cohort_id}
      href={lesson.href}
      className="mb-6 flex flex-wrap items-center justify-between gap-4 bg-red-600 hover:bg-red-700 text-white rounded-xl p-5 ring-1 ring-red-600/50 transition-colors"
    >
      <span className="min-w-0">
        <span className="block text-xs font-medium text-white/80">Today&apos;s lesson · {lesson.cohort_name}</span>
        <span className="block text-lg font-medium">{lesson.lesson_title}</span>
        <span className="block text-sm text-white/80">{lesson.course_title}</span>
      </span>
      <span className="inline-flex items-center gap-2 min-h-11 px-5 rounded-full bg-white text-red-600 text-sm font-medium">
        {lesson.state === 'done' && <CheckCircle className="w-4 h-4" />}
        {SAYS[lesson.state]}
        <ArrowRight className="w-4 h-4" />
      </span>
    </Link>
  ))
}
