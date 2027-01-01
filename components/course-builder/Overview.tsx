'use client'
import Link from 'next/link'
import { mainButton, plainLink } from '@/adaptive/ui/parts'
import { DIFFICULTY_LEVELS } from '@/lib/courses/course-options'
import { isEmptyLesson } from '@/lib/lessons/empty-lesson'
import { isModuleQuiz } from '@/lib/lessons/module-quiz'
import CourseFields, { type CourseProblems } from './CourseFields'
import { card, quietLink, SaveBar } from './parts'
import Recovery, { standing } from './Recovery'
import type { Course, CourseForm, Lesson } from './types'
import type { Work } from './work'

/** Something a learner would open and find nothing in. */
export interface Missing {
  lesson: Lesson
  why: 'questions' | 'content'
  /** After its title: "needs questions". */
  says: string
  /** Beside it in the outline. */
  short: string
  button: string
}

/** `questions`: how many the quiz of each lesson has, for those that have a quiz. In course order. */
export function missingIn(inOrder: Lesson[], questions: Map<string, number>): Missing[] {
  return inOrder.flatMap((lesson): Missing[] => {
    const many = questions.get(lesson.id)
    if (many === 0 || (isModuleQuiz(lesson) && !many)) return [{ lesson, why: 'questions', says: 'needs questions', short: 'Needs questions', button: 'Add questions' }]
    // With a quiz there is something to do in it.
    if (many || !isEmptyLesson(lesson)) return []
    const [says, short, button] =
      lesson.content_type === 'youtube' ? ['has no video yet', 'No video yet', 'Add the video']
      : lesson.content_type === 'pdf' || lesson.content_type === 'powerpoint' ? ['has no file yet', 'No file yet', 'Add the file']
      : ['is empty', 'Empty', 'Write it']
    return [{ lesson, why: 'content', says, short, button }]
  })
}

export type PublicationState = 'empty' | 'blocked' | 'ready' | 'published'

/** Null for what is missing: not known, so nothing is claimed. */
export function publicationState(course: Pick<Course, 'status'>, lessonCount: number, missing: Missing[] | null): PublicationState {
  if (lessonCount === 0) return 'empty'
  if (missing && missing.length > 0) return 'blocked'
  return course.status === 'published' ? 'published' : 'ready'
}

/** One sentence and one button: what this course needs next. */
export function Publication({ course, lessonCount, known, missing, publishing, onAddLesson, onOpenLesson, onPublish }: {
  course: Course
  lessonCount: number
  /** Whether the quizzes could be read. */
  known: boolean
  missing: Missing[]
  publishing: boolean
  onAddLesson: () => void
  onOpenLesson: (id: string) => void
  onPublish: () => void
}) {
  const state = publicationState(course, lessonCount, missing)
  const live = course.status === 'published'
  const ours = !!course.institution_id
  const [first, ...rest] = missing
  const goTo = ({ lesson, why }: Missing, label: string, look: string) =>
    why === 'questions'
      ? <Link className={look} href={`/instructor/lessons/${lesson.id}/quiz`}>{label}</Link>
      : <button type="button" className={look} onClick={() => onOpenLesson(lesson.id)}>{label}</button>
  const preview = `/courses/${course.slug}?preview=1`

  const [says, more] = {
    empty: [live ? 'Your course has no lessons.' : 'Add your first lesson.', live ? 'It is published, so learners can open it and find nothing.' : 'Write it, paste it from Word, or use a video or a file you already have.'],
    blocked: [`“${first?.lesson.title}” ${first?.says}.`, live ? 'Learners can open it already, and find nothing there.' : first?.why === 'questions' ? 'A course can be published when every quiz has at least one question.' : 'A course can be published when every lesson has something in it.'],
    ready: [known ? 'Your course is ready for learners.' : 'Publish your course when it is ready.', 'Nobody can see it until you publish it.'],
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
        {state === 'blocked' && goTo(first, first.button, mainButton)}
        {state === 'ready' && <button type="button" className={mainButton} disabled={publishing} onClick={onPublish}>{publishing ? 'Publishing...' : 'Publish course'}</button>}
        {state === 'published' && <a className={mainButton} href={preview} target="_blank" rel="noopener noreferrer">See it as a learner</a>}
      </div>
      {state === 'blocked' && rest.length > 0 && (
        <div className="mt-6 border-t border-gray-200 pt-3 text-base text-gray-600">
          <p>Also missing:</p>
          <ul>{rest.map((one) => <li key={one.lesson.id} className="flex flex-wrap items-center gap-x-3">{goTo(one, one.lesson.title, `${plainLink} text-left`)}<span>{one.says}</span></li>)}</ul>
        </div>
      )}
    </section>
  )
}

/** What the course says about itself, and the two ways of taking it away. */
export function Details({ course, size, work, onEdit, onClose, onSave, onUnpublish, onDelete }: {
  course: Course
  size: { modules: number; lessons: number }
  /** Null: they are shown and not edited. */
  work: Work<CourseForm, Course> | null
  onEdit: () => void
  onClose: () => void
  onSave: () => void
  onUnpublish: () => void
  onDelete: () => void
}) {
  const editing = !!work
  const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`
  const problems: CourseProblems = work?.fault ? { [work.fault.where]: work.fault.message } : {}
  const level = DIFFICULTY_LEVELS.find((one) => one.value === course.difficulty_level)?.label
  const live = course.status === 'published'
  return (
    <section aria-labelledby="course-details" className={card}>
      <div className={`px-5 sm:px-8 ${editing ? 'pb-2' : ''}`}>
        <div className="flex min-h-16 items-center justify-between gap-4">
          <h2 id="course-details" className="text-xl font-medium tracking-tight text-gray-900">Course details</h2>
          <button type="button" className={plainLink} onClick={editing ? onClose : onEdit}>{editing ? 'Close' : 'Edit title and details'}</button>
        </div>
        {work ? (
          <>
            <Recovery work={work} what="course" className="mb-5" tell={(other) => <><p className="font-medium text-gray-900">{other.title}</p><p className="whitespace-pre-line">{other.description}</p><p>{other.category}</p></>} />
            <CourseFields key={work.page} form={work.form} change={work.type} problems={problems} savedCategory={course.category} onUploading={work.uploading} />
          </>
        ) : (
          <div className="pb-5">
            <p className="max-w-prose whitespace-pre-line break-words text-base text-gray-700">{course.description || 'No description yet.'}</p>
            <p className="mt-3 text-base text-gray-600">{[count(size.modules, 'module'), count(size.lessons, 'lesson'), course.category, level, course.is_free ? 'Free' : `₦${(course.price ?? 0).toLocaleString('en')}`].filter(Boolean).join(' · ')}</p>
          </div>
        )}
      </div>
      {work ? (
        <SaveBar button={<button type="button" className={mainButton} disabled={work.busy} onClick={onSave}>{work.state === 'saving' ? 'Saving...' : work.conflict ? 'Save mine instead' : 'Save changes'}</button>}>
          {standing(work as never, { live })}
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
