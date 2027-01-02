'use client'

import { use, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { plainLink, mainButton, Title } from '@/adaptive/ui/parts'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { thisDevice } from '@/components/course-builder/device'
import { card, Dialog, Field, Fold, oneLine, SaveBar, secondButton } from '@/components/course-builder/parts'
import { quizPlace } from '@/components/course-builder/places'
import QuestionCard from '@/components/course-builder/QuestionCard'
import { blankQuestion, neededToPass, USUAL_PASS_MARK, type Question, type QuizForm, type QuizRow } from '@/components/course-builder/quiz'
import Recovery, { standing } from '@/components/course-builder/Recovery'
import { useUnsaved } from '@/components/course-builder/useUnsaved'
import { useWork, Work } from '@/components/course-builder/work'
import { inTime } from '@/lib/ask-server'
import { isModuleQuiz } from '@/lib/lessons/module-quiz'
import { supabase } from '@/lib/supabase'

interface PageProps {
  params: Promise<{ lessonId: string }>
}

/** What came of opening it. */
type Opened = 'opening' | 'open' | 'failed' | 'missing' | 'not-theirs'

export default function QuizPage({ params }: PageProps) {
  const { lessonId } = use(params)
  const [opened, setOpened] = useState<Opened>('opening')
  const [lesson, setLesson] = useState<{ title: string; content_type?: string | null } | null>(null)
  const [course, setCourse] = useState<{ slug: string; title: string; status: string } | null>(null)

  const [work, setWork] = useState<Work<QuizForm, QuizRow> | null>(null)
  // What happens to the typed text: see work.ts.
  useWork(work)
  const [deleted, setDeleted] = useState<{ question: Question; at: number } | null>(null)
  const [leaving, setLeaving] = useState<null | (() => void)>(null)
  const page = useRef<HTMLElement>(null)

  const live = course?.status === 'published'

  /** Opened twice, only the last one asked for is shown: an answer that comes late must not take the place of a form somebody is writing in. */
  const opens = useRef(0)
  const open = async () => {
    const turn = ++opens.current
    const late = () => turn !== opens.current
    setOpened('opening')
    try {
      const { data: lessonData, error: lessonError } = await inTime(
        supabase.from('lessons').select('title, course_id, content_type').eq('id', lessonId).maybeSingle()
      )
      if (lessonError) throw lessonError
      if (late()) return
      if (!lessonData) return setOpened('missing')

      const { data: { session }, error: sessionError } = await inTime(supabase.auth.getSession())
      if (sessionError || !session) throw sessionError ?? new Error('Nobody is signed in')
      const { data: courseData, error: courseError } = await inTime(
        supabase.from('courses').select('instructor_id, slug, title, status').eq('id', lessonData.course_id).maybeSingle()
      )
      if (courseError) throw courseError
      if (late()) return
      if (courseData?.instructor_id !== session.user.id) return setOpened('not-theirs')

      // A quiz that could not be read is not "no quiz": saving would then make a second one.
      const place = quizPlace(lessonId)
      const quiz = await place.read(lessonId)
      if (late()) return
      const title = isModuleQuiz(lessonData) ? lessonData.title : `${lessonData.title}: quiz`
      // Nothing written yet: the first question is there to write in.
      const start: QuizForm = { title, pass_percentage: USUAL_PASS_MARK, time_limit_minutes: null, questions: [blankQuestion()] }
      const made = new Work<QuizForm, QuizRow>({
        device: thisDevice(), user: session.user.id, course: lessonData.course_id, newItem: `quiz-${lessonId}`, itemOf: () => `quiz-${lessonId}`, start, row: quiz,
        // The first quiz of a lesson goes by the id of the lesson, so that two tabs find each other's and make no second one.
        id: lessonId,
        place: {
          ...place,
          // One begun without questions looks as a new one does.
          formOf: (row) => {
            const form = place.formOf(row)
            return { ...form, title: form.title || title, questions: form.questions.length > 0 ? form.questions : start.questions }
          },
        },
      })
      setDeleted(null)
      setLesson(lessonData)
      setCourse(courseData)
      setWork(made)
      setOpened('open')
    } catch (error) {
      if (late()) return
      console.error('Error opening the quiz:', error)
      setOpened('failed')
    }
  }

  useEffect(() => {
    open()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonId])

  // What happened is said at the top of the page, and the button is at the foot of the window.
  const conflict = work?.conflict
  useEffect(() => {
    if (!conflict) return
    const look = setTimeout(() => window.scrollTo?.(0, 0), 50)
    return () => clearTimeout(look)
  }, [conflict])

  useUnsaved(!!work?.unsaved, (go) => {
    work?.flush()
    setLeaving(() => go)
  })

  // Back to the course this quiz belongs to; to the list if it is not known.
  const back = <Link href={course ? `/instructor/courses/${course.slug}` : '/instructor'} className={plainLink}>{course ? `Back to ${course.title}` : 'Back to courses'}</Link>

  if (opened === 'opening') return <SabiPageLoader text="Opening the quiz..." />
  if (opened === 'failed') return <ConnectionProblem title="We could not open this quiz." onRetry={open} />
  if (opened !== 'open' || !lesson || !work) {
    return (
      <main className="mx-auto max-w-3xl px-4 pb-24 pt-6 sm:px-6">
        {back}
        <h1 className="mt-4 text-3xl font-medium tracking-tight text-gray-900">{opened === 'missing' ? 'This lesson is not there any more.' : 'This quiz belongs to another instructor.'}</h1>
        <p className="mt-3 text-lg text-gray-600">{opened === 'missing' ? 'It may have been deleted in another tab.' : 'Only the instructor of a course can change its quizzes.'}</p>
      </main>
    )
  }

  const { form, row, fault, type: change, state } = work
  const changeQuestion = (at: number, part: Partial<Question>) => change({ questions: work.form.questions.map((one, i) => (i === at ? { ...one, ...part } : one)) })
  /** To a field by its name, once it is there. */
  const goTo = (where: string) =>
    setTimeout(() => {
      const field = page.current?.querySelector?.<HTMLElement>(`[data-field="${where}"]`)
      field?.closest('details')?.setAttribute('open', '')
      field?.focus()
      field?.scrollIntoView?.({ block: 'center' })
    })

  const addQuestion = () => {
    change({ questions: [...work.form.questions, blankQuestion(work.form.questions.length)] })
    goTo(`q${form.questions.length}`)
  }
  const removeQuestion = (at: number) => {
    setDeleted({ question: form.questions[at], at })
    change({ questions: work.form.questions.filter((_, i) => i !== at) })
  }
  const putBack = () => {
    if (!deleted) return
    const now = work.form.questions
    change({ questions: [...now.slice(0, deleted.at), deleted.question, ...now.slice(deleted.at)] })
    setDeleted(null)
  }
  /** True: all of it is in the course, and it can be left. */
  const save = async (): Promise<boolean> => {
    const outcome = await work.save()
    if (work.fault) goTo(work.fault.where)
    if (outcome === 'saved') setDeleted(null)
    return outcome === 'saved'
  }

  const many = form.questions.length
  const passMark = form.pass_percentage ?? USUAL_PASS_MARK
  const pass = many > 0 ? `Learners pass with ${neededToPass(many, passMark)} of ${many} right.` : ''
  const settings = `${passMark}% to pass · ${form.time_limit_minutes ? `${form.time_limit_minutes} minutes` : 'No time limit'}`
  const standingNow = standing(work as never, { live: live && !!row, idle: row && row.questions && work.saved.questions[0]?.question ? pass : 'Write a question, its answers, and choose the right one.' })
  const says = standingNow === 'Saved.' ? `Saved. ${pass}` : standingNow

  return (
    <div className="min-h-screen bg-gray-50">
      {leaving && (
        <Dialog
          title="Save the quiz first?"
          message={work.onDevice ? 'Your changes are not in the course yet. If you leave, they stay on this device and are offered the next time you open this quiz here.' : 'You have changes here that are not saved.'}
          onClose={() => setLeaving(null)}
          actions={[
            { label: 'Keep editing', onClick: () => setLeaving(null) },
            { label: 'Leave without saving', onClick: () => { setLeaving(null); leaving() } },
            { label: 'Save and go on', main: true, onClick: async () => { setLeaving(null); if (await save()) leaving() } },
          ]}
        />
      )}

      <main ref={page} className="mx-auto max-w-3xl px-4 pb-24 pt-4 sm:px-6 sm:pt-6">
        {back}
        <div className="mb-8 mt-1 break-words">
          {isModuleQuiz(lesson) ? <p className="mb-1 text-lg text-gray-600">Quiz at the end of a module</p> : <p className="mb-1 text-lg text-gray-600">Quiz for the lesson</p>}
          <Title as="h1" size="text-3xl sm:text-4xl">{lesson.title}</Title>
        </div>

        <div className="[&>*]:mb-6">
          <Recovery work={work} what="quiz" tell={(other) => (
            <ol className="list-decimal space-y-3 pl-6">
              {other.questions.map((one, i) => (
                <li key={i}>{one.question}<span className="block text-gray-600">{(one.options ?? []).map((option, o) => (o === one.correct_answer ? `${option} (right)` : option)).join(' · ')}</span></li>
              ))}
            </ol>
          )} />
        </div>

        <div className="space-y-5">
          {form.questions.map((question, n) => (
            <QuestionCard key={question.id ?? n} question={question} n={n} fault={fault} change={(part) => changeQuestion(n, part)} onDelete={() => removeQuestion(n)} />
          ))}
        </div>

        <div className="my-5 flex flex-wrap items-center gap-x-6 gap-y-2">
          <button type="button" data-field="add" className={secondButton} onClick={addQuestion}>{many === 0 ? 'Add a question' : 'Add another question'}</button>
          <p role="status" className="text-base text-gray-600">
            {deleted && <>Question {deleted.at + 1} is deleted. <button type="button" className={plainLink} onClick={putBack}>Undo</button></>}
          </p>
        </div>

        <div className={`${card} mb-5 px-4 sm:px-8 [&>details]:border-t-0`}>
            <Fold title="Title, pass mark and time" now={settings}>
              <Field label="Title" problem={fault?.where === 'title' ? fault.message : null}>
                {(control) => <input {...control} data-field="title" maxLength={255} value={form.title} onChange={(e) => change({ title: e.target.value })} className={oneLine} />}
              </Field>
              <div className="grid gap-6 sm:grid-cols-2">
                <Field label="Pass mark, in percent" hint={many > 0 ? `${neededToPass(many, passMark)} of ${many} right` : undefined} problem={fault?.where === 'pass' ? fault.message : null}>
                  {(control) => <input {...control} data-field="pass" type="number" inputMode="numeric" min="1" max="100" value={form.pass_percentage ?? ''} onChange={(e) => change({ pass_percentage: e.target.value ? parseInt(e.target.value) : null })} placeholder={String(USUAL_PASS_MARK)} className={oneLine} />}
                </Field>
                <Field label="Time limit, in minutes">
                  {(control) => <input {...control} type="number" inputMode="numeric" min="0" value={form.time_limit_minutes || ''} onChange={(e) => change({ time_limit_minutes: parseInt(e.target.value) || null })} placeholder="No limit" className={oneLine} />}
                </Field>
              </div>
            </Fold>
        </div>
          <SaveBar
            alone
            button={
              <button type="button" onClick={save} disabled={work.busy} className={mainButton}>
                {state === 'saving' ? 'Saving...' : conflict ? (conflict.now ? 'Save mine instead' : 'Save quiz') : live && row ? 'Save changes' : 'Save quiz'}
              </button>
            }
          >
            {says}
          </SaveBar>
      </main>
    </div>
  )
}
