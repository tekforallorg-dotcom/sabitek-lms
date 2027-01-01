'use client'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { mainButton, plainLink } from '@/adaptive/ui/parts'
import FileUploader from '@/components/upload/file-uploader'
import { MODULE_QUIZ_TYPE } from '@/lib/lessons/module-quiz'
import { card, Dot, Field, Fold, oneLine, quietLink, SaveBar, secondButton } from './parts'
import type { Lesson, LessonForm, Module } from './types'
import type { KeptVersion } from './versions'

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

const clock = (at: number) => {
  const then = new Date(at)
  const time = then.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return then.toDateString() === new Date().toDateString() ? `today at ${time}` : `${then.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })} at ${time}`
}

export interface Conflict {
  /** What is in the course now. Null: the lesson was deleted. */
  now: Lesson | null
  form: LessonForm | null
  /** This device has no room to keep the version that would be replaced. */
  noRoom: boolean
}

/** What is true about the text on the screen. */
export type SaveState = 'untouched' | 'saving' | 'saved' | 'failed'

interface LessonPaneProps {
  /** Null: a new one. */
  lesson: Lesson | null
  form: LessonForm
  change: (part: Partial<LessonForm>) => void
  /** Changes whenever the text comes from somewhere else than the keyboard. */
  page: number
  modules: Module[]
  live: boolean
  first: boolean
  unsaved: boolean
  state: SaveState
  onDevice: boolean
  uploading: boolean
  problem: string | null
  conflict: Conflict | null
  others: KeptVersion<LessonForm>[]
  /** How many questions its quiz has; null: no quiz; undefined: not known. */
  questions: number | null | undefined
  draftKey: string
  onDraft: (html: string, kept: boolean) => void
  onUploading: (busy: boolean) => void
  onSave: () => void
  onUseOther: () => void
  onBringBack: (version: LessonForm) => void
  onForget: (version: LessonForm) => void
  onDelete: () => void
}

