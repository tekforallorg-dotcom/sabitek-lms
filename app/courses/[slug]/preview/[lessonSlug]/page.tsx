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
import { Button } from '@/components/ui/button'
import PreviewBanner from '@/components/courses/PreviewBanner'
import LessonReader from '@/components/viewer/LessonReader'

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
  module_id: string | null
}

interface LessonData {
  isInstructor: boolean
  course: { title: string }
  lessons: PreviewLesson[]
  modules: { id: string; order_index: number }[]
  quiz: SanitizedQuiz | null
}

const youtubeEmbed = (url: string) => {
  const id = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([^&\n?#]+)/)?.[1]
  return id ? `https://www.youtube.com/embed/${id}` : url
}

const slidesEmbed = (url: string) =>
  /docs\.google\.com\/presentation|onedrive\.live\.com|office\.com/.test(url)
    ? url.replace('/edit', '/embed').replace('/view', '/embed')
    : `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(url)}`

/** The lesson's own material: a text, or one frame with the video or the file. */
function Material({ lesson, continueHref }: { lesson: PreviewLesson; continueHref: string | null }) {
  const pasted = lesson.content_type === 'youtube' && lesson.youtube_url?.includes('<iframe') ? lesson.youtube_url : null
  const frame =
    lesson.content_type === 'youtube' && lesson.youtube_url
      ? youtubeEmbed(lesson.youtube_url)
      : lesson.content_type === 'pdf'
        ? lesson.pdf_url
        : lesson.content_type === 'powerpoint' && lesson.powerpoint_url
          ? slidesEmbed(lesson.powerpoint_url)
          : null
  const isFrame = ['youtube', 'video', 'pdf', 'powerpoint'].includes(lesson.content_type ?? '')
  if (!isFrame) return <LessonReader content={lesson.content || ''} continueHref={continueHref} />

  const box = 'relative aspect-video w-full overflow-hidden rounded-xl border border-gray-200 bg-gray-100'
  if (pasted) return <div className={box} dangerouslySetInnerHTML={{ __html: pasted }} />
  if (lesson.content_type === 'video' && lesson.video_url) {
    return (
      <div className={box}>
        <video src={lesson.video_url} controls className="absolute inset-0 h-full w-full" />
      </div>
    )
  }
  return frame ? (
    <div className={box}>
      <iframe src={frame} title={lesson.title} className="absolute inset-0 h-full w-full" allowFullScreen />
    </div>
  ) : (
    <p className="rounded-xl border border-gray-200 bg-white p-6 text-center text-base text-gray-600">
      This lesson has no video or file yet. Add one in the course editor.
    </p>
  )
}

function QuizPreview({ quiz }: { quiz: SanitizedQuiz }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5 sm:p-6">
      <h2 className="text-lg font-medium text-gray-900">{quiz.title}</h2>
      <p className="mt-1 text-sm text-gray-600">
        Pupils need {quiz.pass_percentage}% to pass. They send their answers and get their score at once. Here the
        answers are not sent.
      </p>
      {quiz.questions.map((question, index) => (
        <fieldset key={question.id} className="mt-5">
          <legend className="text-base font-medium text-gray-900">
            {index + 1}. {question.question}
          </legend>
          {question.options?.map((option, at) => (
            <label key={at} className="mt-2 flex min-h-11 items-center gap-3 rounded-lg border border-gray-200 px-3 py-2 text-sm">
              <input type="radio" name={question.id} className="text-red-600 focus:ring-red-500" />
              {option}
            </label>
          ))}
        </fieldset>
      ))}
    </section>
  )
}

/**
 * One lesson as the class will see it, for the teacher whose course it is. It is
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

  const hrefOf = (one: PreviewLesson | undefined) => (one ? `/courses/${params.slug}/preview/${one.slug}` : null)
  const [before, after] = [hrefOf(sequence[at - 1]), hrefOf(sequence[at + 1])]
  const plain = 'rounded-full bg-white border border-gray-200 text-gray-700 hover:bg-gray-50'

  return (
    <div className="min-h-screen bg-gray-50">
      <PreviewBanner slug={params.slug} />
      <div className="mx-auto max-w-4xl space-y-5 px-4 py-6">
        <div>
          <Button variant="outline" className={plain} onClick={() => router.push(`/courses/${params.slug}?preview=1`)}>
            All lessons
          </Button>
          <p className="mt-4 text-sm text-gray-500">{data.course.title}</p>
          <h1 className="text-2xl font-medium tracking-tight text-gray-900">
            {isModuleQuiz(lesson) ? lesson.title : `Lesson ${at + 1}: ${lesson.title}`}
          </h1>
        </div>
        {isModuleQuiz(lesson) ? (
          !data.quiz && (
            <p className="rounded-xl border border-gray-200 bg-white p-6 text-center text-base text-gray-600">
              This quiz has no questions yet.
            </p>
          )
        ) : (
          <Material lesson={lesson} continueHref={after} />
        )}
        {data.quiz && <QuizPreview key={data.quiz.id} quiz={data.quiz} />}
        <div className="flex justify-between gap-3">
          <Button variant="outline" className={plain} disabled={!before} onClick={() => before && router.push(before)}>
            Previous
          </Button>
          <Button
            className="rounded-full bg-red-600 font-medium text-white hover:bg-red-700"
            disabled={!after}
            onClick={() => after && router.push(after)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  )
}
