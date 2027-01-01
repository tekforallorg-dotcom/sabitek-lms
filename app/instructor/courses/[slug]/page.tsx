'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { plainLink, Title } from '@/adaptive/ui/parts'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { toast } from '@/components/ui/toast'
import { adopt, itemsWithDrafts, Refused, rehome, useWork, Work } from '@/components/course-builder/work'
import { thisDevice } from '@/components/course-builder/device'
import LessonPane from '@/components/course-builder/LessonPane'
import ModulePane from '@/components/course-builder/ModulePane'
import Outline, { rowId } from '@/components/course-builder/Outline'
import { Details, missingIn, Publication, publicationState } from '@/components/course-builder/Overview'
import { Dialog, Dot, type DialogAction } from '@/components/course-builder/parts'
import { callApi, coursePlace, lessonPlace, modulePlace } from '@/components/course-builder/places'
import {
  EMPTY_COURSE, EMPTY_LESSON, EMPTY_MODULE, formOfLesson,
  type Course, type CourseForm, type Lesson, type LessonForm, type Module, type ModuleForm,
} from '@/components/course-builder/types'
import { useUnsaved } from '@/components/course-builder/useUnsaved'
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
  uniqueSlug,
} from '@/lib/lessons/module-quiz'
import { checkPublish, mayPublish, publishRefusal, type PublishCheck } from '@/lib/lessons/publish-check'
import { supabase } from '@/lib/supabase'
import { generateSlug } from '@/lib/utils'

/** What is open beside the outline. */
type Open =
  | { at: 'overview'; work: null }
  | { at: 'details'; work: Work<CourseForm, Course> }
  | { at: 'lesson'; work: Work<LessonForm, Lesson> }
  | { at: 'module'; work: Work<ModuleForm, Module> }

