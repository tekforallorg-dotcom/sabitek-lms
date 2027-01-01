'use client'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { z } from 'zod'
import { mainButton, plainLink, Title } from '@/adaptive/ui/parts'
import CourseFields, { type CourseProblems } from '@/components/course-builder/CourseFields'
import { Dialog, SaveBar } from '@/components/course-builder/parts'
import { EMPTY_COURSE, sameForm, type CourseForm } from '@/components/course-builder/types'
import { useUnsaved } from '@/components/course-builder/useUnsaved'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { useAuth } from '@/hooks/useAuth'
import { inTime } from '@/lib/ask-server'
import { authFetch } from '@/lib/auth-fetch'
import { DIFFICULTY_VALUES } from '@/lib/courses/course-options'
import { supabase } from '@/lib/supabase'
import { generateSlug } from '@/lib/utils'

const courseSchema = z.object({
  title: z.string().min(1, 'Give the course a title.').min(3, 'A title has at least 3 letters.'),
  description: z.string()
    .min(1, 'Say what learners will be able to do.')
    .min(10, 'Write a little more: at least 10 letters.')
    .max(500, 'Write at most 500 letters.'),
  difficulty_level: z.enum(DIFFICULTY_VALUES),
  category: z.string().min(1, 'Choose a category.'),
})

const TITLE_TAKEN = 'There is already a course with this title. Choose a different one.'

export default function CreateCoursePage() {
  const router = useRouter()
  const { user, loading } = useAuth()
  const [form, setForm] = useState<CourseForm>(EMPTY_COURSE)
  const [problems, setProblems] = useState<CourseProblems>({})
  const [creating, setCreating] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [leaving, setLeaving] = useState<null | (() => void)>(null)
  const page = useRef<HTMLFormElement>(null)
  /** The address of a course that was sent and never answered: it may be there by now. */
  const unanswered = useRef<string | null>(null)

  useEffect(() => {
    if (!loading && !user) {
      router.push('/auth/login')
    }
    // Who may be here is decided by the guard around the instructor's pages.
  }, [user, loading, router])

  const [created, setCreated] = useState(false)
  useUnsaved(!created && !sameForm(form, EMPTY_COURSE), (go) => setLeaving(() => go))

  const change = (part: Partial<CourseForm>) => {
    setForm((now) => ({ ...now, ...part }))
    setProblems((now) => Object.fromEntries(Object.entries(now).filter(([name]) => !(name in part))))
  }

  const create = async () => {
    if (!user || creating || uploading) return
    setFailed(null)

    const checked = courseSchema.safeParse(form)
    if (!checked.success) {
      const found: CourseProblems = {}
      for (const { path, message } of checked.error.issues) found[path[0] as keyof CourseForm] ??= message
      setProblems(found)
      const first = (['title', 'description', 'category'] as const).find((name) => found[name])
      page.current?.querySelector?.<HTMLElement>(`[data-field="${first}"]`)?.focus()
      return
    }
    setProblems({})
    setCreating(true)

    try {
      const slug = generateSlug(form.title)

      // Check if slug already exists
      const { data: existingCourse, error: lookError } = await inTime(
        supabase.from('courses').select('id, instructor_id').eq('slug', slug).maybeSingle()
      )
      if (lookError) throw lookError

      if (existingCourse) {
        // Made by the last try, whose answer was lost.
        if (unanswered.current === slug && existingCourse.instructor_id === user.id) {
          setCreated(true)
          router.push(`/instructor/courses/${slug}`)
          return
        }
        setProblems({ title: TITLE_TAKEN })
        return
      }

      // Institution instructors author PROPRIETARY courses: stamp the
      // owning institution so tenancy rules scope visibility to its
      // members and cohorts. Independent instructors stay public (null).
      const memberRes = await inTime(authFetch('/api/institutions/my-membership?for=teaching'))
      // 404: not in an organisation. Anything else is not an answer, and an
      // organisation's course must not be made public because the connection dropped.
      if (!memberRes.ok && memberRes.status !== 404) {
        setFailed('Not created. We could not check your organisation. Check your connection, then try again.')
        return
      }
      const institutionId: string | null = memberRes.ok ? (await memberRes.json()).institution_id : null

      // Create the course
      unanswered.current = slug
      const { error: insertError } = await inTime(
        supabase
          .from('courses')
          .insert({
            institution_id: institutionId,
            title: form.title,
            slug: slug,
            description: form.description,
            difficulty_level: checked.data.difficulty_level,
            category: form.category,
            cover_image_url: form.cover_image_url || null,
            intro_video_url: form.intro_video_url || null,
            is_free: form.is_free,
            price: form.is_free ? 0 : form.price,
            instructor_id: user.id,
            status: 'draft'
          })
          .select('id')
          .single()
      )

      if (insertError) {
        // Somebody else's, which this person may not see.
        if (insertError.code === '23505') {
          unanswered.current = null
          setProblems({ title: TITLE_TAKEN })
          return
        }
        throw insertError
      }

      setCreated(true)
      router.push(`/instructor/courses/${slug}`)
    } catch (err) {
      console.error('Error creating course:', err)
      setFailed('Not created yet. What you typed is still here. Check your connection, then try again.')
    } finally {
      setCreating(false)
    }
  }

  if (loading) {
    return (
      <SabiPageLoader text="Loading..." />
    )
  }

  if (!user) {
    return null
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {leaving && (
        <Dialog
          title="Leave without creating the course?"
          message="What you typed here is not saved anywhere yet."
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
            <CourseFields form={form} change={change} problems={problems} onUploading={setUploading} />
          </div>
          <SaveBar button={<button type="submit" className={mainButton} disabled={creating || uploading}>{creating ? 'Creating...' : 'Create draft'}</button>}>
            {creating ? '' : uploading ? 'Wait for the picture to finish.' : failed}
          </SaveBar>
        </form>
      </main>
    </div>
  )
}
