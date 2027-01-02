'use client'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { z } from 'zod'
import { mainButton, plainLink, Title } from '@/adaptive/ui/parts'
import CourseFields, { type CourseProblems } from '@/components/course-builder/CourseFields'
import { thisDevice } from '@/components/course-builder/device'
import { Dialog, SaveBar } from '@/components/course-builder/parts'
import { coursePlace } from '@/components/course-builder/places'
import Recovery, { standing } from '@/components/course-builder/Recovery'
import { EMPTY_COURSE, type Course, type CourseForm } from '@/components/course-builder/types'
import { useUnsaved } from '@/components/course-builder/useUnsaved'
import { useWork, Work } from '@/components/course-builder/work'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { useAuth } from '@/hooks/useAuth'
import { DIFFICULTY_VALUES } from '@/lib/courses/course-options'

const courseSchema = z.object({
  title: z.string().min(1, 'Give the course a title.').min(3, 'A title has at least 3 letters.'),
  description: z.string()
    .min(1, 'Say what learners will be able to do.')
    .min(10, 'Write a little more: at least 10 letters.')
    .max(500, 'Write at most 500 letters.'),
  difficulty_level: z.enum(DIFFICULTY_VALUES),
  category: z.string().min(1, 'Choose a category.'),
})

export default function CreateCoursePage() {
  const router = useRouter()
  const { user, loading } = useAuth()
  const [work, setWork] = useState<Work<CourseForm, Course> | null>(null)
  // What happens to the typed text: see work.ts.
  useWork(work)
  const [problems, setProblems] = useState<CourseProblems>({})
  const [leaving, setLeaving] = useState<null | (() => void)>(null)
  const page = useRef<HTMLFormElement>(null)

  useEffect(() => {
    if (!loading && !user) {
      router.push('/auth/login')
    }
    // Who may be here is decided by the guard around the instructor's pages.
  }, [user, loading, router])

  const userId = user?.id
  useEffect(() => {
    if (!userId) return
    setWork(new Work<CourseForm, Course>({
      device: thisDevice(), user: userId, course: 'new', newItem: 'course', itemOf: () => 'course', start: EMPTY_COURSE, row: null, place: coursePlace(userId),
    }))
  }, [userId])

  useUnsaved(!!work?.unsaved, (go) => {
    work?.flush()
    setLeaving(() => go)
  })

  const create = async () => {
    if (!work || work.busy) return
    const checked = courseSchema.safeParse(work.form)
    if (!checked.success) {
      const found: CourseProblems = {}
      for (const { path, message } of checked.error.issues) found[path[0] as keyof CourseForm] ??= message
      setProblems(found)
      const first = (['title', 'description', 'category'] as const).find((name) => found[name])
      page.current?.querySelector?.<HTMLElement>(`[data-field="${first}"]`)?.focus()
      return
    }
    setProblems({})
    // Opened when all of it is there. With something typed meanwhile, this page stays.
    if ((await work.save()) === 'saved') router.push(`/instructor/courses/${work.row!.slug}`)
    else if (work.fault && work.fault.where in work.form) setProblems({ [work.fault.where]: work.fault.message })
  }

  if (loading) {
    return (
      <SabiPageLoader text="Loading..." />
    )
  }

  if (!user || !work) {
    return null
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {leaving && (
        <Dialog
          title={work.row ? 'Leave without saving the rest?' : 'Leave without creating the course?'}
          message={work.onDevice ? 'What you typed stays on this device, and is offered the next time you create a course here.' : 'What you typed here is not saved yet.'}
          onClose={() => setLeaving(null)}
          actions={[
            { label: 'Leave', onClick: () => { setLeaving(null); leaving() } },
            { label: 'Keep writing', onClick: () => setLeaving(null), main: true },
          ]}
        />
      )}
      <main className="mx-auto max-w-3xl px-4 pb-24 pt-4 sm:px-6 sm:pt-6">
        <Link href="/instructor" className={plainLink}>Back to courses</Link>
        <div className="mt-1"><Title as="h1" size="text-4xl sm:text-5xl">What will you teach?</Title></div>
        <p className="mb-8 mt-3 text-lg text-gray-600">Learners cannot see your course until you publish it. You write the lessons next.</p>

        <form
          ref={page}
          noValidate
          className="rounded-xl border border-gray-200 bg-white"
          onSubmit={(event) => {
            event.preventDefault()
            create()
          }}
        >
          <div className="px-4 pb-2 pt-6 sm:px-8 sm:pt-8">
            <Recovery work={work} what="course" className="mb-6" tell={(other) => <><p className="font-medium text-gray-900">{other.title}</p><p className="whitespace-pre-line">{other.description}</p></>} />
            <CourseFields
              key={work.page}
              form={work.form}
              change={(part) => {
                work.type(part)
                setProblems((now) => Object.fromEntries(Object.entries(now).filter(([name]) => !(name in part))))
              }}
              problems={problems}
              onUploading={work.uploading}
            />
          </div>
          <SaveBar button={<button type="submit" className={mainButton} disabled={work.busy}>{work.state === 'saving' ? 'Creating...' : work.conflict ? 'Save mine instead' : work.row ? 'Save and go on' : 'Create draft'}</button>}>
            {work.state === 'saving' ? '' : work.row && work.differs && !work.conflict && work.state === 'saved' ? 'Your course is created. You wrote more since: save it, then go on.' : Object.keys(problems).length > 0 ? null : standing(work as never, { live: false })}
          </SaveBar>
        </form>
      </main>
    </div>
  )
}