const OVERVIEW: Open = { at: 'overview', work: null }
/** What each thing is called on this device. */
const NEW_LESSON = 'new-lesson', NEW_MODULE = 'new-module'
const lessonItem = (id: string) => `lesson-${id}`
const moduleItem = (id: string) => `module-${id}`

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

  const [open, setOpen] = useState<Open>(OVERVIEW)
  const { work } = open
  // What happens to the typed text, whatever is open: see work.ts.
  useWork<never, never>(work as never)
  /** Counts what was opened. */
  const [shown, setShown] = useState(0)
  const [, redraw] = useState(0)
  const pane = useRef<HTMLDivElement>(null)
  /** What was left while it was still being saved or a file was on its way: opened again, it is the same one. */
  const going = useRef(new Map<string, Work<LessonForm, Lesson>>())
  /** For what is called long after it was drawn. */
  const latest = useRef({ lessons, modules })
  useEffect(() => {
    latest.current = { lessons, modules }
  })

  const [savingOrder, setSavingOrder] = useState(false)
  const [moved, setMoved] = useState('')
  const [addingQuizTo, setAddingQuizTo] = useState<string | null>(null)

  const [modal, setModal] = useState<{ title: string; message: string; actions?: DialogAction[] } | null>(null)
  const showModal = (title: string, message: string, actions?: DialogAction[]) => setModal({ title, message, actions })
  const closeModal = () => setModal(null)

  const editingLesson = open.at === 'lesson' ? open.work.row : null

  useEffect(() => {
    if (!loading) {
      if (!user) {
        router.push('/auth/login')
      } else {
        fetchCourseData()
      }
    }
  }, [user, loading, params.slug, router])

  /** Two reads can pass each other on the way: only the last one asked for is shown. */
  const reads = useRef(0)
  const fetchCourseData = async () => {
    const turn = ++reads.current
    const late = () => turn !== reads.current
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

      if (late()) return
      setFailed(false)
      setCourse(courseData)
      setLessons(lessonsData)
      setModules(modulesAnswer.data.modules || [])
      // A draft of a lesson or module that was deleted elsewhere is offered as a new one.
      const there = new Set([...lessonsData.map((one) => lessonItem(one.id)), ...(modulesAnswer.data.modules || []).map((one) => moduleItem(one.id))])
      for (const [kind, newItem] of [['lesson-', NEW_LESSON], ['module-', NEW_MODULE]]) {
        rehome(thisDevice(), courseData.instructor_id, courseData.id, (item) => item.startsWith(kind) && !there.has(item), newItem)
      }
      readPublishCheck(lessonsData)
    } catch (error) {
      if (late()) return
      console.error('Error fetching course:', error)
      setFailed(true)
    } finally {
      if (!late()) setCourseLoading(false)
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
    return { check, counts }
  }

  /** In the order learners meet them. */
  const sequence = useMemo(() => buildLessonSequence(lessons, modules), [lessons, modules])

  /** What a learner would find empty, in course order. Null: the quizzes could not be read, so nothing is claimed. */
  const missing = useMemo(() => (publishCheck && questions ? missingIn(sequence, questions) : null), [publishCheck, questions, sequence])

  // Something is missing for publishing: back from the tab where it was put right, look again.
  const blocked = (missing?.length ?? 0) > 0 || !!publishCheck?.noLessons
  useEffect(() => {
    if (!blocked) return
    const back = () => {
      if (document.visibilityState === 'visible') fetchCourseData()
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [blocked])

  // ── WHAT IS OPEN ─────────────────────────────────────────────────

  const show = (next: Open) => {
    setShown((n) => n + 1)
    setOpen(next)
  }
  const showDetails = () => {
    if (!course || !user) return
    show({
      at: 'details',
      work: new Work({ device: thisDevice(), user: user.id, course: course.id, newItem: 'details', itemOf: () => 'details', place: coursePlace(user.id), row: course, start: EMPTY_COURSE }),
    })
  }
  const showModule = (module: Module | null) => {
    if (!course || !user) return
    show({
      at: 'module',
      work: new Work({ device: thisDevice(), user: user.id, course: course.id, newItem: NEW_MODULE, itemOf: moduleItem, place: modulePlace(course.id), row: module, start: EMPTY_MODULE }),
    })
  }
  const showLesson = (lesson: Lesson | null, moduleId: string | null = null) => {
    if (!course || !user) return
    const before = lesson && going.current.get(lesson.id)
    if (before?.busy) return show({ at: 'lesson', work: before })
    const device = thisDevice()
    const start = { ...EMPTY_LESSON, module_id: moduleId ?? modules[0]?.id ?? '' }
    takeOldDraft(course, lesson, lesson ? formOfLesson(lesson) : start)
    const next = new Work<LessonForm, Lesson>({
      device, user: user.id, course: course.id, newItem: NEW_LESSON, itemOf: lessonItem, row: lesson, start,
      place: lessonPlace(course, () => latest.current.modules, (made) => setModules((all) => (all.some((one) => one.id === made.id) ? all : [...all, made]))),
      known: (id) => {
        const there = latest.current.lessons.find((one) => one.id === id)
        return there ? formOfLesson(there) : null
      },
    })
    going.current.set(next.id, next)
    // A file can still arrive when the lesson was left: the outline then says where it is.
    next.subscribe(() => redraw((n) => n + 1))
    show({ at: 'lesson', work: next })
  }
  /** Before this page kept whole forms, the editor kept the text alone, under the address of the course. */
  const takeOldDraft = (ofCourse: Course, lesson: Lesson | null, form: LessonForm) => {
    const device = thisDevice()
    const key = `sabitek-lesson-draft-${ofCourse.slug}-${lesson?.id ?? 'new'}`
    try {
      const { html, ts } = JSON.parse(device.read(key) ?? '{}')
      if (typeof html !== 'string' || typeof ts !== 'number') return
      if (html === form.content || adopt(device, user!.id, ofCourse.id, lesson ? lessonItem(lesson.id) : NEW_LESSON, { ...form, content: html }, ts)) device.drop(key)
    } catch {
      // Not one of ours.
    }
  }
  const overview = () => {
    const back = open.at === 'overview' ? null : open.work.id
    show(OVERVIEW)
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

  const pointAt = (name: string) => pane.current?.querySelector?.<HTMLElement>(`[data-field="${name}"]`)?.focus()

  /** Saves what is open. True: all of it is in the course, and it can be left. */
  const save = async (): Promise<boolean> => {
    if (open.at === 'overview') return true
    const { at } = open
    const first = open.work.isNew
    const outcome = await open.work.save()
    if (open.work.fault) pointAt(open.work.fault.where)
    if (outcome === 'no') {
      // It may be there all the same, when only the answer was lost: then the outline shows it.
      if (open.work.state === 'failed') fetchCourseData()
      return false
    }
    if (at === 'details') toast.success('Course details saved.')
    if (at === 'module') toast.success(first ? 'Module added.' : 'Module saved.')
    fetchCourseData()
    return outcome === 'saved'
  }
  /** The details close when they are saved, unless there is more to save. */
  const saveDetails = async () => {
    const mine = open
    if (await save()) setOpen((now) => (now === mine ? OVERVIEW : now))
  }

  /** Goes on, unless something here is not in the course: then the person decides first. */
  const leaveFor = (go: () => void) => {
    if (open.at === 'overview' || !open.work.unsaved) return go()
    const { work } = open
    const leave = () => {
      closeModal()
      go()
    }
    if (work.uploads > 0) {
      showModal('A file is still uploading', 'If you leave now, it is added to your draft on this device when it arrives, as long as this tab stays open.', [
        { label: 'Leave', onClick: leave },
        { label: 'Wait for it', onClick: closeModal, main: true },
      ])
      return
    }
    work.flush()
    const name = open.at === 'details' ? '' : (work.form as { title: string }).title.trim()
    const what = name ? `“${name}”` : open.at === 'details' ? 'the course details' : `this ${open.at}`
    showModal(
      `Save ${what} first?`,
      work.onDevice ? 'Your changes are not in the course yet. If you leave, they stay on this device and are offered the next time you open it here.' : 'You have changes here that are not saved.',
      [
        { label: 'Keep editing', onClick: closeModal },
        { label: 'Leave without saving', onClick: leave },
        {
          label: 'Save and go on',
          main: true,
          onClick: async () => {
            closeModal()
            if (await save()) go()
            else if (work.state === 'saved') toast.info('Saved. You wrote more since, so this stays open.')
          },
        },
      ]
    )
  }
  useUnsaved(!!work?.unsaved, leaveFor)

  // What happened is said at the top of what is open, and the button is at the foot of the window.
  const conflict = work?.conflict
  useEffect(() => {
    if (!conflict) return
    const look = setTimeout(() => pane.current?.scrollIntoView?.({ block: 'start' }), 50)
    return () => clearTimeout(look)
  }, [conflict])

  // ── THE COURSE ───────────────────────────────────────────────────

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
            await callApi(`/api/modules/${module.id}`, 'DELETE')
            toast.success('The module is deleted.')
            if (open.at === 'module') open.work.discard()
            show(OVERVIEW)
            fetchCourseData()
          } catch (error) {
            console.error('Module delete error:', error)
            showModal('The module was not deleted', error instanceof Refused ? error.message : 'Check your connection, then try again.')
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
      await callApi('/api/modules/reorder', 'POST', { course_id: course?.id, module_ids: newModules.map((m) => m.id) })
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
      const add = (id?: string) =>
        supabase
          .from('lessons')
          .insert({
            ...(id ? { id } : {}),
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
      // It goes by the id of its module, so that a second press, a lost answer or
      // another tab finds the same one and makes no second quiz.
      let { data, error } = await inTime(add(module.id))
      if (error?.code === '23505') {
        const { data: there } = await inTime(supabase.from('lessons').select('id, module_id, content_type').eq('id', module.id).maybeSingle())
        // It was moved to another module since: this one gets one of its own.
        if (there && there.module_id === module.id && isModuleQuiz(there)) [data, error] = [there, null]
        else ({ data, error } = await inTime(add()))
      }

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
            if (open.at === 'lesson') open.work.discard()
            toast.success(quiz ? 'The quiz is deleted.' : 'The lesson is deleted.')
            show(OVERVIEW)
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
        .select('*')
        .eq('course_id', course.id)
        .order('lesson_order')
      if (lessonsError) throw lessonsError
      const inOrder = buildLessonSequence(lessonsNow as Lesson[], modules)
      const { check, counts } = await readPublishCheck(inOrder)
      if (!check || !counts) throw new Error('The quizzes could not be read')
      const [first] = missingIn(inOrder, counts)
      if (!mayPublish(check) || first) {
        setLessons(lessonsNow as Lesson[])
        toast.warning(check.noLessons ? 'Not published yet. Add a lesson first.' : `Not published yet. “${first?.lesson.title}” ${first?.says ?? 'needs questions'}.`)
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
  const stands = {
    empty: 'Add your first lesson',
    blocked: missing?.length === 1 ? '1 thing is missing' : `${missing?.length} things are missing`,
    ready: publishCheck ? 'Ready to publish' : 'Not published yet',
    published: 'Published',
  }[publicationState(course, lessons.length, missing)]
  const drafts = user ? itemsWithDrafts(thisDevice(), user.id, course.id) : new Set<string>()
  const home = open.at === 'overview' || open.at === 'details'
  const openLesson = (id: string) => leaveFor(() => showLesson(lessons.find((one) => one.id === id) ?? null))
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
              <Publication course={course} lessonCount={lessons.length} known={!!publishCheck} missing={missing ?? []} publishing={publishing} onAddLesson={() => addLesson()} onOpenLesson={openLesson} onPublish={() => leaveFor(confirmPublish)} />
            </div>
          )}

          <Outline
            key="outline"
            className={`min-w-0 lg:sticky lg:top-20 lg:col-start-1 lg:row-span-3 lg:row-start-1 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto [scrollbar-width:thin] ${open.at === 'overview' ? '' : 'hidden lg:block'}`}
            modules={modules}
            lessons={sequence}
            missing={new Map(missing?.map((one) => [one.lesson.id, one.short]))}
            drafts={new Set(lessons.filter((one) => drafts.has(lessonItem(one.id))).map((one) => one.id))}
            unfinished={drafts.has(NEW_LESSON)}
            at={{
              course: home,
              lessonId: editingLesson?.id,
              moduleId: open.at === 'module' ? open.work.row?.id : null,
              newIn: open.at === 'lesson' && !open.work.row ? open.work.form.module_id : null,
            }}
            state={stands}
            saving={savingOrder}
            moved={moved}
            addingQuizTo={addingQuizTo}
            onOverview={() => leaveFor(overview)}
            onLesson={(lesson) => { if (lesson.id !== editingLesson?.id) leaveFor(() => showLesson(lesson)) }}
            onAddLesson={addLesson}
            onModule={(module) => leaveFor(() => showModule(module))}
            onAddModule={() => leaveFor(() => showModule(null))}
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
                size={{ modules: modules.length, lessons: lessons.length }}
                work={open.at === 'details' ? open.work : null}
                onEdit={showDetails}
                onClose={() => leaveFor(overview)}
                onSave={saveDetails}
                onUnpublish={confirmUnpublish}
                onDelete={deleteCourse}
              />
            )}
            {open.at === 'module' && (
              <ModulePane
                key={shown}
                work={open.work}
                live={live}
                hasQuiz={!!open.work.row && !!findModuleQuiz(lessons, open.work.id)}
                addingQuiz={addingQuizTo !== null}
                onSave={save}
                onAddLesson={(module) => addLesson(module.id)}
                onQuiz={(module) => leaveFor(() => openModuleQuiz(module))}
                onDelete={deleteModule}
              />
            )}
            {open.at === 'lesson' && (
              // Nothing of one lesson is used for the next: its editor holds its own text.
              <LessonPane
                key={shown}
                work={open.work}
                modules={modules}
                live={live}
                first={lessons.length === 0}
                questions={!open.work.row || !questions ? undefined : questions.get(open.work.id) ?? null}
                onSave={save}
                onDelete={deleteLesson}
              />
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
