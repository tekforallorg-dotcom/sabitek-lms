'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { plainLink, Title } from '@/adaptive/ui/parts'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { toast } from '@/components/ui/toast'
import type { CourseProblems } from '@/components/course-builder/CourseFields'
import LessonPane, { type Conflict, type SaveState } from '@/components/course-builder/LessonPane'
import ModulePane, { type ModuleForm } from '@/components/course-builder/ModulePane'
import Outline, { rowId } from '@/components/course-builder/Outline'
import { Details, Publication, publicationState } from '@/components/course-builder/Overview'
import { Dialog, Dot, type DialogAction } from '@/components/course-builder/parts'
import {
  EMPTY_COURSE, EMPTY_LESSON, formOfCourse, formOfLesson, sameForm,
  type Course, type CourseForm, type Lesson, type LessonForm, type Module,
} from '@/components/course-builder/types'
import { useUnsaved } from '@/components/course-builder/useUnsaved'
import { dropVersion, keepVersion, keptVersions, type KeptVersion } from '@/components/course-builder/versions'
import { useAuth } from '@/hooks/useAuth'
import { askServer, inTime } from '@/lib/ask-server'
import { authFetch } from '@/lib/auth-fetch'
import { buildLessonSequence } from '@/lib/lesson-gating'
import {
  MODULE_QUIZ_TYPE,
  findModuleQuiz,
  isModuleQuiz,
  moduleQuizTitle,
  orderAfterAll,
  quizOrderAfterNewLesson,
  uniqueSlug,
} from '@/lib/lessons/module-quiz'
import { checkPublish, mayPublish, publishRefusal, type PublishCheck } from '@/lib/lessons/publish-check'
import { supabase } from '@/lib/supabase'
import { unguessableName } from '@/lib/upload-name'
import { generateSlug } from '@/lib/utils'

/** What is open beside the outline. A lesson or module that is null is a new one. */
type Open = { at: 'overview' } | { at: 'details' } | { at: 'lesson'; lesson: Lesson | null } | { at: 'module'; module: Module | null }

const NO_MODULE: ModuleForm = { title: '', description: '' }
const TRY_AGAIN = 'Not saved. What you typed is still here. Check your connection, then try again.'

/** Everything a save sends is in the course already: it is that save. */
const isSaved = (now: object, sent: object) =>
  Object.entries(sent).every(([part, value]) => ((now as Record<string, unknown>)[part] ?? null) === (value ?? null))

/** The questions of each quiz, by lesson: a list, or now and then the same list as text. */
function countQuestions(quizzes: { lesson_id: string | null; questions: unknown }[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const { lesson_id, questions } of quizzes) {
    if (!lesson_id) continue
    let list = questions
    if (typeof list === 'string') {
      try {
        list = JSON.parse(list)
      } catch {
        list = []
      }
    }
    counts.set(lesson_id, Math.max(counts.get(lesson_id) ?? 0, Array.isArray(list) ? list.length : 0))
  }
  return counts
}

/** Calls our API and throws in words for the instructor when it did not work. */
async function change(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: object) {
  const res = await inTime(authFetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }))
  const answer = await res.json().catch(() => null)
  if (!res.ok) throw Object.assign(new Error(answer?.error || TRY_AGAIN), { said: !!answer?.error })
  return answer?.data ?? answer
}
const wordsFor = (error: unknown, otherwise: string) => ((error as { said?: boolean })?.said ? (error as Error).message : otherwise)

