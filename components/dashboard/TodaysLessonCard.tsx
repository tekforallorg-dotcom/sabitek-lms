'use client'
import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowRight, CheckCircle, Loader2 } from 'lucide-react'
import { answerOf, askServer } from '@/lib/ask-server'
import { authFetch } from '@/lib/auth-fetch'
import type { PupilToday } from '@/lib/cohorts/today'

/** A page left open hears of a new lesson this often, and when the pupil comes back to it. */
const EVERY_MS = 120_000

const SAYS: Record<PupilToday['state'], string> = {
  open: 'Start',
  done: 'Look again',
  locked: 'Finish the lessons before it first',
}

/** The lesson the teacher chose for today, first on the pupil's home screen. Nothing when there is none. */
export default function TodaysLessonCard() {
  const router = useRouter()
  const [lessons, setLessons] = useState<PupilToday[]>([])
  const [failed, setFailed] = useState(false)
  const [starting, setStarting] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const load = useCallback(async () => {
    const answer = await askServer<{ lessons: PupilToday[] }>('/api/learner/today')
    // What is on the screen stays when this look failed.
    setFailed(answer.kind !== 'ok')
    if (answer.kind === 'ok') setLessons(answer.data.lessons ?? [])
  }, [])

  useEffect(() => {
    load()
    const look = () => {
      if (document.visibilityState === 'visible') load()
    }
    const timer = setInterval(look, EVERY_MS)
    document.addEventListener('visibilitychange', look)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', look)
    }
  }, [load])

  const start = async (lesson: PupilToday) => {
    setStarting(lesson.cohort_id)
    setProblem(null)
    let refusal: string | null = null
    const answer = await answerOf<{ href: string }>(async (signal) => {
      const res = await authFetch('/api/learner/today', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cohort_id: lesson.cohort_id }),
        signal,
      })
      if (res.status === 409) refusal = (await res.clone().json().catch(() => null))?.error ?? null
      return res
    })
    if (answer.kind === 'ok') {
      router.push(answer.data.href)
      return
    }
    setStarting(null)
    setProblem(refusal ?? 'The lesson did not open. Check your internet connection, then press it again.')
    if (refusal) load()
  }

  return (
    <>
      {failed && lessons.length === 0 && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 bg-white border border-gray-200 rounded-xl p-4">
          <p className="text-sm text-gray-600">We could not check for today&apos;s lesson.</p>
          <button type="button" onClick={load} className="min-h-11 px-5 rounded-full border border-gray-200 text-sm font-medium text-gray-900 hover:bg-gray-50 cursor-pointer">
            Try again
          </button>
        </div>
      )}
      {lessons.map((lesson) => (
        <button
          key={lesson.cohort_id}
          type="button"
          onClick={() => start(lesson)}
          disabled={starting !== null}
          className="w-full text-left flex flex-wrap items-center justify-between gap-4 bg-red-600 hover:bg-red-700 text-white rounded-xl p-5 ring-1 ring-red-600/50 transition-colors cursor-pointer"
        >
          <span className="min-w-0">
            <span className="block text-xs font-medium text-white/80">Today&apos;s lesson · {lesson.cohort_name}</span>
            <span className="block text-lg font-medium">{lesson.lesson_title}</span>
            <span className="block text-sm text-white/80">{lesson.course_title}</span>
          </span>
          <span className="inline-flex items-center gap-2 min-h-11 px-5 rounded-full bg-white text-red-600 text-sm font-medium">
            {lesson.state === 'done' && <CheckCircle className="w-4 h-4" />}
            {starting === lesson.cohort_id ? 'Opening...' : SAYS[lesson.state]}
            {starting === lesson.cohort_id ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
          </span>
        </button>
      ))}
      {problem && <p role="alert" className="text-sm text-red-700">{problem}</p>}
    </>
  )
}