export default function LessonPane(props: LessonPaneProps) {
  const { lesson, form, change, modules, conflict, unsaved, state } = props
  const quizOnly = form.content_type === MODULE_QUIZ_TYPE
  const inModule = modules.find((module) => module.id === form.module_id)
  const settings = [inModule ? `In “${inModule.title}”` : lesson && modules.length > 0 ? 'Not in a module' : null, form.duration_minutes > 0 && `${form.duration_minutes} min`].filter(Boolean).join(' · ')
  const draft = unsaved && props.onDevice && form.content_type === 'text'

  const save = conflict ? (conflict.now ? 'Save mine instead' : 'Save as a new lesson') : props.live && lesson ? 'Save changes' : 'Save lesson'
  const says =
    state === 'saving' ? 'Saving...'
    : props.uploading ? 'Wait for the file, then save.'
    : conflict ? `Not saved. Your version is still here${draft ? ', and on this device' : ''}.`
    : state === 'failed' ? `Not saved. Your text is still here${draft ? ', and on this device' : ''}. Check your connection, then try again.`
    : unsaved ? [draft ? 'Draft saved on this device, not in the course yet.' : 'Not saved yet.', props.live && lesson && 'Learners will see these changes when you save.'].filter(Boolean).join(' ')
    : state === 'saved' ? 'Saved.'
    // On a phone the title above says as much, and the room is needed.
    : <span className="max-sm:sr-only">{lesson ? `You’re editing “${lesson.title}”.` : props.first ? 'Your first lesson. Give it a title, then write.' : 'A new lesson. Give it a title, then write.'}</span>

  const title = (
    <div>
      <label htmlFor="lesson-title" className="sr-only">{quizOnly ? 'Quiz title' : 'Lesson title'}</label>
      <input
        id="lesson-title" data-field="title" maxLength={255} value={form.title} placeholder={quizOnly ? 'Quiz title' : 'Lesson title'}
        aria-invalid={props.problem ? true : undefined} aria-describedby={props.problem ? 'lesson-title-problem' : undefined}
        onChange={(e) => change({ title: e.target.value })}
        className="w-full border-0 border-b border-gray-200 bg-transparent px-0 pb-3 text-2xl font-medium tracking-tight text-gray-900 placeholder:text-gray-500 hover:border-gray-400 focus:border-red-600 focus:outline-none focus:ring-0 sm:text-3xl"
      />
      {props.problem && <p id="lesson-title-problem" className="mt-2 text-base text-red-700">{props.problem}</p>}
    </div>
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
        {conflict && (
          <section role="alert" className="mb-6 border-b border-gray-200 pb-5">
            <h2 className="flex items-center gap-3 text-xl font-medium tracking-tight text-gray-900">
              <Dot colour="amber" />
              {conflict.now ? 'This lesson was changed somewhere else' : 'This lesson was deleted somewhere else'}
            </h2>
            <p className="mb-4 mt-2 text-base text-gray-600">
              {!conflict.now ? 'Your text is still here. You can save it as a new lesson.'
              : conflict.noRoom ? 'This device has no room to keep the other version. Copy what you need from it below. Saving yours again replaces it.'
              : 'Another tab or device saved it after you opened it here. Your version has not replaced it. Whichever you choose, the other one is kept on this device.'}
            </p>
            {conflict.form && (
              <>
                <Fold title="See the other version" open={conflict.noRoom}>
                  <div className="max-h-80 overflow-y-auto rounded-xl bg-gray-50 p-4">
                    <p className="text-lg font-medium text-gray-900">{conflict.form.title}</p>
                    <p className="mt-2 whitespace-pre-line break-words text-base text-gray-700">{wordsOf(conflict.form)}</p>
                  </div>
                </Fold>
                <button type="button" className={secondButton} onClick={props.onUseOther}>Use the other version</button>
              </>
            )}
          </section>
        )}
        {!conflict && props.others.map(({ form: other, at }) => (
          <div key={at} className="mb-5 flex flex-wrap items-center gap-x-5 border-b border-gray-200 pb-2 text-base text-gray-600">
            <span className="min-w-0">Another version of this lesson, from {clock(at)}, is kept on this device.</span>
            <button type="button" className={plainLink} onClick={() => props.onBringBack(other)}>Bring it back</button>
            <button type="button" className={quietLink} onClick={() => props.onForget(other)}>Delete it</button>
          </div>
        ))}

        {title}

        {quizOnly ? (
          <div className="py-6">
            <p className="text-base text-gray-600">
              {props.questions === undefined ? 'Learners take this quiz at the end of the module.'
              : props.questions ? `${props.questions} ${props.questions === 1 ? 'question' : 'questions'}. Learners take this quiz at the end of the module.`
              : 'This quiz needs questions before learners can take it.'}
            </p>
            <Link href={`/instructor/lessons/${lesson?.id}/quiz`} className={`${mainButton} mt-4`}>{props.questions ? 'Edit questions' : 'Add questions'}</Link>
            <div className="mt-8 max-w-md">{place}</div>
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
                key={props.page}
                content={form.content}
                onChange={(content) => change({ content })}
                placeholder="Write your lesson here, or paste it from Word."
                autosaveKey={props.draftKey}
                onDraft={props.onDraft}
              />
            )}
            {form.content_type === 'youtube' && (
              <Field label="Link to the video" hint="Copy it from YouTube">
                {(control) => <input {...control} type="url" inputMode="url" value={form.youtube_url} onChange={(e) => change({ youtube_url: e.target.value })} placeholder="https://www.youtube.com/watch?v=..." className={oneLine} />}
              </Field>
            )}
            {form.content_type === 'pdf' && (
              <FileUploader key={`pdf-${props.page}`} label="Choose a PDF" accept=".pdf" folder="pdfs" currentUrl={form.pdf_url} onUpload={(pdf_url) => change({ pdf_url })} onUploading={props.onUploading} />
            )}
            {form.content_type === 'powerpoint' && (
              <FileUploader key={`powerpoint-${props.page}`} label="Choose a PowerPoint file" accept=".ppt,.pptx" folder="presentations" currentUrl={form.powerpoint_url} onUpload={(powerpoint_url) => change({ powerpoint_url })} onUploading={props.onUploading} />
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
            <button type="button" className={quietLink} onClick={props.onDelete}>{quizOnly ? 'Delete this quiz' : 'Delete this lesson'}</button>
          </div>
        )}
      </div>

      <SaveBar
        button={
          <button type="button" onClick={props.onSave} disabled={state === 'saving' || props.uploading} className={quizOnly && !unsaved && !conflict ? secondButton : mainButton}>
            {state === 'saving' ? 'Saving...' : save}
          </button>
        }
      >
        {says}
      </SaveBar>
    </div>
  )
}
