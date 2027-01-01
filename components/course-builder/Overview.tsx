'use client'
import Link from 'next/link'
import { mainButton, plainLink } from '@/adaptive/ui/parts'
import { DIFFICULTY_LEVELS } from '@/lib/courses/course-options'
import type { PublishCheck } from '@/lib/lessons/publish-check'
import CourseFields, { type CourseProblems } from './CourseFields'
import { card, quietLink, SaveBar } from './parts'
import type { Course, CourseForm } from './types'

export type PublicationState = 'empty' | 'blocked' | 'ready' | 'published'

/** Null for the check: not known, so nothing is claimed about the quizzes. */
export function publicationState(course: Pick<Course, 'status'>, lessonCount: number, check: PublishCheck | null): PublicationState {
  if (lessonCount === 0 || check?.noLessons) return 'empty'
  if (check && check.emptyQuizzes.length > 0) return 'blocked'
  return course.status === 'published' ? 'published' : 'ready'
}

/** One sentence and one button: what this course needs next. */
export function Publication({ course, lessonCount, check, publishing, onAddLesson, onPublish }: {
  course: Course
  lessonCount: number
  check: PublishCheck | null
  publishing: boolean
  onAddLesson: () => void
  onPublish: () => void
}) {
  const state = publicationState(course, lessonCount, check)
  const live = course.status === 'published'
  const ours = !!course.institution_id
  const [first, ...rest] = check?.emptyQuizzes ?? []
  const preview = `/courses/${course.slug}?preview=1`

  const [says, more] = {
    empty: [live ? 'Your course has no lessons.' : 'Add your first lesson.', live ? 'It is published, so learners can open it and find nothing.' : 'Write it, paste it from Word, or use a video or a file you already have.'],
    blocked: [`“${first?.title}” needs questions.`, live ? 'Learners can see this quiz already, and it has nothing to answer.' : 'A course can be published when every quiz has at least one question.'],
    ready: [check ? 'Your course is ready for learners.' : 'Publish your course when it is ready.', 'Nobody can see it until you publish it.'],
    published: ours
      ? ['Your course is in the Course Library.', 'An admin of your organisation adds it to a programme, if they have not yet. Learners see it after that.']
      : ['Your course is published.', 'Learners can find it in the catalogue and start.'],
  }[state]

  return (
    <section aria-label="Publishing" className={`${card} px-5 py-6 sm:p-8`}>
      <h2 className="break-words text-2xl font-medium tracking-tight text-gray-900 sm:text-3xl">{says}</h2>
      <p className="mt-2 text-lg text-gray-600">{more}</p>
      <div className="mt-6">
        {state === 'empty' && <button type="button" className={mainButton} onClick={onAddLesson}>Add a lesson</button>}
        {state === 'blocked' && <Link className={mainButton} href={`/instructor/lessons/${first.id}/quiz`}>Add questions</Link>}
        {state === 'ready' && <button type="button" className={mainButton} disabled={publishing} onClick={onPublish}>{publishing ? 'Publishing...' : 'Publish course'}</button>}
        {state === 'published' && <a className={mainButton} href={preview} target="_blank" rel="noopener noreferrer">See it as a learner</a>}
      </div>
      {state === 'blocked' && rest.length > 0 && (
        <div className="mt-6 border-t border-gray-200 pt-3 text-base text-gray-600">
          <p>{rest.length === 1 ? 'This quiz needs questions too:' : 'These quizzes need questions too:'}</p>
          <ul>{rest.map((quiz) => <li key={quiz.id}><Link className={plainLink} href={`/instructor/lessons/${quiz.id}/quiz`}>{quiz.title}</Link></li>)}</ul>
        </div>
      )}
    </section>
  )
}

/** What the course says about itself, and the two ways of taking it away. */
export function Details({ course, editing, form, change, problems, unsaved, saving, failed, uploading, onEdit, onClose, onSave, onUploading, onUnpublish, onDelete }: {
  course: Course
  editing: boolean
  form: CourseForm
  change: (part: Partial<CourseForm>) => void
  problems: CourseProblems
  unsaved: boolean
  saving: boolean
  failed: string | null
  uploading: boolean
  onEdit: () => void
  onClose: () => void
  onSave: () => void
  onUploading: (busy: boolean) => void
  onUnpublish: () => void
  onDelete: () => void
}) {
  const level = DIFFICULTY_LEVELS.find((one) => one.value === course.difficulty_level)?.label
  const live = course.status === 'published'
  return (
    <section aria-labelledby="course-details" className={card}>
      <div className={`px-5 sm:px-8 ${editing ? 'pb-2' : ''}`}>
        <div className="flex min-h-16 items-center justify-between gap-4">
          <h2 id="course-details" className="text-xl font-medium tracking-tight text-gray-900">Course details</h2>
          <button type="button" className={plainLink} onClick={editing ? onClose : onEdit}>{editing ? 'Close' : 'Edit title and details'}</button>
        </div>
        {editing ? (
          <CourseFields form={form} change={change} problems={problems} savedCategory={course.category} onUploading={onUploading} />
        ) : (
          <div className="pb-5">
            <p className="max-w-prose whitespace-pre-line break-words text-base text-gray-700">{course.description || 'No description yet.'}</p>
            <p className="mt-3 text-base text-gray-600">{[course.category, level, course.is_free ? 'Free' : `₦${(course.price ?? 0).toLocaleString('en')}`].filter(Boolean).join(' · ')}</p>
          </div>
        )}
      </div>
      {editing ? (
        <SaveBar button={<button type="button" className={mainButton} disabled={saving || uploading} onClick={onSave}>{saving ? 'Saving...' : 'Save changes'}</button>}>
          {saving ? 'Saving...' : uploading ? 'Wait for the picture, then save.' : failed ?? (!unsaved ? '' : live ? 'Not saved yet. Learners will see these changes when you save.' : 'Not saved yet.')}
        </SaveBar>
      ) : (
        <div className="flex flex-wrap gap-x-8 border-t border-gray-200 px-5 py-1 sm:px-8">
          {live && <button type="button" className={quietLink} onClick={onUnpublish}>Unpublish</button>}
          <button type="button" className={quietLink} onClick={onDelete}>Delete this course</button>
        </div>
      )}
    </section>
  )
}
