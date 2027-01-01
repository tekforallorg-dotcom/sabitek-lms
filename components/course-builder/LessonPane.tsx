'use client'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { mainButton, plainLink } from '@/adaptive/ui/parts'
import FileUploader from '@/components/upload/file-uploader'
import { MODULE_QUIZ_TYPE } from '@/lib/lessons/module-quiz'
import { card, Field, field, Fold, oneLine, quietLink, SaveBar, secondButton } from './parts'
import Recovery, { standing } from './Recovery'
import type { Lesson, LessonForm, Module } from './types'
import type { Work } from './work'

// Tiptap pulls ~18 extensions; load it only when the editor is actually
// rendered instead of shipping it in the builder's initial bundle.
const RichTextEditor = dynamic(() => import('@/components/editor/rich-text-editor'), {
  ssr: false,
  loading: () => <div className="flex min-h-96 items-center justify-center rounded-xl border border-gray-200 text-base text-gray-600">Opening the page to write on...</div>,
})

const KINDS = [
  { value: 'text', label: 'Text' },
  { value: 'youtube', label: 'YouTube video' },
  { value: 'pdf', label: 'PDF document' },
  { value: 'powerpoint', label: 'PowerPoint' },
]

/** The words of a lesson without its layout, to compare two versions by. Nothing in it is run or loaded. */
function wordsOf(form: LessonForm): string {
  if (form.content_type === 'youtube') return form.youtube_url || 'No video yet.'
  if (form.content_type === 'pdf') return form.pdf_url || 'No file yet.'
  if (form.content_type === 'powerpoint') return form.powerpoint_url || 'No file yet.'
  const page = new DOMParser().parseFromString(form.content.replace(/<\/(p|h[1-6]|li|tr|div)>/g, '\n</$1>'), 'text/html')
  const pictures = page.querySelectorAll('img').length
  return [page.body.textContent?.trim() || 'No text.', pictures > 0 && `(${pictures} ${pictures === 1 ? 'picture' : 'pictures'})`].filter(Boolean).join('\n\n')
}

interface LessonPaneProps {
  work: Work<LessonForm, Lesson>
  modules: Module[]
  live: boolean
  first: boolean
  /** How many questions its quiz has; null: no quiz; undefined: not known. */
  questions: number | null | undefined
  onSave: () => void
  onDelete: (lesson: Lesson) => void
}

