'use client'
import { useState, useEffect, useRef } from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import Image from 'next/image'
import Link from 'next/link'
import { useAuth } from '@/hooks/useAuth'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import PreviewBanner from '@/components/courses/PreviewBanner'
import CourseOutline from '@/components/viewer/CourseOutline'
import { actionRow, card, LessonLine, MessageBox, Notice, quietLink, wideButton, type Message } from '@/components/viewer/parts'
import { courseStep, lockedSentence } from '@/components/viewer/steps'
import { Title } from '@/adaptive/ui/parts'
import { signInPath } from '@/lib/post-auth-redirect'
import { resolveImage } from '@/lib/image-loader'
import { askServer } from '@/lib/ask-server'
import { buildLessonSequence, computeLockMap, lessonToContinue, type LockInfo } from '@/lib/lesson-gating'
import { toast } from '@/components/ui/toast'

/* ── Types ── */

interface Course {
  id: string
  title: string
  description: string
  instructor_id: string
  cover_image_url?: string
  price?: number
  is_free?: boolean
  currency?: string
  instructor?: {
    full_name: string
  }
}

interface Lesson {
  id: string
  title: string
  slug: string
  lesson_order: number
  duration_minutes?: number
  content_type: string
  module_id?: string | null
}

interface Module {
  id: string
  course_id: string
  title: string
  description: string | null
  order_index: number
  lesson_count: number
}

interface CourseAccessResult {
  hasAccess: boolean
  accessType: 'free' | 'purchased' | 'cohort_sponsored' | 'sequence_locked' | 'none'
  blocking?: { id: string; title: string; slug: string } | null
  cohort?: {
    id: string
    name: string
    programId: string
    programName: string
  }
}

/* ── Page ── */

const NONE: ReadonlySet<string> = new Set()
const NO_LOCKS: ReadonlyMap<string, LockInfo> = new Map()

/** Each person has a page of their own: nothing of the last one is left on it. */
export default function CoursePage() {
  const { user } = useAuth()
  return <CourseDetail key={user?.id ?? 'nobody'} />
}