export default function CourseBuilderPage() {
  const params = useParams()
  const router = useRouter()
  const { user, loading } = useAuth()
  const [course, setCourse] = useState<Course | null>(null)
  const [lessons, setLessons] = useState<Lesson[]>([])
  const [modules, setModules] = useState<Module[]>([])
  const [courseLoading, setCourseLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  /** What is still missing before publishing. Null: not known, so nothing is said. */
  const [publishCheck, setPublishCheck] = useState<PublishCheck | null>(null)
  const [questions, setQuestions] = useState<Map<string, number> | null>(null)
  const [publishing, setPublishing] = useState(false)

  const [open, setOpen] = useState<Open>({ at: 'overview' })
  /** Counts what was opened: an answer that comes back later belongs to what was open then. */
  const visit = useRef(0)
  const [shown, setShown] = useState(0)
  const pane = useRef<HTMLDivElement>(null)
  const [uploading, setUploading] = useState(false)

  const [courseForm, setCourseForm] = useState<CourseForm>(EMPTY_COURSE)
  const [courseProblems, setCourseProblems] = useState<CourseProblems>({})
  const [savingCourse, setSavingCourse] = useState(false)
  const [courseFailed, setCourseFailed] = useState<string | null>(null)

  const [moduleForm, setModuleForm] = useState<ModuleForm>(NO_MODULE)
  const [moduleProblem, setModuleProblem] = useState<string | null>(null)
  const [moduleFailed, setModuleFailed] = useState<string | null>(null)
  const [savingModule, setSavingModule] = useState(false)

  const [lessonForm, setLessonForm] = useState<LessonForm>(EMPTY_LESSON)
  /** The form as it is in the course: what differs from it is not saved. */
  const [savedForm, setSavedForm] = useState<LessonForm>(EMPTY_LESSON)
  const [lessonState, setLessonState] = useState<SaveState>('untouched')
  const [lessonProblem, setLessonProblem] = useState<string | null>(null)
  const [onDevice, setOnDevice] = useState(false)
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const [others, setOthers] = useState<KeptVersion<LessonForm>[]>([])
  const [page, setPage] = useState(0)
  const [saveAsNew, setSaveAsNew] = useState(false)
  /** The id a new lesson will have, chosen here: a second try is then the same lesson and not a second one. */
  const newLessonId = useRef('')
  /** Saves that were sent and never answered. The course may have them or not. */
  const unanswered = useRef<object[]>([])

  const [savingOrder, setSavingOrder] = useState(false)
  const [moved, setMoved] = useState('')
  const [addingQuizTo, setAddingQuizTo] = useState<string | null>(null)

  const [modal, setModal] = useState<{ title: string; message: string; actions?: DialogAction[] } | null>(null)
  const showModal = (title: string, message: string, actions?: DialogAction[]) => setModal({ title, message, actions })
  const closeModal = () => setModal(null)

  const editingLesson = open.at === 'lesson' ? open.lesson : null
  const unsavedLesson = open.at === 'lesson' && !sameForm(lessonForm, savedForm)
  const unsavedCourse = open.at === 'details' && !!course && !sameForm(courseForm, formOfCourse(course))
  const unsavedModule =
    open.at === 'module' && !sameForm(moduleForm, open.module ? { title: open.module.title, description: open.module.description || '' } : NO_MODULE)
  const unsaved = unsavedLesson || unsavedCourse || unsavedModule

  useEffect(() => {
    if (!loading) {
      if (!user) {
        router.push('/auth/login')
      } else {
        fetchCourseData()
      }
    }
  }, [user, loading, params.slug, router])

  const fetchCourseData = async () => {
    try {
      const { data: courseData, error: courseError } = await inTime(
        supabase.from('courses').select('*').eq('slug', params.slug).eq('instructor_id', user?.id).maybeSingle()
      )

      if (courseError) throw courseError
      if (!courseData) {
        console.error('Course not found or unauthorized')
        router.push('/instructor')
        return
      }

      // Everything is read before anything is shown: a part that did not come
      // must not look like "No lessons yet".
      const [{ data: lessonsData, error: lessonsError }, modulesAnswer] = await Promise.all([
        inTime(supabase.from('lessons').select('*').eq('course_id', courseData.id).order('lesson_order')),
        askServer<{ modules: Module[] }>(`/api/courses/${courseData.id}/modules`),
      ])
      if (lessonsError) throw lessonsError
      if (modulesAnswer.kind !== 'ok') throw new Error('The modules could not be read')

      setFailed(false)
      setCourse(courseData)
      setLessons(lessonsData)
      setModules(modulesAnswer.data.modules || [])
      readPublishCheck(lessonsData)
    } catch (error) {
      console.error('Error fetching course:', error)
      setFailed(true)
    } finally {
      setCourseLoading(false)
    }
  }

  /** Read again and not guessed: questions are written on another page, or in another tab. */
  const readPublishCheck = async (ofLessons: Pick<Lesson, 'id' | 'title' | 'content_type'>[]) => {
    let check: PublishCheck | null = null
    let counts: Map<string, number> | null = null
    if (ofLessons.length === 0) {
      check = checkPublish([], [])
      counts = new Map()
    } else {
      const { data, error } = await supabase
        .from('quizzes')
        .select('lesson_id, questions')
        .in('lesson_id', ofLessons.map((lesson) => lesson.id))
      if (!error) {
        check = checkPublish(ofLessons, data)
        counts = countQuestions(data)
      }
    }
    setPublishCheck(check)
    setQuestions(counts)
    return check
  }

  /** In the order learners meet them. */
  const sequence = useMemo(() => buildLessonSequence(lessons, modules), [lessons, modules])

  // Something is missing for publishing: back from the tab where it was put right, look again.
  const blocked = publishCheck !== null && !mayPublish(publishCheck)
  useEffect(() => {
    if (!blocked) return
    const back = () => {
      if (document.visibilityState === 'visible') readPublishCheck(sequence)
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [blocked, sequence])

  // ── WHAT IS OPEN ─────────────────────────────────────────────────

  const show = (next: Open) => {
    visit.current += 1
    setShown(visit.current)
    setOpen(next)
    setUploading(false)
    if (next.at === 'details' && course) {
      setCourseForm(formOfCourse(course))
      setCourseProblems({})
      setCourseFailed(null)
    }
    if (next.at === 'module') {
      setModuleForm(next.module ? { title: next.module.title, description: next.module.description || '' } : NO_MODULE)
      setModuleProblem(null)
      setModuleFailed(null)
    }
  }
  const showLesson = (lesson: Lesson | null, moduleId: string | null = null) => {
    show({ at: 'lesson', lesson })
    const form = lesson ? formOfLesson(lesson) : { ...EMPTY_LESSON, module_id: moduleId ?? modules[0]?.id ?? '' }
    setLessonForm(form)
    setSavedForm(form)
    setLessonState('untouched')
    setLessonProblem(null)
    setOnDevice(false)
    setConflict(null)
    setOthers(lesson ? keptVersions<LessonForm>(lesson.id) : [])
    setPage((n) => n + 1)
    newLessonId.current = unguessableName()
    unanswered.current = []
  }
  const overview = () => {
    const back = open.at === 'lesson' ? open.lesson?.id : open.at === 'module' ? open.module?.id : null
    show({ at: 'overview' })
    // On a phone this is the way back to the list: to the row it was opened from.
    if (back) setTimeout(() => document.getElementById?.(rowId(back))?.focus())
  }

  // What was just opened is in sight, and is what a screen reader reads next.
  const closed = open.at === 'overview'
  useEffect(() => {
    if (closed) return
    const top = pane.current?.getBoundingClientRect?.().top ?? 0
    if (top < 64 || top > window.innerHeight / 2) pane.current?.scrollIntoView?.({ block: 'start' })
    pane.current?.focus?.({ preventScroll: true })
  }, [shown, closed])

  /** Goes on, unless something typed here would be lost: then the person decides first. */
  const leaveFor = (go: () => void) => {
    if (!unsaved) return go()
    const what = open.at === 'lesson' ? lessonForm.title.trim() || 'this lesson' : open.at === 'module' ? moduleForm.title.trim() || 'this module' : 'the course details'
    showModal(`Save ${what.startsWith('th') ? what : `“${what}”`} first?`, 'You have changes here that are not saved.', [
      { label: 'Keep editing', onClick: closeModal },
      {
        label: 'Leave without saving',
        onClick: () => {
          closeModal()
          go()
        },
      },
      {
        label: 'Save and go on',
        main: true,
        onClick: async () => {
          closeModal()
          const save = { lesson: () => saveLesson(), module: saveModule, details: saveCourse, overview: async () => true }[open.at]
          if (await save()) go()
        },
      },
    ])
  }
  useUnsaved(unsaved, leaveFor)

  const pointAt = (name: string) => pane.current?.querySelector?.<HTMLElement>(`[data-field="${name}"]`)?.focus()

  // ── THE COURSE ───────────────────────────────────────────────────

  const saveCourse = async (): Promise<boolean> => {
    if (!course || savingCourse) return false
    if (!courseForm.title.trim()) {
      setCourseProblems({ title: 'Give the course a title.' })
      pointAt('title')
      return false
    }
    setCourseProblems({})
    setSavingCourse(true)
    setCourseFailed(null)
    const visited = visit.current
    try {
      const { data: saved, error } = await inTime(
        supabase
          .from('courses')
          .update({
            title: courseForm.title,
            description: courseForm.description,
            category: courseForm.category,
            difficulty_level: courseForm.difficulty_level,
            cover_image_url: courseForm.cover_image_url || null,
            intro_video_url: courseForm.intro_video_url || null,
            is_free: courseForm.is_free,
            price: courseForm.is_free ? 0 : courseForm.price,
          })
          .eq('id', course.id)
          .select('id')
      )
      if (error) throw error
      if (saved.length === 0) throw new Error('No course was saved')
      toast.success('Course details saved.')
      if (visited === visit.current) show({ at: 'overview' })
      fetchCourseData()
      return true
    } catch (error) {
      console.error('Error updating course:', error)
      setCourseFailed(TRY_AGAIN)
      return false
    } finally {
      setSavingCourse(false)
    }
  }

  const deleteCourse = () => {
    if (!course) return
    showModal(`Delete “${course.title}”?`, 'All its lessons and quizzes go with it. This cannot be undone.', [
      { label: 'Keep it', onClick: closeModal },
      {
        label: 'Delete the course',
        main: true,
        onClick: async () => {
          closeModal()
          try {
            const { error: lessonsError } = await supabase.from('lessons').delete().eq('course_id', course.id)
            if (lessonsError) throw lessonsError

            // Also delete modules
            await supabase.from('modules').delete().eq('course_id', course.id)

            const { error: courseError } = await supabase.from('courses').delete().eq('id', course.id)
            if (courseError) throw courseError

            toast.success('The course is deleted.')
            router.push('/instructor')
          } catch (error) {
            console.error('Error deleting course:', error)
            showModal('The course was not deleted', 'Check your connection, then look at what is still here before you try again.')
            fetchCourseData()
          }
        },
      },
    ])
  }

  // ── MODULES ──────────────────────────────────────────────────────

  const saveModule = async (): Promise<boolean> => {
    if (!course || open.at !== 'module' || savingModule) return false
    const editing = open.module
    if (!moduleForm.title.trim()) {
      setModuleProblem('Give the module a name.')
      pointAt('title')
      return false
    }
    setModuleProblem(null)
    setModuleFailed(null)
    setSavingModule(true)
    const visited = visit.current
    try {
      const body = { title: moduleForm.title.trim(), description: moduleForm.description.trim() || (editing ? '' : undefined) }
      const saved: Module = editing
        ? await change(`/api/modules/${editing.id}`, 'PATCH', body)
        : await change(`/api/courses/${course.id}/modules`, 'POST', body)
      toast.success(editing ? 'Module saved.' : 'Module added.')
      if (visited === visit.current) show({ at: 'module', module: { ...(editing ?? { lesson_count: 0 }), ...saved } as Module })
      fetchCourseData()
      return true
    } catch (error) {
      console.error('Module save error:', error)
      setModuleFailed(wordsFor(error, TRY_AGAIN))
      // It may be there all the same, when only the answer was lost: then the outline shows it.
      fetchCourseData()
      return false
    } finally {
      setSavingModule(false)
    }
  }

  const deleteModule = (module: Module) => {
    const inside = lessons.filter((lesson) => lesson.module_id === module.id).length || module.lesson_count
    if (inside > 0) {
      showModal('This module still has lessons', `“${module.title}” has ${inside} ${inside === 1 ? 'lesson' : 'lessons'}. Move them to another module or delete them first.`)
      return
    }
    showModal(`Delete “${module.title}”?`, 'This cannot be undone.', [
      { label: 'Keep it', onClick: closeModal },
      {
        label: 'Delete the module',
        main: true,
        onClick: async () => {
          closeModal()
          try {
            await change(`/api/modules/${module.id}`, 'DELETE')
            toast.success('The module is deleted.')
            show({ at: 'overview' })
            fetchCourseData()
          } catch (error) {
            console.error('Module delete error:', error)
            showModal('The module was not deleted', wordsFor(error, 'Check your connection, then try again.'))
          }
        },
      },
    ])
  }

  const moveModule = async (moduleId: string, direction: 'up' | 'down') => {
    const currentIndex = modules.findIndex((m) => m.id === moduleId)
    if (currentIndex === -1 || savingOrder) return

    const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1
    if (targetIndex < 0 || targetIndex >= modules.length) return

    const newModules = [...modules]
    const temp = newModules[currentIndex]
    newModules[currentIndex] = newModules[targetIndex]
    newModules[targetIndex] = temp

    // Optimistic update
    setModules(newModules.map((m, idx) => ({ ...m, order_index: idx + 1 })))
    setSavingOrder(true)
    setMoved('')

    try {
      await change('/api/modules/reorder', 'POST', { course_id: course?.id, module_ids: newModules.map((m) => m.id) })
      setMoved(`“${temp.title}” is now module ${targetIndex + 1} of ${modules.length}.`)
    } catch (error) {
      console.error('Module reorder error:', error)
      toast.error('The new order was not saved. Check your connection, then try again.')
      fetchCourseData() // rollback
    } finally {
      setSavingOrder(false)
    }
  }

  // ── LESSONS ──────────────────────────────────────────────────────

  const draftKey = `sabitek-lesson-draft-${params.slug}-${editingLesson?.id ?? 'new'}`

  /** The editor kept a draft. One that is the same as the saved lesson is not a draft. */
  const onDraft = (html: string, kept: boolean) => {
    if (kept && html === savedForm.content) dropDraft(draftKey)
    setOnDevice(kept)
  }
  const dropDraft = (key: string) => {
    try {
      window.localStorage.removeItem(key)
    } catch {
      // No storage, so no draft.
    }
  }

  /** Puts a lesson in the place of the version that was opened. Null: that version is not there any more. */
  const replaceLesson = async (id: string, lessonData: object, version: string | null): Promise<Lesson | null> => {
    unanswered.current.push(lessonData)
    const save = supabase
      .from('lessons')
      .update({ ...lessonData, updated_at: new Date().toISOString() })
      .eq('id', id)
    const { data: saved, error } = await inTime((version === null ? save.is('updated_at', null) : save.eq('updated_at', version)).select('*'))
    if (error) throw error
    unanswered.current.pop()
    return saved[0] ?? null
  }
  const readLesson = async (id: string): Promise<Lesson | null> => {
    const { data, error } = await inTime(supabase.from('lessons').select('*').eq('id', id).maybeSingle())
    if (error) throw error
    return data
  }

  // `over`: the version the instructor has been told about and chose to replace.
  const saveLesson = async (over?: string | null): Promise<boolean> => {
    if (!course || open.at !== 'lesson' || lessonState === 'saving' || uploading) return false
    const form = lessonForm
    if (!form.title.trim()) {
      setLessonProblem('Give the lesson a title.')
      pointAt('title')
      return false
    }

    const visited = visit.current
    const here = () => visited === visit.current
    setLessonProblem(null)
    setLessonState('saving')
    try {
      // Auto-assign module: if user didn't choose, put in first module (or create "Main Content" if none exist).
      // A lesson that is in no module stays where it is until somebody moves it.
      let moduleIdToUse = form.module_id || editingLesson?.module_id || null

      if (!moduleIdToUse && !editingLesson && modules.length > 0) {
        moduleIdToUse = modules[0].id
      }

      // If still no module, create a default one
      if (!moduleIdToUse && !editingLesson) {
        const created: Module = await change(`/api/courses/${course.id}/modules`, 'POST', { title: 'Main Content' })
        moduleIdToUse = created.id
        // Known from now on: a second try does not make a second one.
        setModules((all) => [...all, { ...created, lesson_count: 0 }])
      }

      const lessonData = {
        course_id: course.id,
        module_id: moduleIdToUse,
        title: form.title,
        // Keep the address a lesson already has unless its title changed, and
        // never reuse another lesson's address in this course: the lesson page
        // finds lessons by address and would open the wrong one.
        slug:
          editingLesson && editingLesson.title === form.title
            ? editingLesson.slug
            : uniqueSlug(
                generateSlug(form.title),
                lessons.filter((l) => l.id !== editingLesson?.id).map((l) => l.slug)
              ),
        content: form.content,
        content_type: form.content_type,
        youtube_url: form.youtube_url || null,
        pdf_url: form.pdf_url || null,
        powerpoint_url: form.powerpoint_url || null,
        duration_minutes: form.duration_minutes || null,
      }

      let row: Lesson | null
      // A new lesson that was sent before and got no answer may be in the course by now.
      const sentBefore = !editingLesson && unanswered.current.length > 0 ? await readLesson(newLessonId.current) : null
      const existing = editingLesson ?? sentBefore

      if (existing) {
        // Saved only over the version that was opened. Another tab may have
        // saved the same lesson since, and that work is not to be lost silently.
        // (The order is not sent: it may have been changed since as well.)
        row = await replaceLesson(existing.id, lessonData, over !== undefined ? over : existing.updated_at ?? null)
        if (!row) {
          const now = await readLesson(existing.id)
          // The same in every part: it is this save, and word of it was lost.
          if (now && isSaved(now, lessonData)) row = now
          // An earlier save of this page whose answer never came, with more typed since.
          else if (now && unanswered.current.some((sent) => isSaved(now, sent))) row = await replaceLesson(existing.id, lessonData, now.updated_at ?? null)
          if (!row) {
            if (here()) noteConflict(now, form)
            return false
          }
        }

        // A lesson moved into a module that ends in a quiz goes in front of the quiz.
        if (!isModuleQuiz(existing)) {
          const behind = quizOrderAfterNewLesson(
            lessons.filter((l) => l.id !== existing.id),
            moduleIdToUse,
            lessons.find((l) => l.id === existing.id)?.lesson_order ?? existing.lesson_order
          )
          if (behind) {
            await supabase.from('lessons').update({ lesson_order: behind.lesson_order }).eq('id', behind.id)
          }
        }

        // Edited content invalidates AI caches built from the old version
        authFetch('/api/ai/invalidate-lesson', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lessonId: existing.id }),
        }).catch(() => {})
      } else {
        // Highest order in the course plus 10. Counting lessons instead gave a
        // new lesson the same order as an existing one after a deletion, and
        // two lessons with one order can lock a learner out.
        const lesson_order = orderAfterAll(lessons)
        unanswered.current.push(lessonData)
        const { data, error } = await inTime(supabase.from('lessons').insert({ id: newLessonId.current, ...lessonData, lesson_order }).select('*').single())
        if (error) throw error
        unanswered.current.pop()
        row = data as Lesson

        // The module's quiz stays last: move it behind the lesson just added.
        const behind = quizOrderAfterNewLesson(lessons, moduleIdToUse, lesson_order)
        if (behind) {
          await supabase.from('lessons').update({ lesson_order: behind.lesson_order }).eq('id', behind.id)
        }
      }

      unanswered.current = []
      dropVersion(row.id, form)
      dropDraft(draftKey)
      if (here()) {
        // What was typed while it was being saved stays, and is not saved yet.
        const module_id = row.module_id || ''
        setOpen({ at: 'lesson', lesson: row })
        setSavedForm({ ...form, module_id })
        setLessonForm((typed) => (typed.module_id === form.module_id ? { ...typed, module_id } : typed))
        setLessonState('saved')
        setOnDevice(false)
        setConflict(null)
        setOthers(keptVersions<LessonForm>(row.id))
      }
      fetchCourseData()
      return true
    } catch (error) {
      console.error('Error saving lesson:', error)
      if (here()) setLessonState('failed')
      return false
    }
  }

  /**
   * Nothing was saved: the lesson is not the one that was opened. What is typed
   * stays in the form, and is kept on this device as well, in case the tab is
   * closed: the other tab writes its drafts to the same place.
   */
  const noteConflict = (now: Lesson | null, mine: LessonForm) => {
    setLessonState('untouched')
    if (editingLesson) keepVersion(editingLesson.id, mine)
    setConflict({ now, form: now && formOfLesson(now), noRoom: false })
  }

  // What happened is said at the top of the lesson, and the button is at the foot of the window.
  useEffect(() => {
    if (!conflict) return
    const look = setTimeout(() => pane.current?.scrollIntoView?.({ block: 'start' }), 50)
    return () => clearTimeout(look)
  }, [conflict])

  const saveAfterConflict = async () => {
    if (!conflict || !editingLesson) return
    if (!conflict.now || !conflict.form) {
      // Deleted elsewhere: the same text, as a lesson of its own.
      newLessonId.current = unguessableName()
      unanswered.current = []
      setConflict(null)
      setSavedForm(EMPTY_LESSON)
      setOpen({ at: 'lesson', lesson: null })
      setSaveAsNew(true)
      return
    }
    // The version that goes is kept first. Without room for it, the person is told before it is replaced.
    if (!keepVersion(editingLesson.id, conflict.form) && !conflict.noRoom) {
      setConflict({ ...conflict, noRoom: true })
      return
    }
    await saveLesson(conflict.now.updated_at ?? null)
  }
  useEffect(() => {
    if (!saveAsNew) return
    setSaveAsNew(false)
    saveLesson()
  }, [saveAsNew])

  const takeForm = (form: LessonForm) => {
    setLessonForm(form)
    setLessonState('untouched')
    setOnDevice(false)
    setPage((n) => n + 1)
  }
  /** The version on the screen goes, so it is kept. Without room for it, nothing happens unasked. */
  const swapFor = (go: () => void) => {
    if (!editingLesson) return
    if (sameForm(lessonForm, EMPTY_LESSON) || keepVersion(editingLesson.id, lessonForm)) return go()
    showModal('There is no room to keep your version', 'This device cannot hold both. If you go on, the version on the screen is gone.', [
      { label: 'Keep mine on the screen', onClick: closeModal, main: true },
      {
        label: 'Go on without it',
        onClick: () => {
          closeModal()
          go()
        },
      },
    ])
  }
  const takeOther = () =>
    swapFor(() => {
      const now = conflict?.now
      if (!now) return
      dropDraft(draftKey)
      dropVersion(now.id, formOfLesson(now))
      setOpen({ at: 'lesson', lesson: now })
      setSavedForm(formOfLesson(now))
      takeForm(formOfLesson(now))
      setConflict(null)
      setOthers(keptVersions<LessonForm>(now.id))
      fetchCourseData()
    })
  const bringBack = (version: LessonForm) =>
    swapFor(() => {
      dropDraft(draftKey)
      dropVersion(editingLesson!.id, version)
      takeForm(version)
      setOthers(keptVersions<LessonForm>(editingLesson!.id))
    })
  const forgetVersion = (version: LessonForm) =>
    showModal('Delete the other version?', 'It is only kept on this device. This cannot be undone.', [
      { label: 'Keep it', onClick: closeModal },
      {
        label: 'Delete it',
        main: true,
        onClick: () => {
          closeModal()
          dropVersion(editingLesson!.id, version)
          setOthers(keptVersions<LessonForm>(editingLesson!.id))
        },
      },
    ])

  // A module quiz is a quiz-only lesson at the end of the module. It reuses
  // the quiz editor, grading and unlock rules that lesson quizzes already have.
  const openModuleQuiz = async (module: Module) => {
    if (!course) return

    const existing = findModuleQuiz(lessons, module.id)
    if (existing) {
      router.push(`/instructor/lessons/${existing.id}/quiz`)
      return
    }

    setAddingQuizTo(module.id)
    try {
      const title = moduleQuizTitle(module.title)
      const { data, error } = await supabase
        .from('lessons')
        .insert({
          course_id: course.id,
          module_id: module.id,
          title,
          slug: uniqueSlug(
            generateSlug(title),
            lessons.map((l) => l.slug)
          ),
          content: '',
          content_type: MODULE_QUIZ_TYPE,
          lesson_order: orderAfterAll(lessons),
        })
        .select('id')
        .single()

      if (error || !data) throw error ?? new Error('No quiz was added')

      router.push(`/instructor/lessons/${data.id}/quiz`)
    } catch (error) {
      console.error('Error creating module quiz:', error)
      toast.error('The quiz was not added. Check your connection, then try again.')
      // It may be there all the same, when only the answer was lost: then it is in the outline.
      fetchCourseData()
    } finally {
      setAddingQuizTo(null)
    }
  }

  const deleteLesson = (lesson: Lesson) => {
    const quiz = isModuleQuiz(lesson)
    showModal(`Delete “${lesson.title}”?`, quiz ? 'Its questions go with it. This cannot be undone.' : 'Its text and its quiz go with it. This cannot be undone.', [
      { label: 'Keep it', onClick: closeModal },
      {
        label: quiz ? 'Delete the quiz' : 'Delete the lesson',
        main: true,
        onClick: async () => {
          closeModal()
          try {
            const { data: deleted, error } = await supabase.from('lessons').delete().eq('id', lesson.id).select('id')
            if (error || !deleted || deleted.length === 0) {
              throw error ?? new Error('The lesson was not deleted')
            }
            dropDraft(`sabitek-lesson-draft-${params.slug}-${lesson.id}`)
            toast.success(quiz ? 'The quiz is deleted.' : 'The lesson is deleted.')
            show({ at: 'overview' })
            fetchCourseData()
          } catch (error) {
            console.error('Error deleting lesson:', error)
            showModal('It was not deleted', 'Check your connection, then try again.')
          }
        },
      },
    ])
  }

  const moveLesson = async (lessonId: string, direction: 'up' | 'down') => {
    if (savingOrder) return
    const currentIndex = sequence.findIndex((l) => l.id === lessonId)
    if (currentIndex === -1) return

    const moving = sequence[currentIndex]
    // Within its own module: to another module it goes with "Module and time".
    const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1
    const neighbour = sequence[targetIndex]
    if (!neighbour || (moving.module_id || null) !== (neighbour.module_id || null)) return

    // A module quiz stays at the end of its module, so it never swaps places
    // with a lesson of the same module.
    if (isModuleQuiz(moving) || isModuleQuiz(neighbour)) {
      toast.warning('A module quiz stays at the end of its module.')
      return
    }

    const newLessons = [...sequence]
    newLessons[currentIndex] = neighbour
    newLessons[targetIndex] = moving

    const updatedLessons = newLessons.map((lesson, idx) => ({
      ...lesson,
      lesson_order: (idx + 1) * 10,
    }))

    setLessons(updatedLessons)
    setSavingOrder(true)
    setMoved('')

    try {
      const updates = updatedLessons.map((lesson) =>
        supabase.from('lessons').update({ lesson_order: lesson.lesson_order }).eq('id', lesson.id)
      )
      const results = await inTime(Promise.all(updates))
      const wrong = results.find((r) => r.error)
      if (wrong) throw wrong.error
      setMoved(`“${moving.title}” is now lesson ${targetIndex + 1} of ${sequence.length}.`)
    } catch (error) {
      console.error('Error reordering lessons:', error)
      fetchCourseData()
      toast.error('The new order was not saved. Check your connection, then try again.')
    } finally {
      setSavingOrder(false)
    }
  }

  // ── PUBLISHING ───────────────────────────────────────────────────

  const confirmPublish = () => {
    if (!course) return
    showModal(
      `Publish “${course.title}”?`,
      course.institution_id
        ? 'It goes to your organisation’s Course Library. Learners see it when an admin adds it to their programme.'
        : 'Learners who are signed in will be able to find it in the course catalogue and start.',
      [
        { label: 'Not yet', onClick: closeModal },
        {
          label: 'Publish',
          main: true,
          onClick: () => {
            closeModal()
            publishCourse()
          },
        },
      ]
    )
  }

  const publishCourse = async () => {
    if (!course) return
    setPublishing(true)

    try {
      // As it is now: a lesson or the questions may have changed in another tab.
      const { data: lessonsNow, error: lessonsError } = await supabase
        .from('lessons')
        .select('id, title, content_type, lesson_order, module_id')
        .eq('course_id', course.id)
        .order('lesson_order')
      if (lessonsError) throw lessonsError
      const check = await readPublishCheck(buildLessonSequence(lessonsNow as Lesson[], modules))
      if (!check) throw new Error('The quizzes could not be read')
      if (!mayPublish(check)) {
        toast.warning(check.noLessons ? 'Not published yet. Add a lesson first.' : `Not published yet. “${check.emptyQuizzes[0].title}” needs questions.`)
        fetchCourseData()
        return
      }

      const { data: published, error } = await supabase
        .from('courses')
        .update({ status: 'published', published_at: new Date().toISOString() })
        .eq('id', course.id)
        .select('id')

      if (error) {
        const refusal = publishRefusal(error.message)
        if (!refusal) throw error
        toast.warning(refusal)
        fetchCourseData()
        return
      }
      if (published.length === 0) throw new Error('No course was published')

      setCourse({ ...course, status: 'published' })
      if (course.institution_id) {
        const next = 'An admin of your organisation still needs to add it to a programme. Learners will see it after that.'
        showModal('It is in the Course Library', `${next}\n\nTelling your admin...`)
        const told = await tellAdmins(course.id)
        setModal((open) => (open?.title === 'It is in the Course Library' ? { ...open, message: `${next}\n\n${told}` } : open))
      } else {
        toast.success('Your course is published. Learners can find it in the catalogue.')
      }
    } catch (error) {
      console.error('Error publishing course:', error)
      toast.error('We could not tell if the course was published. Check your connection, then look at the top of this page again.')
      // It may be saved all the same, when only the answer was lost: then the
      // admin is still to be told.
      const { data: now } = await supabase.from('courses').select('status').eq('id', course.id).maybeSingle()
      if (now?.status === 'published' && course.institution_id) toast.success(`It is published. ${await tellAdmins(course.id)}`)
      fetchCourseData()
    } finally {
      setPublishing(false)
    }
  }

  /** What became of telling the organisation's admins, in words for the instructor. */
  const tellAdmins = async (courseId: string): Promise<string> => {
    try {
      const res = await authFetch(`/api/instructor/courses/${courseId}/notify-published`, { method: 'POST' })
      const { notified } = await res.json()
      if (res.ok && notified > 0) {
        return notified === 1 ? 'We told your admin.' : `We told your ${notified} admins.`
      }
    } catch {
      // Said below: nobody is known to have been told.
    }
    return 'We could not tell your admin. Please tell them yourself.'
  }

  const confirmUnpublish = () => {
    if (!course) return
    showModal(`Unpublish “${course.title}”?`, 'It is hidden from learners until you publish it again.', [
      { label: 'Keep it published', onClick: closeModal },
      {
        label: 'Unpublish',
        main: true,
        onClick: () => {
          closeModal()
          unpublishCourse()
        },
      },
    ])
  }

  const unpublishCourse = async () => {
    if (!course) return

    try {
      const { error } = await supabase.from('courses').update({ status: 'draft' }).eq('id', course.id)
      if (error) throw error
      toast.success('The course is hidden from learners.')
      setCourse({ ...course, status: 'draft' })
    } catch (error) {
      console.error('Error unpublishing course:', error)
      toast.error('The course is still published. Check your connection, then try again.')
    }
  }

  // ── THE PAGE ─────────────────────────────────────────────────────

  if (loading || courseLoading) {
    return (
      <SabiPageLoader text="Opening your course..." />
    )
  }

  // A read that fails later leaves what is on screen where it is.
  if (!course) {
    return failed ? (
      <ConnectionProblem
        title="We could not open this course."
        onRetry={() => {
          setCourseLoading(true)
          fetchCourseData()
        }}
      />
    ) : (
      <SabiPageLoader text="Opening your course..." />
    )
  }

  const live = course.status === 'published'
  const status = live
    ? { colour: 'green' as const, word: 'Published' }
    : course.status === 'draft'
      ? { colour: 'amber' as const, word: 'Draft. Learners cannot see it yet.' }
      : { colour: 'gray' as const, word: 'Hidden from learners' }
  const missing = publishCheck?.emptyQuizzes.length ?? 0
  const stands = {
    empty: 'Add your first lesson',
    blocked: `${missing} ${missing === 1 ? 'quiz needs' : 'quizzes need'} questions`,
    ready: publishCheck ? 'Ready to publish' : 'Not published yet',
    published: 'Published',
  }[publicationState(course, lessons.length, publishCheck)]
  const home = open.at === 'overview' || open.at === 'details'
  const addLesson = (moduleId: string | null = null) => leaveFor(() => showLesson(null, moduleId))

  return (
    <div className="min-h-screen bg-gray-50">
      {failed && (
        <div role="alert" className="border-b border-gray-200 bg-white px-4 py-2 text-center text-base text-gray-700">
          This page may be out of date. We could not get the latest.{' '}
          <button type="button" onClick={fetchCourseData} className={`${plainLink} min-h-12 px-2`}>
            Try again
          </button>
        </div>
      )}
      {modal && <Dialog key={modal.title} title={modal.title} message={modal.message} actions={modal.actions} onClose={closeModal} />}

      <main className="mx-auto max-w-7xl px-4 pb-24 pt-4 sm:px-6 lg:px-8 lg:pt-6">
        {/* On a phone an open lesson has the page to itself. */}
        <header className={home ? '' : 'hidden lg:block'}>
          <Link href="/instructor" className={plainLink}>Back to courses</Link>
          <div className="mb-6 mt-1 flex flex-wrap items-center justify-between gap-x-10 gap-y-1">
            <div className="flex min-w-0 max-w-4xl flex-wrap items-baseline gap-x-6 gap-y-2 break-words">
              <Title as="h1" size="min-w-0 text-3xl sm:text-4xl">{course.title}</Title>
              <p className="flex items-center gap-2 text-base text-gray-600"><Dot colour={status.colour} />{status.word}</p>
            </div>
            <div className="flex flex-wrap gap-x-8">
              <a href={`/courses/${course.slug}?preview=1`} target="_blank" rel="noopener noreferrer" className={plainLink}>Preview</a>
              <Link href={`/instructor/courses/${course.slug}/analytics`} className={plainLink}>Reports</Link>
            </div>
          </div>
        </header>

        <div className="grid items-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)] lg:grid-rows-[auto_auto_1fr] lg:gap-x-8">
          {home && (
            <div key="state" className={`min-w-0 lg:col-start-2 ${open.at === 'details' ? 'hidden lg:block' : ''}`}>
              <Publication course={course} lessonCount={lessons.length} check={publishCheck} publishing={publishing} onAddLesson={() => addLesson()} onPublish={() => leaveFor(confirmPublish)} />
            </div>
          )}

          <Outline
            key="outline"
            className={`min-w-0 lg:sticky lg:top-20 lg:col-start-1 lg:row-span-3 lg:row-start-1 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto [scrollbar-width:thin] ${open.at === 'overview' ? '' : 'hidden lg:block'}`}
            modules={modules}
            lessons={sequence}
            needQuestions={new Set(publishCheck?.emptyQuizzes.map((quiz) => quiz.id))}
            at={{
              course: home,
              lessonId: editingLesson?.id,
              moduleId: open.at === 'module' ? open.module?.id : null,
              newIn: open.at === 'lesson' && !open.lesson ? lessonForm.module_id : null,
            }}
            state={stands}
            saving={savingOrder}
            moved={moved}
            addingQuizTo={addingQuizTo}
            onOverview={() => leaveFor(overview)}
            onLesson={(lesson) => { if (lesson.id !== editingLesson?.id) leaveFor(() => showLesson(lesson)) }}
            onAddLesson={addLesson}
            onModule={(module) => leaveFor(() => show({ at: 'module', module }))}
            onAddModule={() => leaveFor(() => show({ at: 'module', module: null }))}
            onAddQuiz={(module) => leaveFor(() => openModuleQuiz(module))}
            onMoveLesson={moveLesson}
            onMoveModule={moveModule}
          />

          <div key="pane" ref={pane} tabIndex={-1} role="region" aria-label={open.at === 'lesson' ? (editingLesson ? `Lesson: ${editingLesson.title}` : 'New lesson') : open.at === 'module' ? 'Module' : 'Course details'} className="min-w-0 scroll-mt-20 outline-none lg:col-start-2">
            {open.at !== 'overview' && (
              <button type="button" className={`${plainLink} mb-1 min-h-12 lg:hidden`} onClick={() => leaveFor(overview)}>Back to the course</button>
            )}
            {home && (
              <Details
                course={course}
                editing={open.at === 'details'}
                form={courseForm}
                change={(part) => {
                  setCourseForm((form) => ({ ...form, ...part }))
                  setCourseProblems({})
                }}
                problems={courseProblems}
                unsaved={unsavedCourse}
                saving={savingCourse}
                failed={courseFailed}
                uploading={uploading}
                onEdit={() => show({ at: 'details' })}
                onClose={() => leaveFor(overview)}
                onSave={saveCourse}
                onUploading={setUploading}
                onUnpublish={confirmUnpublish}
                onDelete={deleteCourse}
              />
            )}
            {open.at === 'module' && (
              <ModulePane
                module={open.module}
                form={moduleForm}
                change={(part) => {
                  setModuleForm((form) => ({ ...form, ...part }))
                  setModuleProblem(null)
                }}
                problem={moduleProblem}
                unsaved={unsavedModule}
                saving={savingModule}
                failed={moduleFailed}
                hasQuiz={!!open.module && !!findModuleQuiz(lessons, open.module.id)}
                addingQuiz={addingQuizTo !== null}
                onSave={saveModule}
                onAddLesson={() => addLesson(open.module!.id)}
                onQuiz={() => leaveFor(() => openModuleQuiz(open.module!))}
                onDelete={() => deleteModule(open.module!)}
              />
            )}
            {open.at === 'lesson' && (
              <LessonPane
                lesson={open.lesson}
                form={lessonForm}
                change={(part) => {
                  setLessonForm((form) => ({ ...form, ...part }))
                  if (part.title) setLessonProblem(null)
                }}
                page={page}
                modules={modules}
                live={live}
                first={lessons.length === 0}
                unsaved={unsavedLesson}
                state={lessonState}
                onDevice={onDevice}
                uploading={uploading}
                problem={lessonProblem}
                conflict={conflict}
                others={others}
                questions={!open.lesson || !questions ? undefined : questions.get(open.lesson.id) ?? null}
                draftKey={draftKey}
                onDraft={onDraft}
                onUploading={setUploading}
                onSave={() => (conflict ? saveAfterConflict() : saveLesson())}
                onUseOther={takeOther}
                onBringBack={bringBack}
                onForget={forgetVersion}
                onDelete={() => deleteLesson(open.lesson!)}
              />
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
