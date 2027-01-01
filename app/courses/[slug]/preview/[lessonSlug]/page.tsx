'use client'
import { useCallback, useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useAuth } from '@/hooks/useAuth'
import { askServer } from '@/lib/ask-server'
import { buildLessonSequence } from '@/lib/lesson-gating'
import { isModuleQuiz } from '@/lib/lessons/module-quiz'
import type { SanitizedQuiz } from '@/lib/quizzes/sanitize'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import PreviewBanner from '@/components/courses/PreviewBanner'
import CourseOutline from '@/components/viewer/CourseOutline'
import LessonFrame from '@/components/viewer/LessonFrame'
import LessonMedia from '@/components/viewer/LessonMedia'
import { QuizQuestions } from '@/components/viewer/LessonQuiz'
import LessonReader from '@/components/viewer/LessonReader'
import { NextPanel, NextStep, Quiet, sentenceClass } from '@/components/viewer/NextStep'
import { card, inside } from '@/components/viewer/parts'
import { quizFacts } from '@/components/viewer/steps'

interface PreviewLesson {
  id: string
  title: string
  slug: string
  content: string | null
  content_type: string | null
  youtube_url: string | null
  video_url: string | null
  pdf_url: string | null
  powerpoint_url: string | null
  lesson_order: number
  duration_minutes?: number | null
  module_id: string | null
}

interface LessonData {
  isInstructor: boolean
  course: { title: string }
  lessons: PreviewLesson[]
  modules: { id: string; title?: string; order_index: number }[]
  quiz: SanitizedQuiz | null
}

/** The lesson's own material, drawn by what the pupil's page draws it with. */
function Material({ lesson }: { lesson: PreviewLesson }) {
  switch (lesson.content_type) {
    case 'youtube':
    case 'video':
    case 'pdf':
    case 'powerpoint':
      return <LessonMedia key={lesson.id} {...lesson} content_type={lesson.content_type} />
    default:
      return <LessonReader content={lesson.content || ''} />
  }
}

function QuizPreview({ quiz }: { quiz: SanitizedQuiz }) {
  const [chosen, setChosen] = useState<Record<string, number>>({})
  return (
    <section className={`${card} ${inside} mt-6`}>
      <h2 className={sentenceClass}>{quiz.title || 'Quiz'}</h2>
      <p className="mt-3 text-pretty text-lg text-gray-600">{quizFacts(quiz)}</p>
      <div className="mt-8">
        <QuizQuestions questions={quiz.questions} chosen={chosen} onChoose={(id, option) => setChosen((before) => ({ ...before, [id]: option }))} />
      </div>
      <p className="mt-8 border-t border-gray-200 pt-6 text-pretty text-base text-gray-600">
        Learners send their answers here and get their result at once. In this preview nothing is sent.
      </p>
    </section>
  )
}

const NONE: ReadonlySet<string> = new Set()
const NO_LOCKS = new Map()

/**
 * One lesson as the learners will see it, for the instructor whose course it is. It is
 * fed by the lesson page's own loader, and only reads: there is no button here
 * that records progress, an attempt or a note.
 */
export default function LessonPreviewPage() {
  const params = useParams<{ slug: string; lessonSlug: string }>()
  const router = useRouter()
  const { user, loading } = useAuth()
  const userId = user?.id
  const [data, setData] = useState<LessonData | null>(null)
  const [failed, setFailed] = useState(false)
  // Modules folded or opened by hand. The one of this lesson is open.
  const [folds, setFolds] = useState<Record<string, boolean>>({})

  const load = useCallback(async () => {
    setFailed(false)
    setData(null)
    const answer = await askServer<LessonData>(
      `/api/learner/lesson-data?courseSlug=${encodeURIComponent(params.slug)}&lessonSlug=${encodeURIComponent(params.lessonSlug)}`
    )
    if (answer.kind === 'failed') return setFailed(true)
    if (answer.kind === 'not-found') return router.replace(`/courses/${params.slug}?preview=1`)
    // A preview is for the course's own teacher. Everybody else has the lesson itself.
    if (!answer.data.isInstructor) return router.replace(`/courses/${params.slug}/lessons/${params.lessonSlug}`)
    setData(answer.data)
  }, [params.slug, params.lessonSlug, router])

  useEffect(() => {
    if (loading) return
    if (userId) load()
    else router.replace('/auth/login')
  }, [loading, userId, load, router])

  if (failed) return <ConnectionProblem title="We could not open this lesson." onRetry={load} />

  const sequence = data ? buildLessonSequence(data.lessons, data.modules) : []
  const at = sequence.findIndex((one) => one.slug === params.lessonSlug)
  const lesson = sequence[at]
  if (!data || !lesson) return <SabiPageLoader text="Loading lesson..." />

  const open = (one: PreviewLesson) => router.push(`/courses/${params.slug}/preview/${one.slug}`)
  const [before, after] = [sequence[at - 1], sequence[at + 1]]
  const all = `/courses/${params.slug}?preview=1`
  const isOpen = (id: string) => folds[id] ?? id === lesson.module_id
  const file = !isModuleQuiz(lesson) && !!lesson.content_type && lesson.content_type !== 'text'

  return (
    <LessonFrame
      back={all}
      course={data.course.title}
      banner={<PreviewBanner slug={params.slug} />}
      place={[`Lesson ${at + 1} of ${sequence.length}`, file && lesson.duration_minutes ? `${lesson.duration_minutes} min` : null].filter(Boolean).join(' · ')}
      title={lesson.title}
      count={`0 of ${sequence.length} finished`}
      outline={(picked) => (
        <CourseOutline
          lessons={sequence}
          modules={data.modules}
          done={NONE}
          locks={NO_LOCKS}
          here={lesson.id}
          expanded={new Set(data.modules.map(({ id }) => id).filter(isOpen))}
          onToggle={(id) => setFolds({ ...folds, [id]: !isOpen(id) })}
          onOpen={(one) => {
            picked()
            if (one.id !== lesson.id) open(one)
          }}
        />
      )}
    >
      {isModuleQuiz(lesson) ? (
        !data.quiz && <p className={`${card} ${inside} text-lg text-gray-900`}>This quiz has no questions yet.</p>
      ) : (
        <Material lesson={lesson} />
      )}
      {data.quiz && <QuizPreview key={data.quiz.id} quiz={data.quiz} />}
      <NextPanel stage={lesson.id}>
        <NextStep
          step={
            after
              ? { act: 'next', sentence: 'See the next lesson?', support: `Next: ${after.title}`, button: 'Next lesson' }
              : { act: 'back', sentence: 'This is the last lesson.', button: 'Back to course' }
          }
          onAct={() => (after ? open(after) : router.push(all))}
          certificateHref={all}
        >
          {before && <Quiet onClick={() => open(before)}>Previous lesson</Quiet>}
        </NextStep>
      </NextPanel>
    </LessonFrame>
  )
}