export default function LessonPane(props: LessonPaneProps) {
  const { work, modules } = props
  const { form, row: lesson, type: change, conflict, state, busy } = work
  const problem = work.fault?.where === 'title' ? work.fault.message : null
  const quizOnly = form.content_type === MODULE_QUIZ_TYPE
  const inModule = modules.find((module) => module.id === form.module_id)
  // It closes the module it was made for, and is not moved: another module gets a quiz of its own.
  const end = inModule ? `“${inModule.title}”` : 'the module'
  const settings = [inModule ? `In “${inModule.title}”` : lesson && modules.length > 0 ? 'Not in a module' : null, form.duration_minutes > 0 && `${form.duration_minutes} min`].filter(Boolean).join(' · ')

  const save = conflict ? (conflict.now ? 'Save mine instead' : 'Save as a new lesson') : props.live && lesson ? 'Save changes' : 'Save lesson'
  const says = standing(work as never, {
    live: props.live && !!lesson,
    // On a phone the title above says as much, and the room is needed.
    idle: <span className="max-sm:sr-only">{lesson ? `You’re editing “${lesson.title}”.` : props.first ? 'Your first lesson. Give it a title, then write.' : 'A new lesson. Give it a title, then write.'}</span>,
  })

  const title = (
    <Field label={quizOnly ? 'Quiz title' : 'Lesson title'} problem={problem}>
      {(control) => (
        <input {...control} data-field="title" maxLength={255} value={form.title} placeholder={quizOnly ? 'Quiz title' : 'Lesson title'} onChange={(e) => change({ title: e.target.value })}
          className={`${field} h-14 !text-2xl font-medium tracking-tight`} />
      )}
    </Field>
  )
  const place = (
    <Field label="Module">
      {(control) => (
        <select {...control} value={form.module_id} onChange={(e) => change({ module_id: e.target.value })} className={oneLine}>
          {modules.length === 0 && !lesson && <option value="">Main Content (made for you)</option>}
          {lesson && !lesson.module_id && <option value="">Not in a module</option>}
          {modules.map((module) => <option key={module.id} value={module.id}>{module.title}</option>)}
        </select>
      )}
    </Field>
  )

  return (
    <div className={card}>
      <div className="px-4 pt-5 sm:px-8 sm:pt-7">
        <Recovery work={work} what={quizOnly ? 'quiz' : 'lesson'} className="mb-5" tell={(other) => (
          <>
            <p className="text-lg font-medium text-gray-900">{other.title}</p>
            <p className="mt-2 whitespace-pre-line break-words">{wordsOf(other)}</p>
          </>
        )} />

        {title}

        {quizOnly ? (
          <div className="py-6">
            <p className="text-base text-gray-600">
              {props.questions === undefined ? `Learners take this quiz at the end of ${end}.`
              : props.questions ? `${props.questions} ${props.questions === 1 ? 'question' : 'questions'}. Learners take this quiz at the end of ${end}.`
              : 'This quiz needs questions before learners can take it.'}
            </p>
            <Link href={`/instructor/lessons/${lesson?.id}/quiz`} className={`${mainButton} mt-4`}>{props.questions ? 'Edit questions' : 'Add questions'}</Link>
          </div>
        ) : (
          <>
            <div className="mb-5 mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
              <label htmlFor="lesson-kind" className="text-base text-gray-600">This lesson is</label>
              <select id="lesson-kind" value={form.content_type} onChange={(e) => change({ content_type: e.target.value })} className={`${oneLine} !w-auto pr-8`}>
                {KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
              </select>
            </div>

            {form.content_type === 'text' && (
              <RichTextEditor
                key={work.page}
                content={form.content}
                onChange={(content) => change({ content })}
                placeholder="Write your lesson here, or paste it from Word."
                onUploading={work.uploading}
                onLatePicture={(picture) => work.add((now) => ({ content: now.content + picture }))}
              />
            )}
            {form.content_type === 'youtube' && (
              <Field label="Link to the video" hint="Copy it from YouTube">
                {(control) => <input {...control} type="url" inputMode="url" value={form.youtube_url} onChange={(e) => change({ youtube_url: e.target.value })} placeholder="https://www.youtube.com/watch?v=..." className={oneLine} />}
              </Field>
            )}
            {form.content_type === 'pdf' && (
              <FileUploader key={`pdf-${work.page}`} label="Choose a PDF" accept=".pdf" folder="pdfs" currentUrl={form.pdf_url} onUpload={(pdf_url) => change({ pdf_url })} onUploading={work.uploading} />
            )}
            {form.content_type === 'powerpoint' && (
              <FileUploader key={`powerpoint-${work.page}`} label="Choose a PowerPoint file" accept=".ppt,.pptx" folder="presentations" currentUrl={form.powerpoint_url} onUpload={(powerpoint_url) => change({ powerpoint_url })} onUploading={work.uploading} />
            )}

            <div className="mt-6 flex flex-wrap items-center justify-between gap-x-6 border-t border-gray-200 py-2 text-base">
              <span className="text-gray-900">
                <span className="font-medium">Quiz</span>
                <span className="ml-3 text-gray-600">
                  {!lesson ? 'You can add one when the lesson is saved.'
                  : props.questions === undefined ? 'Questions learners answer after this lesson.'
                  : props.questions === null ? 'None. You can check what learners understood.'
                  : props.questions === 0 ? 'It needs questions.'
                  : `${props.questions} ${props.questions === 1 ? 'question' : 'questions'}`}
                </span>
              </span>
              {lesson && <Link href={`/instructor/lessons/${lesson.id}/quiz`} className={plainLink}>{props.questions === undefined ? 'Open the quiz' : props.questions === null ? 'Add a quiz' : props.questions === 0 ? 'Add questions' : 'Edit quiz'}</Link>}
            </div>
            <Fold title="Module and time" now={settings}>
              <div className="grid gap-6 sm:grid-cols-2">
                {place}
                <Field label="Minutes it takes">
                  {(control) => <input {...control} type="number" inputMode="numeric" min="0" value={form.duration_minutes || ''} onChange={(e) => change({ duration_minutes: Math.max(0, parseInt(e.target.value) || 0) })} placeholder="For example: 10" className={oneLine} />}
                </Field>
              </div>
            </Fold>
          </>
        )}
        {lesson && (
          <div className="border-t border-gray-200">
            <button type="button" className={quietLink} onClick={() => props.onDelete(lesson)}>{quizOnly ? 'Delete this quiz' : 'Delete this lesson'}</button>
          </div>
        )}
      </div>

      <SaveBar
        button={
          <button type="button" onClick={props.onSave} disabled={busy} className={quizOnly && !work.unsaved && !conflict ? secondButton : mainButton}>
            {state === 'saving' ? 'Saving...' : save}
          </button>
        }
      >
        {says}
      </SaveBar>
    </div>
  )
}