function CourseDetail() {
  const params = useParams()
  const router = useRouter()
  const wantsPreview = useSearchParams().get('preview') === '1'
  const { user, loading: authLoading } = useAuth()
  const [failed, setFailed] = useState(false)
  const [nextLesson, setNextLesson] = useState<Lesson | null>(null)
  const [course, setCourse] = useState<Course | null>(null)
  const [lessons, setLessons] = useState<Lesson[]>([])
  const [modules, setModules] = useState<Module[]>([])
  const [doneLessons, setCompletedLessons] = useState<Set<string>>(new Set())
  const [lockMap, setLockMap] = useState<Map<string, LockInfo>>(new Map())
  const [expandedModules, setExpandedModules] = useState<Set<string>>(new Set())
  const [isEnrolled, setIsEnrolled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [enrolling, setEnrolling] = useState(false)
  /** Enrolled, and the server lets them go on. */
  const [mayGoOn, setMayGoOn] = useState(true)
  /** Lessons that are done and whose quiz is not passed. */
  const [quizzesLeft, setQuizzesLeft] = useState<ReadonlySet<string>>(NONE)
  /** The certificate they have for this course already. */
  const [certificateId, setCertificateId] = useState<string | null>(null)
  const [accessResult, setAccessResult] = useState<CourseAccessResult | null>(null)
  const [finishingCourse, setFinishingCourse] = useState(false)
  const [showCongratsModal, setShowCongratsModal] = useState(false)
  const [generatedCertificateId, setGeneratedCertificateId] = useState<string | null>(null)

  const [modal, setModal] = useState<Message>({ isOpen: false, title: '', message: '', type: 'info' })
  // The cover's address did not load: the page is whole without it.
  const [coverBroken, setCoverBroken] = useState(false)

  const showModal = (
    title: string,
    message: string,
    type: 'info' | 'success' | 'error' | 'warning' = 'info',
    actions?: Message['actions']
  ) => {
    setModal({ isOpen: true, title, message, type, actions })
  }

  const closeModal = () => {
    setModal((prev) => ({ ...prev, isOpen: false }))
  }

  useEffect(() => {
    if (!authLoading) {
      fetchCourseData()
    }
  }, [authLoading, params.slug])

  // Only the latest request counts: an older one may be about another course.
  const latest = useRef(0)
  // Nor does one that comes back after the page was left, or after somebody else
  // signed in.
  const left = useRef(false)
  useEffect(() => {
    left.current = false
    return () => {
      left.current = true
      latest.current++
    }
  }, [])
  const fetchCourseData = async () => {
    const mine = ++latest.current
    try {
      setLoading(true)
      setFailed(false)

      // Single consolidated loader: course + lessons + modules + enrollment
      // + access + progress + quiz-gating in parallel server-side. Strangers
      // may ask too: this page is reachable anonymously.
      const answer = await askServer<any>(
        `/api/learner/course-data?courseSlug=${encodeURIComponent(String(params.slug))}`,
        user ? 'needed' : 'if-any'
      )
      if (mine !== latest.current) return
      if (answer.kind !== 'ok') {
        // Not found / hidden: no course, so the not-found UI shows.
        setCourse(null)
        setFailed(answer.kind === 'failed')
        return
      }
      const data = answer.data

      const courseData = data.course

      // Somebody who was enrolled once and has no place now: only the server
      // knows if they may go on (a cohort that is over still counts), and it says
      // so by what it hands out of a lesson.
      let open = true
      if (user && data.isEnrolled && data.accessResult?.accessType === 'none' && courseData.instructor_id !== user.id) {
        // The first is never locked behind another.
        const asked = buildLessonSequence<Lesson>(data.lessons || [], data.modules || [])[0]
        if (asked) {
          const lesson = await askServer<{ lessons: { id: string }[] }>(
            `/api/learner/lesson-data?courseSlug=${encodeURIComponent(String(params.slug))}&lessonSlug=${encodeURIComponent(asked.slug)}`
          )
          if (mine !== latest.current) return
          if (lesson.kind === 'failed') return setFailed(true)
          open = lesson.kind === 'ok' && lesson.data.lessons.some((one) => 'content' in one)
        }
      }
      setMayGoOn(open)
      setCourse(courseData)

      const lessonsData = data.lessons || []
      setLessons(lessonsData)

      const modulesData = data.modules || []

      // Compute lesson_count per module from lessons we already have
      const lessonsByModule: Record<string, number> = {}
      for (const l of lessonsData) {
        if (l.module_id) {
          lessonsByModule[l.module_id] = (lessonsByModule[l.module_id] || 0) + 1
        }
      }
      const enrichedModules: Module[] = modulesData.map((m: any) => ({
        ...m,
        lesson_count: lessonsByModule[m.id] || 0,
      }))
      setModules(enrichedModules)

      // The lesson they go on with, in the order and by the locks of the lesson
      // page. Its module is the one that is open.
      const next = lessonToContinue<Lesson>(
        buildLessonSequence(lessonsData, modulesData),
        new Set<string>(data.completedLessonIds || []),
        new Set<string>(data.quizLessonIds || []),
        new Set<string>(data.passedLessonIds || [])
      )
      setNextLesson(next)
      const openModule = next?.module_id || enrichedModules[0]?.id
      if (openModule) setExpandedModules(new Set([openModule]))
      const passed = new Set<string>(data.passedLessonIds || [])
      const doneIds = new Set<string>(data.completedLessonIds || [])
      setQuizzesLeft(new Set<string>((data.quizLessonIds || []).filter((id: string) => doneIds.has(id) && !passed.has(id))))

      setIsEnrolled(!!data.isEnrolled)
      if (data.accessResult) {
        setAccessResult(data.accessResult as CourseAccessResult)
      }

      // Also before they enrol, so the locks are there the moment they do.
      if (user) {
        const completed = new Set<string>(data.completedLessonIds || [])
        setCompletedLessons(completed)

        // Sequential lesson locking
        if (courseData.instructor_id === user.id) {
          // Instructors bypass gating entirely
          setLockMap(new Map())
        } else {
          const lessonIds = lessonsData.map((l: any) => l.id)
          if (lessonIds.length > 0) {
            const quizLessonIds = new Set<string>(data.quizLessonIds || [])
            const passedQuizIds = new Set<string>(data.passedLessonIds || [])

            setLockMap(
              computeLockMap(
                buildLessonSequence(lessonsData, modulesData),
                completed,
                quizLessonIds,
                passedQuizIds
              )
            )
          } else {
            setLockMap(new Map())
          }
        }
      }
    } catch (error: unknown) {
      console.error('Error fetching course:', error)
      setFailed(true)
    } finally {
      if (mine === latest.current) setLoading(false)
    }
  }

  // One they have stays theirs, whatever has been added to the course since.
  const courseId = course?.id
  const hasDone = doneLessons.size > 0
  useEffect(() => {
    if (!user || !courseId || !hasDone) return
    let gone = false
    supabase
      .from('certificates')
      .select('id')
      .eq('user_id', user.id)
      .eq('course_id', courseId)
      .maybeSingle()
      // Not read: the button asks for it instead, and Certificates has it too.
      .then(({ data }) => { if (!gone) setCertificateId(data?.id ?? null) })
    return () => { gone = true }
  }, [user, courseId, hasDone])

  const toggleModule = (moduleId: string) => {
    setExpandedModules((prev) => {
      const next = new Set(prev)
      if (next.has(moduleId)) {
        next.delete(moduleId)
      } else {
        next.add(moduleId)
      }
      return next
    })
  }

  const handleEnroll = async () => {
    if (!user) {
      router.push('/auth/login')
      return
    }

    // Program sequencing: never enroll into a course that is still locked
    // behind an earlier course in the learner's program.
    if (accessResult?.accessType === 'sequence_locked') {
      const blockingTitle = accessResult.blocking?.title
      showModal(blockingTitle ? `Finish “${blockingTitle}” to open this course.` : 'Finish the course before this one to open it.', '', 'warning')
      return
    }

    try {
      setEnrolling(true)

      const { error } = await supabase.from('course_enrollments').insert({
        user_id: user.id,
        course_id: course?.id,
        progress_percentage: 0,
      })

      if (error) throw error

      if (left.current) return
      setIsEnrolled(true)
      toast.success('You are enrolled. You can start now.')
    } catch (error: unknown) {
      console.error('Error enrolling:', error)
      showModal(
        'Enrollment not available yet',
        'We could not enroll you in this course right now. Please refresh the page and try again in a moment.',
        'error'
      )
    } finally {
      setEnrolling(false)
    }
  }

  const handleFinishCourse = async () => {
    if (!user || !course) return

    try {
      setFinishingCourse(true)

      // Issuance is server-side: the API re-verifies lesson completion and
      // quiz scores with the service role, so certificates cannot be minted
      // or graded from the browser.
      const { data: { session } } = await supabase.auth.getSession()
      // Never one person's certificate asked for as another.
      if (left.current) return
      if (session?.user.id !== user.id) {
        showModal('Error', 'Your session has expired. Please sign in again.', 'error')
        return
      }

      const res = await fetch('/api/certificates/issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ course_id: course.id }),
      })
      const result = await res.json().catch(() => ({ code: 'issuance_failed' }))

      switch (result.code) {
        case 'already_exists':
          showModal('Certificate Exists', 'You already have a certificate for this course!', 'info', [
            {
              label: 'View Certificate',
              onClick: () => {
                closeModal()
                router.push(`/certificates/${result.certificate_id}`)
              },
              variant: 'primary',
            },
            { label: 'Close', onClick: closeModal, variant: 'secondary' },
          ])
          return
        case 'incomplete_lessons':
          showModal(
            'Incomplete Course',
            `Please complete all lessons first.\n\nYou've completed ${result.completed} out of ${result.total} lessons.`,
            'warning'
          )
          return
        case 'not_enrolled':
          showModal('Enrol first', 'You need to be enrolled in this course to earn its certificate.', 'warning')
          return
        case 'quizzes_required': {
          const left: { title: string; pass_percentage: number; lesson_title: string; lesson_slug: string }[] = result.outstanding ?? []
          showModal(
            left.length === 1 ? 'One quiz left' : 'Some quizzes left',
            `Before you get your certificate, pass:\n\n${left
              .slice(0, 5)
              .map((quiz) => `• ${quiz.title} in "${quiz.lesson_title}" (you need ${quiz.pass_percentage}%)`)
              .join('\n')}${left.length > 5 ? `\nand ${left.length - 5} more.` : ''}`,
            'warning',
            [
              { label: 'Close', onClick: closeModal, variant: 'secondary' },
              {
                label: left.length === 1 ? 'Go to the quiz' : 'Go to the first one',
                onClick: () => {
                  closeModal()
                  router.push(`/courses/${params.slug}/lessons/${left[0].lesson_slug}`)
                },
                variant: 'primary',
              },
            ]
          )
          return
        }
        case 'issued':
          setGeneratedCertificateId(result.certificate.id)
          setShowCongratsModal(true)
          return
        default:
          throw new Error('Failed to complete course. Please try again.')
      }
    } catch (error: unknown) {
      console.error('Error finishing course:', error)
      showModal(
        'Not available yet',
        'We could not complete this course right now. Please make sure every lesson is finished and its quiz passed, then try again in a moment.',
        'error'
      )
    } finally {
      setFinishingCourse(false)
    }
  }

  // A teacher looking at their own course as their class will see it: as a pupil
  // who has just started, whatever the teacher has done in it themselves.
  const preview = wantsPreview && !!course && !!user && course.instructor_id === user.id
  const showLessons = isEnrolled || preview
  const completedLessons = preview ? NONE : doneLessons

  // In the order they are taken, which is the order of the lesson page.
  const sequence = buildLessonSequence(lessons, modules)
  const isCohortSponsored = accessResult?.accessType === 'cohort_sponsored'
  const isSequenceLocked = !preview && accessResult?.accessType === 'sequence_locked'
  const continueWith = isSequenceLocked ? null : preview ? sequence[0] : nextLesson

  // While the course is locked behind an earlier one, every lesson is too, and
  // pressing one says what opens it.
  const openLesson = (lesson: Lesson, lessonLocked: boolean) => {
    const close = { label: 'Close', onClick: closeModal, variant: 'secondary' as const }
    const answer = (sentence: string, label: string, path: string | null) =>
      showModal(sentence, '', 'info', path ? [{ label, onClick: () => { closeModal(); router.push(path) }, variant: 'primary' }, close] : undefined)

    if (access === 'closed') return answer(lead.sentence, '', null)
    if (isSequenceLocked) {
      const first = accessResult?.blocking
      return answer(lead.sentence, 'Go to that course', first ? `/courses/${first.slug}` : null)
    }
    if (lessonLocked) {
      const lock = lockMap.get(lesson.id)
      const first = lessons.find(({ id }) => id === lock?.blockingLessonId)
      return answer(
        lockedSentence(first ? { title: first.title, quiz: lock?.reason === 'quiz_required' } : null),
        'Go to that lesson',
        first ? `/courses/${params.slug}/lessons/${first.slug}` : null
      )
    }
    router.push(`/courses/${params.slug}/${preview ? 'preview' : 'lessons'}/${lesson.slug}`)
  }

  const own = !!user && course?.instructor_id === user.id
  // Not enrolled: whether the database would take it (can_self_enroll has the same rule).
  const access = preview || (isEnrolled ? mayGoOn || own : accessResult?.hasAccess !== false || isSequenceLocked) ? 'open' : user ? 'closed' : 'unknown'
  const finished = lessons.filter((lesson) => completedLessons.has(lesson.id)).length
  const through = isCohortSponsored && accessResult?.cohort ? [accessResult.cohort.programName, accessResult.cohort.name].filter(Boolean).join(', ') : null
  const lead = courseStep({
    done: finished,
    total: lessons.length,
    next: continueWith ? { title: continueWith.title, onlyQuiz: completedLessons.has(continueWith.id) } : null,
    inside: showLessons,
    access,
    own,
    quizzesLeft: preview ? 0 : quizzesLeft.size,
    behind: isSequenceLocked ? { title: accessResult?.blocking?.title ?? null } : null,
    through,
  })

  const doLead = () => {
    switch (lead.act) {
      case 'course':
        return router.push(`/courses/${accessResult!.blocking!.slug}`)
      case 'lesson':
        return continueWith && openLesson(continueWith, false)
      case 'enroll':
        return handleEnroll()
      case 'sign-in':
        return router.push(signInPath(`/courses/${params.slug}`))
      case 'own':
        return router.push(`/courses/${params.slug}?preview=1`)
      case 'home':
        return router.push('/dashboard')
      case 'certificate':
        return handleFinishCourse()
    }
  }
  const viewCertificate = () => router.push(`/certificates/${certificateId}`)
  const busy = enrolling ? 'Enrolling...' : finishingCourse ? 'Checking your lessons...' : null

  if (loading || authLoading) {
    return (
      <SabiPageLoader text="Loading course..." />
    )
  }

  if (failed) {
    return (
      <div className="min-h-screen bg-gray-50">
        <ConnectionProblem title="We could not open this course." onRetry={fetchCourseData} />
      </div>
    )
  }

  if (!course) {
    return <Notice title="Course not found" text="The link may not be right, or the course is only for the members of a cohort. If it is yours, ask the organisation that gave it to you." button="See your courses" onPress={() => router.push(user ? '/dashboard' : '/auth/login')} />
  }

  const cover = course.cover_image_url && !coverBroken ? resolveImage(course.cover_image_url) : null
  const ownModules = modules.filter((module) => lessons.some((lesson) => lesson.module_id === module.id))

  return (
    <div className="min-h-screen bg-gray-50">
      {preview && <PreviewBanner slug={String(params.slug)} />}
      <MessageBox {...modal} onClose={closeModal} />
      <MessageBox
        isOpen={showCongratsModal}
        onClose={() => setShowCongratsModal(false)}
        title="Congratulations!"
        message={`You’ve finished “${course.title}”. Your certificate is ready.`}
        actions={[
          { label: 'View certificate', onClick: () => { setShowCongratsModal(false); router.push(`/certificates/${generatedCertificateId}`) }, variant: 'primary' },
          { label: 'Close', onClick: () => setShowCongratsModal(false), variant: 'secondary' },
        ]}
      />

      <div className="mx-auto max-w-7xl px-4 pb-24 pt-8 sm:px-6 sm:pt-10 lg:px-8">
        <h1 className="max-w-4xl text-balance break-words text-3xl font-medium leading-tight tracking-tight text-gray-900 sm:text-5xl sm:leading-tight">{course.title}</h1>
        {course.instructor?.full_name && <p className="mt-3 break-words text-lg text-gray-600">Taught by {course.instructor.full_name}</p>}
        {!showLessons && course.description && <p className="mt-4 max-w-3xl whitespace-pre-line text-pretty break-words text-lg text-gray-900">{course.description}</p>}

        <section aria-label="What to do next" className={`${card} mt-8 flex flex-col gap-8 px-5 py-6 sm:px-8 sm:py-8 md:flex-row md:items-center md:justify-between`}>
          <div className="min-w-0 flex-1">
            <h2 className="text-balance break-words text-2xl font-medium leading-tight tracking-tight text-gray-900 sm:text-4xl">{lead.sentence}</h2>
            {showLessons && !isSequenceLocked && <div className="mt-5"><LessonLine done={finished} total={lessons.length} /></div>}
            {lead.support && <p className="mt-4 text-pretty break-words text-lg text-gray-600">{lead.support}</p>}
            <div className={`${actionRow} mt-6`}>
              {lead.act === 'certificate' && certificateId ? (
                <button type="button" onClick={viewCertificate} className={wideButton}>View certificate</button>
              ) : (
                <button type="button" onClick={doLead} disabled={!!busy} className={wideButton}>{busy ?? lead.button}</button>
              )}
              {certificateId && lead.act !== 'certificate' && <button type="button" onClick={viewCertificate} className={quietLink}>View certificate</button>}
              {lead.help && <Link href="/support" className={quietLink}>Get help</Link>}
            </div>
          </div>
          {cover && (
            // Not on a phone: the button comes first there, and the picture costs data.
            <div className="relative hidden aspect-video w-80 shrink-0 overflow-hidden rounded-lg md:block lg:w-96">
              <Image src={cover} alt="" fill sizes="384px" onError={() => setCoverBroken(true)} className="object-cover" />
            </div>
          )}
        </section>

        {showLessons
          ? lessons.length > 0 && (
              <section aria-labelledby="all-lessons" className="mt-10">
                <div className="mb-2 flex min-h-12 items-center"><Title id="all-lessons">All lessons</Title></div>
                <div className={`${card} overflow-hidden`}>
                  <CourseOutline
                    roomy
                    lessons={sequence}
                    modules={modules}
                    done={completedLessons}
                    locks={preview ? NO_LOCKS : lockMap}
                    allLocked={isSequenceLocked || access === 'closed'}
                    quizzesLeft={preview ? NONE : quizzesLeft}
                    here={access === 'closed' ? null : continueWith?.id}
                    hereSays={finished > 0 ? 'Continue' : 'Start'}
                    expanded={expandedModules}
                    onToggle={toggleModule}
                    onOpen={openLesson}
                  />
                </div>
              </section>
            )
          : ownModules.length > 0 && (
              <section aria-labelledby="what-you-learn" className="mt-10">
                <div className="mb-2 flex min-h-12 items-center"><Title id="what-you-learn">What you’ll learn</Title></div>
                <ol className={`${card} divide-y divide-gray-200`}>
                  {ownModules.map((module) => (
                    <li key={module.id} className="px-5 py-5 sm:px-8">
                      <p className="break-words text-xl font-medium text-gray-900">{module.title}</p>
                      <p className="mt-1 text-base text-gray-600">{module.lesson_count} {module.lesson_count === 1 ? 'lesson' : 'lessons'}</p>
                    </li>
                  ))}
                </ol>
              </section>
            )}

        {showLessons && course.description && (
          <section aria-labelledby="about-course" className="mt-10">
            <div className="mb-2 flex min-h-12 items-center"><Title id="about-course">About this course</Title></div>
            <p className="max-w-3xl whitespace-pre-line text-pretty break-words text-lg text-gray-900">{course.description}</p>
          </section>
        )}
      </div>
    </div>
  )
}
