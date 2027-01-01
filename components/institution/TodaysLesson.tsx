'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, Loader2 } from 'lucide-react'
import { authFetch } from '@/lib/auth-fetch'
import type { ClassToday } from '@/lib/cohorts/today'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'

/** How often the figures are read again while the teacher is looking. */
const EVERY_MS = 20_000

const secondary = 'h-11 bg-white border border-gray-200 rounded-full shadow-sm'

/** One lesson for the whole class today: chosen here, shown first on every pupil's home screen, with how far they are. */
export default function TodaysLesson({ cohortId }: { cohortId: string }) {
  const [state, setState] = useState<ClassToday | null>(null)
  const [failed, setFailed] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [lesson, setLesson] = useState('')
  const [saving, setSaving] = useState(false)

  /** Goes up with every save: figures asked for before it are of the old choice. */
  const saves = useRef(0)

  const load = useCallback(async () => {
    const asked = saves.current
    try {
      const res = await authFetch(`/api/cohorts/${cohortId}/today`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      if (asked !== saves.current) return
      setState(json.data ?? json)
      setFailed(false)
    } catch {
      if (asked === saves.current) setFailed(true)
    }
  }, [cohortId])

  const running = !!state?.today
  useEffect(() => {
    load()
  }, [load])
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load()
    }, EVERY_MS)
    return () => clearInterval(timer)
  }, [running, load])

  const save = async (lesson_id: string | null) => {
    setSaving(true)
    saves.current++
    try {
      const res = await authFetch(`/api/cohorts/${cohortId}/today`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lesson_id }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error)
      saves.current++
      setState(json.data ?? json)
      setFailed(false)
      setChoosing(false)
      toast.success(lesson_id ? "It is on your pupils' home screens now" : 'Taken off')
    } catch (error) {
      toast.error((error instanceof Error && !(error instanceof TypeError) && error.message) || 'That could not be saved. Check your connection and try again.')
    } finally {
      setSaving(false)
    }
  }

  const courses = state?.courses.filter((course) => course.lessons.length > 0) ?? []
  const today = state?.today
  return (
    <section className="bg-white rounded-xl border border-gray-200 p-6">
      <h3 className="font-medium text-gray-900 mb-1 flex items-center gap-2">
        <BookOpen className="w-5 h-5 text-red-500" />Today&apos;s lesson
      </h3>
      {!state ? (
        failed ? (
          <div role="alert" className="text-sm text-gray-500">
            <p className="mb-3">Today&apos;s lesson could not be loaded.</p>
            <Button variant="outline" onClick={load} className={secondary}>Try again</Button>
          </div>
        ) : (
          <Loader2 className="w-5 h-5 animate-spin text-gray-400" aria-label="Loading" />
        )
      ) : today && !choosing ? (
        <>
          <p className="text-gray-900 font-medium mt-3">{today.lesson_title}</p>
          <p className="text-sm text-gray-500">{today.course_title}</p>
          <dl className="grid grid-cols-3 gap-3 my-5" aria-live="polite">
            {[
              ['In the class', state.pupils],
              ['Opened it', state.opened],
              ['Finished', state.finished],
            ].map(([label, n]) => (
              <div key={label} className="flex flex-col-reverse bg-gray-50 border border-gray-200 rounded-xl p-3">
                <dt className="text-xs text-gray-600">{label}</dt>
                <dd className="text-2xl font-medium text-gray-900 tabular-nums">{n}</dd>
              </div>
            ))}
          </dl>
          {failed && <p role="alert" className="text-sm text-gray-600 mb-3">The figures could not be refreshed. They may be out of date.</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => { setLesson(today.lesson_id); setChoosing(true) }} disabled={saving} className={secondary}>Change lesson</Button>
            <Button variant="outline" onClick={() => save(null)} disabled={saving} className={secondary}>Take it off</Button>
          </div>
        </>
      ) : courses.length === 0 ? (
        <p className="text-sm text-gray-600">This class has no lessons yet. Your school admin adds a course to its programme.</p>
      ) : (
        <>
          <p className="text-sm text-gray-500 mb-4">Choose one and every pupil sees it first when they sign in today.</p>
          <label htmlFor="todays-lesson" className="sr-only">Lesson</label>
          <select
            id="todays-lesson"
            value={lesson}
            onChange={(e) => setLesson(e.target.value)}
            className="w-full h-11 px-3 rounded-xl bg-white border border-gray-200 text-sm text-gray-900 focus:border-red-400 focus:ring-2 focus:ring-red-400 focus:outline-none"
          >
            <option value="">Choose a lesson</option>
            {courses.map((course) => (
              <optgroup key={course.id} label={course.title}>
                {course.lessons.map((one) => (
                  <option key={one.id} value={one.id}>{one.title}</option>
                ))}
              </optgroup>
            ))}
          </select>
          <div className="flex flex-wrap gap-2 mt-3">
            <Button onClick={() => save(lesson)} disabled={saving || !lesson} className="h-11 bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50">
              {saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Start today&apos;s lesson
            </Button>
            {choosing && <Button variant="outline" onClick={() => setChoosing(false)} disabled={saving} className={secondary}>Cancel</Button>}
          </div>
        </>
      )}
    </section>
  )
}
