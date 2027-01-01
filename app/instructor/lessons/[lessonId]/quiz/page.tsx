'use client'

import { use, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { plainLink, mainButton, Title } from '@/adaptive/ui/parts'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { card, Dialog, Dot, Field, Fold, oneLine, quietLink, SaveBar, secondButton } from '@/components/course-builder/parts'
import QuestionCard from '@/components/course-builder/QuestionCard'
import {
  blankQuestion, faultIn, formOfQuiz, neededToPass, quizToEdit, same, USUAL_PASS_MARK,
  type Question, type QuizFault, type QuizForm, type QuizRow,
} from '@/components/course-builder/quiz'
import { useUnsaved } from '@/components/course-builder/useUnsaved'
import { dropVersion, keepVersion, keptVersions, type KeptVersion } from '@/components/course-builder/versions'
import { inTime } from '@/lib/ask-server'
import { isModuleQuiz } from '@/lib/lessons/module-quiz'
import { supabase } from '@/lib/supabase'
import { unguessableName } from '@/lib/upload-name'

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

  /** The quiz in the course that is being edited. Null: there is none yet. */
  const [row, setRow] = useState<QuizRow | null>(null)
  const [form, setForm] = useState<QuizForm>({ title: '', pass_percentage: USUAL_PASS_MARK, time_limit_minutes: null, questions: [] })
  const [saved, setSaved] = useState<QuizForm>(form)
  const [state, setState] = useState<'untouched' | 'saving' | 'saved' | 'failed'>('untouched')
  const [fault, setFault] = useState<QuizFault | null>(null)
  const [deleted, setDeleted] = useState<{ question: Question; at: number } | null>(null)
  /** Saved by another tab since it was opened here. */
  const [conflict, setConflict] = useState<{ now: QuizRow; noRoom: boolean } | null>(null)
  const [others, setOthers] = useState<KeptVersion<QuizForm>[]>([])
  const [leaving, setLeaving] = useState<null | (() => void)>(null)
  /** The id a first quiz will have: a second try is then the same quiz and not a second one. */
  const newId = useRef('')
  const unanswered = useRef<object[]>([])
  const page = useRef<HTMLElement>(null)
  const kept = `quiz-${lessonId}`

  const unsaved = !same(form, saved)
  const live = course?.status === 'published'

  const readQuiz = async (): Promise<QuizRow | null> => {
    const { data, error } = await inTime(supabase.from('quizzes').select('*').eq('lesson_id', lessonId).order('created_at').order('id'))
    if (error) throw error
    return quizToEdit(data as QuizRow[])
  }

  const open = async () => {
    setOpened('opening')
    try {
      const { data: lessonData, error: lessonError } = await inTime(
        supabase.from('lessons').select('title, course_id, content_type').eq('id', lessonId).maybeSingle()
      )
      if (lessonError) throw lessonError
      if (!lessonData) return setOpened('missing')

      const { data: { session }, error: sessionError } = await inTime(supabase.auth.getSession())
      if (sessionError || !session) throw sessionError ?? new Error('Nobody is signed in')
      const { data: courseData, error: courseError } = await inTime(
        supabase.from('courses').select('instructor_id, slug, title, status').eq('id', lessonData.course_id).maybeSingle()
      )
      if (courseError) throw courseError
      if (courseData?.instructor_id !== session.user.id) return setOpened('not-theirs')

      // A quiz that could not be read is not "no quiz": saving would then make a second one.
      const quiz = await readQuiz()
      const title = isModuleQuiz(lessonData) ? lessonData.title : `${lessonData.title}: quiz`
      const first = quiz ? formOfQuiz(quiz) : { title, pass_percentage: USUAL_PASS_MARK, time_limit_minutes: null, questions: [] }
      // Nothing written yet: the first question is there to write in.
      const start = { ...first, title: first.title || title, questions: first.questions.length > 0 ? first.questions : [blankQuestion()] }
      newId.current = unguessableName()
      unanswered.current = []
      setLesson(lessonData)
      setCourse(courseData)
      setRow(quiz)
      setForm(start)
      setSaved(start)
      setOthers(keptVersions<QuizForm>(kept))
      setOpened('open')
    } catch (error) {
      console.error('Error opening the quiz:', error)
      setOpened('failed')
    }
  }

  useEffect(() => {
    open()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonId])

  // What happened is said at the top of the page, and the button is at the foot of the window.
  useEffect(() => {
    if (!conflict) return
    const look = setTimeout(() => window.scrollTo?.(0, 0), 50)
    return () => clearTimeout(look)
  }, [conflict])

  useUnsaved(unsaved, (go) => setLeaving(() => go))

  const change = (part: Partial<QuizForm>) => {
    setForm((now) => ({ ...now, ...part }))
    setFault(null)
  }
  const changeQuestion = (at: number, part: Partial<Question>) => {
    setForm((now) => ({ ...now, questions: now.questions.map((one, i) => (i === at ? { ...one, ...part } : one)) }))
    setFault(null)
  }
  /** To a field by its name, once it is there. */
  const goTo = (where: string) =>
    setTimeout(() => {
      const field = page.current?.querySelector?.<HTMLElement>(`[data-field="${where}"]`)
      field?.closest('details')?.setAttribute('open', '')
      field?.focus()
      field?.scrollIntoView?.({ block: 'center' })
    })

  const addQuestion = () => {
    setForm((now) => ({ ...now, questions: [...now.questions, blankQuestion(now.questions.length)] }))
    setFault(null)
    goTo(`q${form.questions.length}`)
  }
  const removeQuestion = (at: number) => {
    setDeleted({ question: form.questions[at], at })
    setForm((now) => ({ ...now, questions: now.questions.filter((_, i) => i !== at) }))
    setFault(null)
  }
  const putBack = () => {
    if (!deleted) return
    setForm((now) => ({ ...now, questions: [...now.questions.slice(0, deleted.at), deleted.question, ...now.questions.slice(deleted.at)] }))
    setDeleted(null)
  }

  /** `over`: the version the instructor has been told about and chose to replace. */
  const save = async (over?: QuizRow): Promise<boolean> => {
    if (state === 'saving') return false
    const wrong = faultIn(form)
    if (wrong) {
      setFault(wrong)
      goTo(wrong.where)
      return false
    }

    setFault(null)
    setState('saving')
    try {
      const sent = {
        lesson_id: lessonId,
        title: form.title,
        pass_percentage: form.pass_percentage ?? USUAL_PASS_MARK,
        time_limit_minutes: form.time_limit_minutes,
        questions: form.questions,
      }
      const isMine = (now: QuizRow, one: object) =>
        Object.entries(one).every(([part, value]) => same((now as unknown as Record<string, unknown>)[part] ?? null, value ?? null))

      /** Only over the version that was opened: another tab may have saved the quiz since. */
      const replace = async (id: string, version: string | null): Promise<QuizRow | null> => {
        unanswered.current.push(sent)
        const update = supabase.from('quizzes').update({ ...sent, questions: sent.questions as never, updated_at: new Date().toISOString() }).eq('id', id)
        const { data, error } = await inTime((version === null ? update.is('updated_at', null) : update.eq('updated_at', version)).select('*'))
        if (error) throw error
        unanswered.current.pop()
        return (data[0] as QuizRow) ?? null
      }

      let result: QuizRow | null = null
      const opened = over ?? row
      if (opened) result = await replace(opened.id, opened.updated_at ?? null)
      if (!result) {
        // There was none, or it is not the one that was opened any more.
        const now = await readQuiz()
        if (!now) {
          unanswered.current.push(sent)
          const { data, error } = await inTime(
            supabase.from('quizzes').insert({ id: newId.current, ...sent, questions: sent.questions as never, updated_at: new Date().toISOString() }).select('*').single()
          )
          if (error) throw error
          unanswered.current.pop()
          result = data as QuizRow
        } else if (isMine(now, sent)) {
          result = now
        } else if (formOfQuiz(now).questions.length === 0 || unanswered.current.some((one) => isMine(now, one))) {
          // Begun without questions, or an earlier save of this page whose answer never came.
          result = await replace(now.id, now.updated_at ?? null)
        }
        if (!result) {
          const theirs = await readQuiz()
          if (!theirs) throw new Error('The quiz could not be saved')
          keepVersion(kept, form)
          setConflict({ now: theirs, noRoom: false })
          setState('untouched')
          return false
        }
      }

      unanswered.current = []
      dropVersion(kept, form)
      setRow(result)
      setSaved({ ...form, pass_percentage: sent.pass_percentage })
      setForm((now) => ({ ...now, pass_percentage: now.pass_percentage ?? sent.pass_percentage }))
      setConflict(null)
      setOthers(keptVersions<QuizForm>(kept))
      setDeleted(null)
      setState('saved')
      return true
    } catch (error) {
      console.error('Error saving quiz:', error)
      setState('failed')
      return false
    }
  }

  const saveMineInstead = () => {
    if (!conflict) return
    // The version that goes is kept first. Without room for it, the person is told before it is replaced.
    if (!keepVersion(kept, formOfQuiz(conflict.now)) && !conflict.noRoom) return setConflict({ ...conflict, noRoom: true })
    save(conflict.now)
  }
  const [noRoomFor, setNoRoomFor] = useState<null | (() => void)>(null)
  /** What is on the screen goes, so it is kept first. */
  const swapFor = (go: () => void) => (keepVersion(kept, form) ? go() : setNoRoomFor(() => go))
  const take = (version: QuizForm) => {
    dropVersion(kept, version)
    setForm(version)
    setFault(null)
    setDeleted(null)
    setState('untouched')
    setOthers(keptVersions<QuizForm>(kept))
  }
  const takeOther = () =>
    swapFor(() => {
      if (!conflict) return
      const theirs = formOfQuiz(conflict.now)
      setRow(conflict.now)
      setSaved(theirs)
      setConflict(null)
      take(theirs)
    })

  // Back to the course this quiz belongs to; to the list if it is not known.
  const back = <Link href={course ? `/instructor/courses/${course.slug}` : '/instructor'} className={plainLink}>{course ? `Back to ${course.title}` : 'Back to courses'}</Link>

  if (opened === 'opening') return <SabiPageLoader text="Opening the quiz..." />
  if (opened === 'failed') return <ConnectionProblem title="We could not open this quiz." onRetry={open} />
  if (opened !== 'open' || !lesson) {
    return (
      <main className="mx-auto max-w-3xl px-4 pb-24 pt-6 sm:px-6">
        {back}
        <h1 className="mt-4 text-3xl font-medium tracking-tight text-gray-900">{opened === 'missing' ? 'This lesson is not there any more.' : 'This quiz belongs to another instructor.'}</h1>
        <p className="mt-3 text-lg text-gray-600">{opened === 'missing' ? 'It may have been deleted in another tab.' : 'Only the instructor of a course can change its quizzes.'}</p>
      </main>
    )
  }

  const many = form.questions.length
  const passMark = form.pass_percentage ?? USUAL_PASS_MARK
  const pass = many > 0 ? `Learners pass with ${neededToPass(many, passMark)} of ${many} right.` : ''
  const settings = `${passMark}% to pass · ${form.time_limit_minutes ? `${form.time_limit_minutes} minutes` : 'No time limit'}`
  const says =
    state === 'saving' ? 'Saving...'
    : conflict ? 'Not saved. Your version is still here.'
    : fault ? `Not saved. ${fault.question !== undefined ? `Question ${fault.question + 1}: ${fault.message.charAt(0).toLowerCase()}${fault.message.slice(1)}` : fault.message}`
    : state === 'failed' ? 'Not saved. Your questions are still here. Check your connection, then try again.'
    : unsaved ? `Not saved yet.${live ? ' Learners will see these changes when you save.' : ''}`
    : state === 'saved' ? `Saved. ${pass}`
    : row && saved.questions[0]?.question ? pass : 'Write a question, its answers, and choose the right one.'

  return (
    <div className="min-h-screen bg-gray-50">
      {leaving && (
        <Dialog
          title="Save the quiz first?"
          message="You have changes here that are not saved."
          onClose={() => setLeaving(null)}
          actions={[
            { label: 'Keep editing', onClick: () => setLeaving(null) },
            { label: 'Leave without saving', onClick: () => { setLeaving(null); leaving() } },
            { label: 'Save and go on', main: true, onClick: async () => { setLeaving(null); if (await save()) leaving() } },
          ]}
        />
      )}
      {noRoomFor && (
        <Dialog
          title="There is no room to keep your version"
          message="This device cannot hold both. If you go on, the version on the screen is gone."
          onClose={() => setNoRoomFor(null)}
          actions={[
            { label: 'Go on without it', onClick: () => { setNoRoomFor(null); noRoomFor() } },
            { label: 'Keep mine on the screen', onClick: () => setNoRoomFor(null), main: true },
          ]}
        />
      )}

      <main ref={page} className="mx-auto max-w-3xl px-4 pb-24 pt-4 sm:px-6 sm:pt-6">
        {back}
        <div className="mb-8 mt-1 break-words">
          {isModuleQuiz(lesson) ? <p className="mb-1 text-lg text-gray-600">Quiz at the end of a module</p> : <p className="mb-1 text-lg text-gray-600">Quiz for the lesson</p>}
          <Title as="h1" size="text-3xl sm:text-4xl">{lesson.title}</Title>
        </div>

        {conflict && (
          <section role="alert" className={`${card} mb-6 px-4 py-5 sm:px-8`}>
            <h2 className="flex items-center gap-3 text-xl font-medium tracking-tight text-gray-900"><Dot colour="amber" />This quiz was changed somewhere else</h2>
            <p className="mb-4 mt-2 text-base text-gray-600">
              {conflict.noRoom
                ? 'This device has no room to keep the other version. Copy what you need from it below. Saving yours again replaces it.'
                : 'Another tab or device saved it after you opened it here. Your version has not replaced it. Whichever you choose, the other one is kept on this device.'}
            </p>
            <Fold title="See the other version" open={conflict.noRoom}>
              <ol className="list-decimal space-y-3 pl-6 text-base text-gray-700">
                {formOfQuiz(conflict.now).questions.map((one, i) => (
                  <li key={i}>{one.question}<span className="block text-gray-600">{(one.options ?? []).map((option, o) => (o === one.correct_answer ? `${option} (right)` : option)).join(' · ')}</span></li>
                ))}
              </ol>
            </Fold>
            <button type="button" className={secondButton} onClick={takeOther}>Use the other version</button>
          </section>
        )}
        {!conflict && others.map(({ form: other, at }) => (
          <div key={at} className="mb-5 flex flex-wrap items-center gap-x-5 text-base text-gray-600">
            <span>Another version of this quiz, with {other.questions.length} {other.questions.length === 1 ? 'question' : 'questions'}, is kept on this device.</span>
            <button type="button" className={plainLink} onClick={() => swapFor(() => take(other))}>Bring it back</button>
            <button type="button" className={quietLink} onClick={() => { dropVersion(kept, other); setOthers(keptVersions<QuizForm>(kept)) }}>Delete it</button>
          </div>
        ))}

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
              <button type="button" onClick={conflict ? saveMineInstead : () => save()} disabled={state === 'saving'} className={mainButton}>
                {state === 'saving' ? 'Saving...' : conflict ? 'Save mine instead' : live && row ? 'Save changes' : 'Save quiz'}
              </button>
            }
          >
            {says}
          </SaveBar>
      </main>
    </div>
  )
}
