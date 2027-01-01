'use client'
import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { supabase } from '@/lib/supabase'
import { authFetch } from '@/lib/auth-fetch'
import { QUIZ_CHANGED } from '@/lib/api-refusals'
import { askServer, inTime, whatToDo, worthTryingAgain } from '@/lib/lessons/ask'
import { keepQuizDraft, openNotesDrafts, quizDraft, type NotesDrafts } from '@/lib/lessons/drafts'
import { signInPath } from '@/lib/post-auth-redirect'
import { bothNotes, saveNote, type SavedNote } from '@/lib/lessons/notes'
import { createSubmissions } from '@/lib/quizzes/submission'
import { useAuthContext } from '@/components/providers/auth-provider'
import LessonSummary from '@/components/ai/lesson-summary'
import LessonQA from '@/components/ai/lesson-qa'
import { Lock } from 'lucide-react'
import LessonReader from '@/components/viewer/LessonReader'
import LessonMedia from '@/components/viewer/LessonMedia'
import LessonQuestions from '@/components/lessons/LessonQuestions'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { toast } from '@/components/ui/toast'
import { buildLessonSequence, computeLockMap, type LockInfo } from '@/lib/lesson-gating'
import { isModuleQuiz } from '@/lib/lessons/module-quiz'
import {
  Save,
  BookOpen,
  Clock,
  CheckCircle,
  PlayCircle,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  FileText,
  MessageSquare,
  MessageCircleQuestion,
  Award,
  X,
  AlertCircle,
  AlertTriangle,
  Layers,
  ListChecks,
} from 'lucide-react'

interface Lesson {
  id: string
  title: string
  slug: string
  content: string
  content_type: 'text' | 'video' | 'pdf' | 'powerpoint' | 'youtube' | 'quiz'
  youtube_url?: string
  pdf_url?: string
  powerpoint_url?: string
  video_url?: string
  lesson_order: number
  duration_minutes?: number
  course_id: string
  module_id?: string | null
}

interface Module {
  id: string
  course_id: string
  title: string
  description: string | null
  order_index: number
}

interface Course {
  id: string
  title: string
  instructor_id: string
  instructor?: {
    full_name: string
  }
}

interface Quiz {
  id: string
  title: string
  description?: string
  lesson_id: string
  questions: Array<{
    id: string
    question: string
    options: string[]
    // correct_answer/explanation stay server-side; passing returns them
    correct_answer?: number
    explanation?: string
  }>
  pass_percentage: number
  time_limit?: number
  /** Which questions and options these are. Goes back with the answers. */
  version: string
  created_by: string
}

const CHANGED = 'Your teacher has changed this quiz. Please choose your answers again.'
const SENT = 'Your answers are still here, but we did not get your result.'

/** The session, renewed if it has run out. Throws when that could not be done: it is not the same as signed out. */
async function accessToken(): Promise<string | null> {
  const { data, error } = await supabase.auth.getSession()
  if (!data.session && error?.name === 'AuthRetryableFetchError') throw error
  return data.session?.access_token ?? null
}

interface ModalProps {
  isOpen: boolean
  onClose: () => void
  title: string
  message: string
  type?: 'info' | 'success' | 'error' | 'warning'
  actions?: Array<{
    label: string
    onClick: () => void
    variant?: 'primary' | 'secondary'
  }>
}

function Modal({ isOpen, onClose, title, message, type = 'info', actions }: ModalProps) {
  if (!isOpen) return null

  const iconMap = {
    info: <AlertCircle className="w-6 h-6 text-blue-500" />,
    success: <CheckCircle className="w-6 h-6 text-green-500" />,
    error: <X className="w-6 h-6 text-red-500" />,
    warning: <AlertTriangle className="w-6 h-6 text-amber-500" />,
  }

  const bgMap = {
    info: 'bg-blue-600',
    success: 'bg-green-600',
    error: 'bg-red-600',
    warning: 'bg-amber-600',
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative bg-white rounded-xl border border-gray-200 max-w-md w-full overflow-hidden animate-in fade-in slide-in-from-bottom-4 duration-300">
        <div className={`${bgMap[type]} p-4`}>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-white/20 rounded-xl flex items-center justify-center">
              {iconMap[type]}
            </div>
            <h3 className="text-lg font-medium tracking-tight text-white">{title}</h3>
          </div>
        </div>
        <div className="p-5">
          <p className="text-gray-600 text-sm whitespace-pre-line">{message}</p>
        </div>
        <div className="px-5 pb-5 flex gap-3 justify-end">
          {actions ? (
            actions.map((action, i) => (
              <Button
                key={i}
                onClick={action.onClick}
                variant={action.variant === 'secondary' ? 'outline' : 'default'}
                className={
                  action.variant === 'primary'
                    ? 'bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all'
                    : 'bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm'
                }
                size="sm"
              >
                {action.label}
              </Button>
            ))
          ) : (
            <Button
              onClick={onClose}
              className="bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all"
              size="sm"
            >
              OK
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

export default function LessonViewerPage() {
  const params = useParams()
  const router = useRouter()
  const { user, loading: authLoading } = useAuthContext()
  const [lesson, setLesson] = useState<Lesson | null>(null)
  const [course, setCourse] = useState<Course | null>(null)
  const [lessons, setLessons] = useState<Lesson[]>([])
  const [modules, setModules] = useState<Module[]>([])
  const [completedLessonIds, setCompletedLessonIds] = useState<Set<string>>(new Set())
  const [expandedModules, setExpandedModules] = useState<Set<string>>(new Set())
  const [isCompleted, setIsCompleted] = useState(false)
  const [loading, setLoading] = useState(true)
  // The lesson could not be fetched: what to do about it, in words.
  const [loadProblem, setLoadProblem] = useState<string | null>(null)
  const [enrollmentStatus, setEnrollmentStatus] = useState(false)
  // Program sequencing: set when this course is still locked behind an
  // earlier course in the learner's program (deep-link guard).
  const [programLock, setProgramLock] = useState<{ title: string; slug: string } | null>(null)
  const [showMobileSidebar, setShowMobileSidebar] = useState(false)
  // Workspace tabs under the player: notes, AI summary, Q&A, practice quiz
  const [activeTab, setActiveTab] = useState<'notes' | 'summary' | 'qa' | 'instructor'>('notes')
  // Sequential gating: which lessons are locked and why
  const [lockMap, setLockMap] = useState<Map<string, LockInfo>>(new Map())
  // Inputs for gating that survive re-renders, so locks release live
  // when a lesson is completed or a quiz is passed (no reload needed).
  const [gatingBase, setGatingBase] = useState<{
    quizIds: string[]
    passedIds: string[]
    instructor: boolean
  } | null>(null)

  // Recompute locks whenever completion or quiz-pass state changes.
  useEffect(() => {
    if (!gatingBase) return
    if (gatingBase.instructor) {
      setLockMap(new Map())
      return
    }
    const sequence = buildLessonSequence(lessons, modules)
    setLockMap(
      computeLockMap(
        sequence,
        completedLessonIds,
        new Set(gatingBase.quizIds),
        new Set(gatingBase.passedIds)
      )
    )
  }, [gatingBase, lessons, modules, completedLessonIds])

  // Notes state
  const [notesContent, setNotesContent] = useState('')
  const [savingNotes, setSavingNotes] = useState(false)
  const [notesSaved, setNotesSaved] = useState(false)
  // The note was changed in another window too, and both texts were kept.
  const [notesMerged, setNotesMerged] = useState(false)
  // The note as this page last read or saved it, to notice a change made elsewhere.
  const savedNote = useRef<SavedNote | null>(null)
  // What is in the notes box and not saved yet. A refresh must not replace it.
  const unsavedNotes = useRef<string | null>(null)
  // Where this tab keeps them meanwhile, for the lesson on screen.
  const notesDrafts = useRef<NotesDrafts | null>(null)
  // The box was filled from this computer: typed before, never saved.
  const [notesKept, setNotesKept] = useState(false)

  // Quiz state
  const [quiz, setQuiz] = useState<Quiz | null>(null)
  const [showQuiz, setShowQuiz] = useState(false)
  const [quizAttempts, setQuizAttempts] = useState(0)
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>({})
  const [quizSubmitted, setQuizSubmitted] = useState(false)
  const [quizResults, setQuizResults] = useState<{
    score: number
    passed: boolean
    correctAnswers: number
    totalQuestions: number
    results?: Array<{
      question_id: string
      selected_answer: number
      is_correct: boolean
      // Only once the quiz is passed.
      correct_answer?: number
      explanation?: string | null
    }>
  } | null>(null)

  // The ref locks the button at once; the state is only drawn a moment later,
  // which is long enough for a second tap.
  const sending = useRef(false)
  const [submitting, setSubmitting] = useState(false)
  const [quizMessage, setQuizMessage] = useState<{ text: string; retry: boolean } | null>(null)
  const submissions = useRef(createSubmissions())

  // Whose lesson is on screen, and whose is on its way.
  const shownFor = useRef<string | null>(null)
  const askingFor = useRef<string | null>(null)
  // Counts what the pupil has saved from this page. See fetchLessonData.
  const saves = useRef(0)
  // The quiz on screen as it is now, for an answer that was asked for earlier.
  const quizOnScreen = useRef({ version: '', chosen: false, marked: false })
  useEffect(() => {
    quizOnScreen.current = {
      version: quiz?.version ?? '',
      chosen: Object.keys(selectedAnswers).length > 0,
      marked: quizSubmitted,
    }
  }, [quiz, selectedAnswers, quizSubmitted])

  const [modal, setModal] = useState<{
    isOpen: boolean
    title: string
    message: string
    type: 'info' | 'success' | 'error' | 'warning'
    actions?: ModalProps['actions']
  }>({
    isOpen: false,
    title: '',
    message: '',
    type: 'info',
  })

  const showModal = (
    title: string,
    message: string,
    type: 'info' | 'success' | 'error' | 'warning' = 'info',
    actions?: ModalProps['actions']
  ) => {
    setModal({ isOpen: true, title, message, type, actions })
  }

  const closeModal = () => {
    setModal((prev) => ({ ...prev, isOpen: false }))
  }

  useEffect(() => {
    if (!authLoading && !user) {
      router.push('/auth/login')
    }
  }, [authLoading, user, router])

  useEffect(() => {
    if (user && !authLoading) {
      fetchLessonData()
    }
  }, [user, authLoading, params.slug, params.lessonSlug])

  const fetchLessonData = async () => {
    if (!user) return

    // The sign-in announces itself several times while a page opens, and again
    // whenever the tab is looked at. One request at a time is enough, and when
    // this pupil already has this lesson on screen it is brought up to date
    // behind what they are doing: nothing is blanked, nothing typed is lost,
    // and a refresh that fails changes nothing.
    const wanted = `${user.id}/${params.slug}/${params.lessonSlug}`
    if (askingFor.current === wanted) return
    askingFor.current = wanted
    const quiet = shownFor.current === wanted
    const savesBefore = saves.current
    let leaving = false
    const leaveFor = (path: string) => {
      leaving = true
      router.push(path)
    }

    try {
      if (!quiet) {
        shownFor.current = null
        unsavedNotes.current = null
        submissions.current.finished()
        setNotesMerged(false)
        setLoading(true)
        setLoadProblem(null)
        setProgramLock(null)
        setShowQuiz(false)
        setSelectedAnswers({})
        setQuizSubmitted(false)
        setQuizResults(null)
        setQuizMessage(null)
      }

      // Single consolidated loader: token-verified, service-role, all
      // queries parallel server-side. Replaces the old 5-stage waterfall
      // (course -> [enrollment, lessons, modules, progress] -> [notes,
      // attempts, session] -> access -> quiz). Client-side state/gating
      // logic below is unchanged - it is just fed from one payload.
      const lessonPath = `/courses/${params.slug}/lessons/${params.lessonSlug}`
      const reply = await askServer(
        `/api/learner/lesson-data?courseSlug=${encodeURIComponent(String(params.slug))}&lessonSlug=${encodeURIComponent(String(params.lessonSlug))}`,
        {},
        accessToken
      )
      // Another lesson, or another pupil, was opened meanwhile.
      if (askingFor.current !== wanted) return

      if (reply.status !== 200) {
        if (worthTryingAgain(reply)) {
          if (!quiet) setLoadProblem(whatToDo(reply))
        } else if (reply.status === 401) {
          if (!quiet) leaveFor(signInPath(lessonPath))
        } else if (reply.body.code === 'lesson_not_found') {
          leaveFor(`/courses/${params.slug}`)
        } else {
          leaveFor('/courses')
        }
        return
      }

      // Something was saved after this was asked for, so it is already out of date.
      if (quiet && saves.current !== savesBefore) return

      const data = reply.body.data || reply.body
      const openedId = data.lessons?.find((l: { slug: string }) => l.slug === params.lessonSlug)?.id
      const drafts = !quiet && openedId ? await openNotesDrafts(user.id, openedId) : null
      if (askingFor.current !== wanted) return

      const courseData = data.course
      setCourse(courseData)

      const isInstructor = data.isInstructor

      setEnrollmentStatus(!!data.enrollment)

      const mappedLessons: Lesson[] = (data.lessons || []).map((l: any) => ({
        id: l.id,
        title: l.title,
        slug: l.slug,
        content: l.content || '',
        content_type: l.content_type || 'text',
        youtube_url: l.youtube_url,
        pdf_url: l.pdf_url,
        powerpoint_url: l.powerpoint_url,
        video_url: l.video_url,
        lesson_order: l.lesson_order,
        duration_minutes: l.duration_minutes,
        course_id: l.course_id,
        module_id: l.module_id,
      }))

      const modulesData: Module[] = data.modules || []
      setModules(modulesData)

      // Keep the list in the order learners move through the course (module
      // order first, then lesson order), the same order the locks use.
      // Previous, Next and the lesson number all read this list. The API sorts
      // by lesson_order alone, and a module quiz has the highest lesson_order
      // in the course, so in that order "Next" after a module's last lesson
      // skipped its quiz and pointed at a locked lesson.
      setLessons(buildLessonSequence(mappedLessons, modulesData))

      const currentLesson = mappedLessons.find((l) => l.slug === params.lessonSlug)
      if (!currentLesson) {
        console.error('Lesson not found')
        leaveFor(`/courses/${params.slug}`)
        return
      }
      setLesson(currentLesson)

      // Expand the module containing the current lesson by default
      if (quiet) {
        // Left as the pupil has it.
      } else if (currentLesson.module_id) {
        setExpandedModules(new Set([currentLesson.module_id]))
      } else if (modulesData.length > 0) {
        setExpandedModules(new Set([modulesData[0].id]))
      }

      const completedSet = new Set<string>(data.completedLessonIds || [])
      setCompletedLessonIds(completedSet)
      setIsCompleted(completedSet.has(currentLesson.id))

      // Program sequencing: block deep-links into a course that is still
      // locked behind an earlier course in the learner's program. Render a
      // friendly locked card instead of the player or a raw DB error.
      if (!isInstructor && data.programLock) {
        setProgramLock({
          title: data.programLock.title || '',
          slug: data.programLock.slug || '',
        })
        return
      }
      setProgramLock(null)

      // Notes for the current lesson (normalized server-side).
      const saved = data.notes?.content ?? ''
      if (!quiet) {
        savedNote.current = data.notes ?? null
        notesDrafts.current = drafts
        const kept = drafts?.found
        if (!kept || kept.text.trim() === saved.trim()) {
          // Saved after all: only word of it was lost.
          drafts?.keep(null)
        } else {
          // Typed here and never saved, and the note may have been changed elsewhere since.
          unsavedNotes.current = bothNotes(kept.seen?.content ?? '', saved, kept.text)
          setNotesMerged(unsavedNotes.current !== kept.text)
        }
        setNotesKept(unsavedNotes.current !== null)
        setNotesContent(unsavedNotes.current ?? saved)
      } else if (unsavedNotes.current === null) {
        // (What is still being written stays, with the version it was begun on.)
        savedNote.current = data.notes ?? null
        setNotesContent(saved)
      }

      // Sanitized quiz - correct answers never reach the browser (grading
      // happens in /api/quizzes/grade).
      const serverQuiz: Quiz | null = data.quiz || null
      const serverQuizLessonIds: string[] = data.quizLessonIds || []

      // Sequential gating: lesson N+1 unlocks once lesson N is complete
      // and its quiz (if any) is passed. Instructors bypass.
      const attemptRows: Array<{ lesson_id: string; passed: boolean }> = data.attempts || []
      const quizLessonIds = new Set(serverQuizLessonIds)
      const passedQuizIds = new Set(
        attemptRows.filter((a) => a.passed).map((a) => a.lesson_id)
      )
      const sequence = buildLessonSequence(mappedLessons, modulesData)
      const computedLockMap = isInstructor
        ? new Map<string, LockInfo>()
        : computeLockMap(sequence, completedSet, quizLessonIds, passedQuizIds)
      setLockMap(computedLockMap)
      setGatingBase({
        quizIds: [...quizLessonIds],
        passedIds: [...passedQuizIds],
        instructor: isInstructor,
      })

      // Deep-link guard: bounce off a locked lesson.
      if (computedLockMap.get(currentLesson.id)?.locked) {
        toast.warning('That lesson is locked. Complete the previous lesson (and pass its quiz) first.')
        leaveFor(`/courses/${params.slug}`)
        return
      }

      showQuizFrom(serverQuiz, user.id, currentLesson.id, quiet)
      if (serverQuiz) setQuizAttempts(attemptRows.filter((a) => a.lesson_id === currentLesson.id).length)
      shownFor.current = wanted
    } catch (error) {
      console.error('Error fetching lesson data:', error)
      if (!quiet && askingFor.current === wanted) setLoadProblem(whatToDo({ status: 0, body: null }))
    } finally {
      if (askingFor.current === wanted) {
        askingFor.current = null
        // On the way to another page the loader stays, instead of half a lesson.
        if (!leaving) setLoading(false)
      }
    }
  }

  /** The quiz as the teacher has it now, with what this pupil had chosen if that still means the same. */
  const showQuizFrom = (now: Quiz | null, userId: string, lessonId: string, quiet: boolean) => {
    const clear = (why?: string) => {
      keepQuizDraft(userId, lessonId, null)
      submissions.current.finished()
      setSelectedAnswers({})
      setQuizMessage(why ? { text: why, retry: false } : null)
    }

    if (quiet) {
      const { version, chosen, marked } = quizOnScreen.current
      // On its way to be marked: the server says if it has changed. Marked: the
      // result belongs to the questions it was given for.
      if (sending.current || (now && marked)) return
      if (!now && version) {
        clear()
        setShowQuiz(false)
        setQuizSubmitted(false)
        setQuizResults(null)
        toast.warning('Your teacher has taken this quiz away.')
      } else if (now && version && now.version !== version && chosen) {
        clear(CHANGED)
      }
      setQuiz(now)
      return
    }

    setQuiz(now)
    const kept = quizDraft(userId, lessonId)
    if (!kept) return
    if (!now) return keepQuizDraft(userId, lessonId, null)
    setShowQuiz(true)
    if (kept.version !== now.version) return clear(CHANGED)
    setSelectedAnswers(kept.answers)
    if (kept.sent) {
      submissions.current.resume(lessonId, kept.version, kept.answers, kept.sent)
      setQuizMessage({ text: `${SENT} Press Try again. Your answers will only count once.`, retry: true })
    }
  }

  // A lesson with an instructor quiz can only be completed after passing it.
  const currentQuizPending = !!(
    quiz &&
    quiz.questions?.length > 0 &&
    lesson &&
    gatingBase &&
    !gatingBase.instructor &&
    !gatingBase.passedIds.includes(lesson.id)
  )

  // A module quiz: an item whose only content is its quiz.
  const isQuizLesson = isModuleQuiz(lesson)

  const markAsComplete = async (options?: { quizJustPassed?: boolean }) => {
    if (!lesson || !user) return
    // After a pass, this still sees the state from before the quiz was graded,
    // so the caller says so. Without that, passing a quiz ended in a warning
    // and the learner had to find the complete button themselves.
    if (currentQuizPending && !options?.quizJustPassed) {
      toast.warning('Pass this lesson\'s quiz to mark it complete.')
      return
    }

    const notReached = () =>
      showModal(
        'Not saved yet',
        'We could not mark this lesson complete. Check your internet connection, then press Try again.',
        'warning',
        [
          { label: 'Close', onClick: closeModal, variant: 'secondary' },
          {
            label: 'Try again',
            onClick: () => {
              closeModal()
              markAsComplete(options)
            },
            variant: 'primary',
          },
        ]
      )

    try {
      const { error } = await inTime(async (signal) =>
        supabase
          .from('user_progress')
          .upsert(
            {
              user_id: user.id,
              lesson_id: lesson.id,
              course_id: course?.id,
              completed_at: new Date().toISOString(),
            },
            { onConflict: 'user_id,lesson_id' }
          )
          .select()
          .abortSignal(signal)
      )

      if (error) {
        console.error('Mark complete error:', error)
        // The database gives every refusal a code. Without one, it was never reached.
        if (!error.code) return notReached()
        showModal(
          'Not available yet',
          'This lesson cannot be completed yet. You may need to finish the previous lesson, pass its quiz, or complete an earlier course in your program first.',
          'warning'
        )
        return
      }
    } catch (error) {
      console.error('Mark complete error:', error)
      return notReached()
    }

    saves.current++
    setIsCompleted(true)
    setCompletedLessonIds((prev) => {
      const next = new Set(prev)
      next.add(lesson.id)
      return next
    })

    // Completing a lesson counts toward the daily goal + streak
    authFetch('/api/sabibot/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update_streak' }),
    }).catch(() => {})

    // The lesson is complete whether or not this figure is kept up to date.
    try {
      await inTime(async (signal) => {
        const { data: completedLessons, error } = await supabase
          .from('user_progress')
          .select('id')
          .eq('user_id', user.id)
          .eq('course_id', course?.id)
          .not('completed_at', 'is', null)
          .abortSignal(signal)
        if (error) throw error

        const progress = Math.round(((completedLessons?.length || 0) / lessons.length) * 100)

        await supabase
          .from('course_enrollments')
          .update({ progress_percentage: progress })
          .eq('user_id', user.id)
          .eq('course_id', course?.id)
          .abortSignal(signal)
      })
    } catch (error) {
      console.error('Progress figure not updated:', error)
    }
  }

  const saveNotes = async () => {
    if (!lesson || !user || !notesContent.trim()) return

    const typed = notesContent
    setSavingNotes(true)
    setNotesSaved(false)
    setNotesMerged(false)
    const shown = shownFor.current
    const drafts = notesDrafts.current
    try {
      const result = await inTime((signal) =>
        saveNote(supabase, { userId: user.id, lessonId: lesson.id, text: typed, seen: savedNote.current, signal })
      )
      if ('error' in result) throw result.error
      // Whatever was typed while this was being saved is still only here.
      if (drafts?.read()?.text === typed) drafts.keep(null)
      // Another lesson was opened meanwhile: this note is saved, and not for that page.
      if (shownFor.current !== shown) return

      saves.current++
      savedNote.current = result.note
      const box = unsavedNotes.current
      if (box === null || box === typed) {
        unsavedNotes.current = null
        if (result.merged) setNotesContent(result.note.content)
      } else if (result.merged) {
        // More was typed while this was on its way.
        unsavedNotes.current = box.startsWith(typed)
          ? result.note.content + box.slice(typed.length)
          : bothNotes(typed, result.note.content, box)
        setNotesContent(unsavedNotes.current)
      }
      // From here on it is written from what was just saved.
      if (unsavedNotes.current !== null) drafts?.keep({ text: unsavedNotes.current, seen: result.note })
      setNotesMerged(result.merged)
      setNotesKept(false)
      setNotesSaved(true)
      setTimeout(() => setNotesSaved(false), 3000)
    } catch (error) {
      console.error('Notes not saved:', error)
      showModal(
        'Not saved yet',
        'Your notes are kept on this computer for now. Check your internet connection, then press Save Notes again.',
        'error'
      )
    } finally {
      setSavingNotes(false)
    }
  }

  const handleAnswerSelect = (questionId: string, answerIndex: number) => {
    setQuizMessage(null)
    const answers = { ...selectedAnswers, [questionId]: answerIndex }
    setSelectedAnswers(answers)
    if (user && lesson && quiz) keepQuizDraft(user.id, lesson.id, { answers, version: quiz.version })
  }

  /** The quiz is drawn twice, for phones and for wider screens. Only one of the two can be seen. */
  const goToQuestion = (index: number) => {
    const choices = document.querySelectorAll<HTMLInputElement>(`[data-question="${index}"] input`)
    Array.from(choices).find((choice) => choice.getClientRects().length > 0)?.focus()
  }

  const submitQuiz = async () => {
    if (!quiz || !user || !lesson || !course || sending.current) return

    const unanswered = quiz.questions.findIndex(
      (question, index) => selectedAnswers[question.id || `q-${index}`] === undefined
    )
    if (unanswered !== -1) {
      setQuizMessage({ text: `Question ${unanswered + 1} still needs an answer.`, retry: false })
      goToQuestion(unanswered)
      return
    }

    let quizIsOld = false
    sending.current = true
    setSubmitting(true)
    setQuizMessage(null)
    try {
      const answers = selectedAnswers
      const submissionId = submissions.current.idFor(lesson.id, quiz.version, answers)
      // Kept as sent before it is: the page can be left, or closed, before the reply.
      keepQuizDraft(user.id, lesson.id, { answers, version: quiz.version, sent: submissionId })
      const reply = await askServer(
        '/api/quizzes/grade',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lessonId: lesson.id, answers, submissionId, version: quiz.version }),
        },
        accessToken
      )

      if (reply.status === 401) {
        setQuizMessage({
          text: 'You are signed out. Your answers are still here. Open Sabitek in another tab and sign in, then press Try again here.',
          retry: true,
        })
        return
      }
      if (worthTryingAgain(reply)) {
        setQuizMessage({
          text: `${SENT} ${whatToDo(reply)} Your answers will only count once.`,
          retry: true,
        })
        return
      }
      if (reply.body.code === QUIZ_CHANGED) {
        keepQuizDraft(user.id, lesson.id, null)
        submissions.current.finished()
        setSelectedAnswers({})
        setQuizMessage({ text: CHANGED, retry: false })
        quizIsOld = true
        return
      }
      if (reply.status !== 200) {
        // 404: the teacher has taken the quiz, or the lesson, away.
        quizIsOld = reply.status === 404
        setQuizMessage({ text: reply.body.error || 'Your quiz could not be marked. Please tell your teacher.', retry: false })
        return
      }

      const { score, passed, correctAnswers, totalQuestions, results } = reply.body

      submissions.current.finished()
      keepQuizDraft(user.id, lesson.id, null)
      saves.current++
      setQuizResults({ score, passed, correctAnswers, totalQuestions, results })
      setQuizSubmitted(true)
      setQuizAttempts((prev) => prev + 1)

      if (passed) {
        // Release the sequential lock on the next lesson immediately.
        setGatingBase((prev) =>
          prev && !prev.passedIds.includes(lesson.id)
            ? { ...prev, passedIds: [...prev.passedIds, lesson.id] }
            : prev
        )
      }

      if (passed && !isCompleted) {
        await markAsComplete({ quizJustPassed: true })
      }
    } catch (error) {
      console.error('Error submitting quiz:', error)
      setQuizMessage({
        text: `${SENT} ${whatToDo({ status: 0, body: null })} Your answers will only count once.`,
        retry: true,
      })
    } finally {
      sending.current = false
      setSubmitting(false)
      if (quizIsOld) fetchLessonData()
    }
  }

  const resetQuiz = () => {
    setSelectedAnswers({})
    setQuizSubmitted(false)
    setQuizResults(null)
    setQuizMessage(null)
    setShowQuiz(false)
  }

  const navigateToLesson = (nextLesson: Lesson) => {
    const lock = lockMap.get(nextLesson.id)
    if (lock?.locked) {
      toast.warning(
        lock.reason === 'quiz_required'
          ? 'Pass the quiz in the previous lesson to unlock this one.'
          : 'Complete the previous lesson to unlock this one.'
      )
      return
    }
    router.push(`/courses/${params.slug}/lessons/${nextLesson.slug}`)
  }

  const toggleModule = (moduleId: string) => {
    setExpandedModules((prev) => {
      const next = new Set(prev)
      if (next.has(moduleId)) next.delete(moduleId)
      else next.add(moduleId)
      return next
    })
  }

  const renderContent = () => {
    if (!lesson) return null

    switch (lesson.content_type) {
      case 'quiz':
        // The quiz is the whole item, so it takes the place of the content.
        return (
          renderQuizCard('main') || (
            <div className="bg-white rounded-xl border border-gray-200 p-6 text-center">
              <p className="text-sm font-medium text-gray-900">This quiz has no questions yet</p>
              <p className="mt-1 text-sm text-gray-500">
                Your instructor is still preparing it. You can mark it complete and carry on.
              </p>
            </div>
          )
        )

      case 'youtube':
      case 'video':
      case 'pdf':
      case 'powerpoint':
        return <LessonMedia key={lesson.id} {...lesson} content_type={lesson.content_type} />

      case 'text':
      default:
        return (
          <LessonReader
            content={lesson.content || ''}
            continueHref={
              nextLesson && !lockMap.get(nextLesson.id)?.locked
                ? `/courses/${params.slug}/lessons/${nextLesson.slug}`
                : null
            }
          />
        )
    }
  }

  if (authLoading || loading) {
    return (
      <SabiPageLoader text={authLoading ? 'Checking authentication...' : 'Loading lesson...'} />
    )
  }

  if (loadProblem) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-gray-50">
        <Card role="alert" className="max-w-md w-full bg-white rounded-xl border border-gray-200">
          <CardHeader className="text-center pb-2">
            <div className="w-14 h-14 bg-red-600 rounded-xl flex items-center justify-center mx-auto mb-3">
              <AlertCircle className="w-7 h-7 text-white" />
            </div>
            <CardTitle className="text-xl font-medium tracking-tight">This lesson did not open</CardTitle>
          </CardHeader>
          <CardContent className="text-center">
            <p className="text-gray-600 text-sm mb-5">{loadProblem}</p>
            <Button
              onClick={fetchLessonData}
              className="w-full bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all"
            >
              Try again
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (programLock) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-gray-50">
        <Card className="max-w-md w-full relative overflow-hidden bg-white rounded-xl border border-gray-200">
          <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true" />
          <CardHeader className="text-center pb-2">
            <div className="w-14 h-14 bg-red-600 rounded-xl flex items-center justify-center mx-auto mb-3">
              <Lock className="w-7 h-7 text-white" />
            </div>
            <CardTitle className="text-xl font-medium tracking-tight">Locked for now</CardTitle>
          </CardHeader>
          <CardContent className="text-center">
            <p className="text-gray-600 text-sm mb-5">
              {programLock.title
                ? `This course unlocks after you finish "${programLock.title}". Head there to continue your path.`
                : 'This course unlocks after you finish the previous course in your program.'}
            </p>
            <Button
              onClick={() => router.push(programLock.slug ? `/courses/${programLock.slug}` : '/courses')}
              className="w-full relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all"
            >
              {programLock.title ? `Go to ${programLock.title}` : 'Browse courses'}
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (!enrollmentStatus && course?.instructor_id !== user?.id) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-gray-50">
        <Card className="max-w-md w-full relative overflow-hidden bg-white rounded-xl border border-gray-200">
          <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true" />
          <CardHeader className="text-center pb-2">
            <div className="w-14 h-14 bg-red-600 rounded-xl flex items-center justify-center mx-auto mb-3">
              <Lock className="w-7 h-7 text-white" />
            </div>
            <CardTitle className="text-xl font-medium tracking-tight">Enrollment Required</CardTitle>
          </CardHeader>
          <CardContent className="text-center">
            <p className="text-gray-600 text-sm mb-5">
              You need to be enrolled in this course to access the lessons.
            </p>
            <Button
              onClick={() => router.push(`/courses/${params.slug}`)}
              className="w-full relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all"
            >
              Go to Course Page
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  const currentIndex = lessons.findIndex((l) => l.id === lesson?.id)
  const previousLesson = currentIndex > 0 ? lessons[currentIndex - 1] : null
  const nextLesson = currentIndex < lessons.length - 1 ? lessons[currentIndex + 1] : null

  // Nothing left to do but claim the certificate, on the course page.
  const courseFinished =
    !!gatingBase && !gatingBase.instructor && !!lesson && !nextLesson && lessons.every((l) => completedLessonIds.has(l.id))

  // Global lesson index map (for display numbering)
  const lessonIndexMap = new Map<string, number>()
  lessons.forEach((l, idx) => lessonIndexMap.set(l.id, idx))

  // Group lessons by module
  const lessonsByModule: Record<string, Lesson[]> = {}
  const unassignedLessons: Lesson[] = []
  for (const l of lessons) {
    if (l.module_id) {
      if (!lessonsByModule[l.module_id]) lessonsByModule[l.module_id] = []
      lessonsByModule[l.module_id].push(l)
    } else {
      unassignedLessons.push(l)
    }
  }
  for (const mid of Object.keys(lessonsByModule)) {
    lessonsByModule[mid].sort((a, b) => a.lesson_order - b.lesson_order)
  }

  // Instructor quiz card, hoisted so it can render in the sidebar (lg+)
  // and in the main column on mobile without duplicating the JSX. Both are in
  // the page at once, so each names its own choices: with one name between them
  // the browser would let only one of the two show what was picked.
  const renderQuizCard = (place: 'main' | 'side') =>
    quiz && quiz.questions && quiz.questions.length > 0 ? (
              <Card className="bg-white rounded-xl border border-gray-200">
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <div className="w-8 h-8 bg-red-600 rounded-xl flex items-center justify-center">
                      <Award className="w-4 h-4 text-white" />
                    </div>
                    {quiz.title}
                  </CardTitle>
                  {quiz.description && <CardDescription className="text-xs">{quiz.description}</CardDescription>}
                </CardHeader>
                <CardContent>
                  <div className="space-y-2 mb-4 text-xs bg-gray-50 border border-gray-200 rounded-xl p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-gray-600">Questions:</span>
                      <span className="font-medium text-gray-900">{quiz.questions.length}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-gray-600">Pass Score:</span>
                      <span className="font-medium text-gray-900">{quiz.pass_percentage}%</span>
                    </div>
                    {quiz.time_limit && (
                      <div className="flex items-center justify-between">
                        <span className="text-gray-600">Time Limit:</span>
                        <span className="font-medium text-gray-900 flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {quiz.time_limit} min
                        </span>
                      </div>
                    )}
                    {quizAttempts > 0 && (
                      <div className="flex items-center justify-between">
                        <span className="text-gray-600">Your Attempts:</span>
                        <span className="font-medium text-gray-900">{quizAttempts}</span>
                      </div>
                    )}
                  </div>

                  {showQuiz ? (
                    <div className="space-y-4">
                      {!quizSubmitted ? (
                        <>
                          <div className="space-y-3 max-h-96 overflow-y-auto pr-2">
                            {quiz.questions.map((question, index) => {
                              const questionId = question.id || `q-${index}`
                              return (
                                <div key={questionId} className="p-3 border border-gray-200 rounded-xl bg-gray-50">
                                  <fieldset data-question={index} disabled={submitting} className="min-w-0">
                                    <legend className="font-medium text-sm mb-2">
                                      {index + 1}. {question.question}
                                    </legend>
                                    <div className="space-y-2">
                                      {question.options.map((option, optIndex) => (
                                        <label
                                          key={optIndex}
                                          className={`flex items-start gap-2 p-2 rounded-lg cursor-pointer hover:bg-white transition-colors ${
                                            selectedAnswers[questionId] === optIndex
                                              ? 'bg-red-50 border-gray-200 border'
                                              : 'border border-transparent'
                                          }`}
                                        >
                                          <input
                                            type="radio"
                                            name={`${place}-question-${questionId}`}
                                            checked={selectedAnswers[questionId] === optIndex}
                                            onChange={() => handleAnswerSelect(questionId, optIndex)}
                                            className="mt-1 text-red-600 focus:ring-red-500"
                                          />
                                          <span className="text-sm">{option}</span>
                                        </label>
                                      ))}
                                    </div>
                                  </fieldset>
                                </div>
                              )
                            })}
                          </div>

                          <div className="space-y-2">
                            {quizMessage && (
                              <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-lg px-3 py-2">
                                {quizMessage.text}
                              </p>
                            )}
                            <p role="status" className="sr-only">{submitting ? 'Saving your answers…' : ''}</p>
                            <Button
                              className="w-full bg-green-600 hover:bg-green-700 text-white font-medium text-sm rounded-full ring-1 ring-green-600/50 transition-all disabled:opacity-50"
                              onClick={submitQuiz}
                              size="sm"
                              disabled={submitting}
                            >
                              {submitting
                                ? 'Saving your answers…'
                                : quizMessage?.retry
                                  ? 'Try again'
                                  : `Submit Quiz (${Object.keys(selectedAnswers).length}/${quiz.questions.length})`}
                            </Button>
                            <Button
                              variant="outline"
                              disabled={submitting}
                              onClick={() => {
                                setShowQuiz(false)
                                setSelectedAnswers({})
                                setQuizMessage(null)
                                if (user && lesson) keepQuizDraft(user.id, lesson.id, null)
                              }}
                              className="w-full text-sm bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm"
                              size="sm"
                            >
                              Cancel
                            </Button>
                          </div>
                        </>
                      ) : (
                        <div className="space-y-3">
                          <div
                            className={`p-4 rounded-xl text-center ${
                              quizResults?.passed
                                ? 'bg-green-50 border border-green-100'
                                : 'bg-red-50 border border-gray-200'
                            }`}
                          >
                            <h3
                              className={`text-xl font-medium tracking-tight mb-1 ${
                                quizResults?.passed ? 'text-green-700' : 'text-red-600'
                              }`}
                            >
                              {quizResults?.passed ? 'Passed!' : 'Keep Learning!'}
                            </h3>
                            <p className="text-lg font-medium">Score: {quizResults?.score}%</p>
                            <p className="text-xs mt-1">
                              {quizResults?.correctAnswers} out of {quizResults?.totalQuestions} correct
                            </p>
                          </div>

                          <div className="space-y-3 max-h-64 overflow-y-auto pr-2">
                            <h4 className="font-medium text-sm sticky top-0 bg-white py-2">Review Answers:</h4>
                            {!quizResults?.passed && (
                              <p className="text-xs text-gray-600">
                                Study the questions marked ✗, then try again. You will see the right answers once you pass.
                              </p>
                            )}
                            {quiz.questions.map((question, index) => {
                              const questionId = question.id || `q-${index}`
                              const graded = quizResults?.results?.find((r) => r.question_id === questionId)
                              const selectedAnswer = graded?.selected_answer ?? selectedAnswers[questionId]
                              const isCorrect = graded?.is_correct ?? false
                              const correctIdx = graded?.correct_answer
                              const explanation = graded?.explanation

                              return (
                                <div
                                  key={questionId}
                                  className={`p-3 border rounded-xl text-sm ${
                                    isCorrect ? 'border-green-100 bg-green-50' : 'border-gray-200 bg-red-50'
                                  }`}
                                >
                                  <p className="font-medium mb-1">
                                    {index + 1}. {question.question}
                                  </p>
                                  <div className="space-y-1 text-xs">
                                    <p className={isCorrect ? 'text-green-700' : 'text-red-600'}>
                                      Your: {question.options[selectedAnswer]}
                                      {isCorrect ? ' ✓' : ' ✗'}
                                    </p>
                                    {!isCorrect && typeof correctIdx === 'number' && (
                                      <p className="text-green-700">
                                        Correct: {question.options[correctIdx]}
                                      </p>
                                    )}
                                    {explanation && (
                                      <p className="text-gray-600 italic mt-1">{explanation}</p>
                                    )}
                                  </div>
                                </div>
                              )
                            })}
                          </div>

                          <div className="space-y-2">
                            {!quizResults?.passed && (
                              <Button
                                className="w-full relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium text-sm rounded-full ring-1 ring-red-600/50 transition-all"
                                onClick={() => {
                                  setSelectedAnswers({})
                                  setQuizSubmitted(false)
                                  setQuizResults(null)
                                }}
                                size="sm"
                              >
                                Try Again
                              </Button>
                            )}
                            {!quizResults?.passed && lesson && (
                              <Button
                                variant="outline"
                                onClick={() =>
                                  router.push(
                                    `/sabibot/chat?lessonId=${lesson.id}&lessonTitle=${encodeURIComponent(lesson.title)}&prompt=${encodeURIComponent(
                                      `I scored ${quizResults?.score}% on the quiz for "${lesson.title}". Explain the parts of this lesson I most likely misunderstood, then help me get ready to retake it.`
                                    )}`
                                  )
                                }
                                className="w-full text-sm bg-gray-50 border border-gray-200 hover:border-gray-200 hover:bg-red-50 text-red-600 font-medium rounded-full shadow-sm"
                                size="sm"
                              >
                                Ask SabiBot to explain what I missed
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              onClick={resetQuiz}
                              className="w-full text-sm bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm"
                              size="sm"
                            >
                              Close
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <Button
                      onClick={() => {
                        setShowQuiz(true)
                        setQuizSubmitted(false)
                        setQuizResults(null)
                        setSelectedAnswers({})
                      }}
                      className="w-full relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium text-sm rounded-full ring-1 ring-red-600/50 transition-all"
                      size="sm"
                    >
                      <PlayCircle className="w-4 h-4 mr-2" />
                      {quizAttempts > 0 ? `Retake Quiz (#${quizAttempts + 1})` : 'Start Quiz'}
                    </Button>
                  )}
                </CardContent>
              </Card>
    ) : null

  return (
    <div className="min-h-screen bg-gray-50">
      <Modal
        isOpen={modal.isOpen}
        onClose={closeModal}
        title={modal.title}
        message={modal.message}
        type={modal.type}
        actions={modal.actions}
      />

      {/* Header */}
      <div className="relative overflow-hidden bg-white border-b border-gray-200 sticky top-0 z-10">
        <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true" />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3 md:py-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <Button
                variant="outline"
                onClick={() => router.push(`/courses/${params.slug}`)}
                size="sm"
                className="bg-white border border-gray-200 hover:border-gray-200 hover:bg-white text-gray-700 flex-shrink-0 rounded-full shadow-sm"
              >
                <ChevronLeft className="w-4 h-4 mr-1" />
                <span className="hidden sm:inline">Back</span>
              </Button>
              <div className="min-w-0 flex-1">
                <p className="text-xs text-gray-500 break-words">{course?.title}</p>
                <h1 className="text-sm md:text-base font-medium tracking-tight text-gray-900 break-words">
                  {isQuizLesson ? lesson?.title : `Lesson ${currentIndex + 1}: ${lesson?.title}`}
                </h1>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              {lesson?.duration_minutes && (
                <span className="hidden sm:flex items-center gap-1 text-xs text-gray-500">
                  <Clock className="w-3 h-3 text-red-500" />
                  {lesson.duration_minutes}m
                </span>
              )}
              {isCompleted ? (
                <span className="px-2 md:px-3 py-2 bg-green-50 text-green-700 border border-green-100 rounded-full text-xs font-medium flex items-center gap-1">
                  <CheckCircle className="w-3 h-3" />
                  <span className="hidden sm:inline">Completed</span>
                </span>
              ) : (
                <Button
                  onClick={() => markAsComplete()}
                  size="sm"
                  disabled={currentQuizPending}
                  title={currentQuizPending ? 'Pass the quiz below to complete this lesson' : undefined}
                  className="relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium text-xs rounded-full ring-1 ring-red-600/50 transition-all disabled:opacity-60 disabled:shadow-none disabled:translate-y-0"
                >
                  {currentQuizPending ? (
                    <>
                      <Lock className="w-3 h-3 mr-1" />
                      Pass quiz to complete
                    </>
                  ) : (
                    <>
                      <CheckCircle className="w-3 h-3 mr-1" />
                      Complete
                    </>
                  )}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 md:py-6">
        {/* Mobile sidebar toggle */}
        <div className="lg:hidden mb-4">
          <Button
            onClick={() => setShowMobileSidebar(!showMobileSidebar)}
            variant="outline"
            size="sm"
            className="w-full bg-white border border-gray-200 hover:border-gray-200 hover:bg-white text-gray-700 rounded-full shadow-sm"
          >
            <Layers className="w-4 h-4 mr-2 text-red-500" />
            {showMobileSidebar ? 'Hide Lessons' : 'Show Lessons'}
            <ChevronDown
              className={`w-4 h-4 ml-2 text-gray-400 transition-transform ${showMobileSidebar ? 'rotate-180' : ''}`}
            />
          </Button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Lesson Content */}
          <div className="lg:col-span-2 space-y-5">
            {renderContent()}

            {/* Navigation Buttons */}
            <div className="flex justify-between gap-3">
              <Button
                variant="outline"
                onClick={() => previousLesson && navigateToLesson(previousLesson)}
                disabled={!previousLesson}
                className="bg-white border border-gray-200 hover:border-gray-200 hover:bg-white rounded-full shadow-sm disabled:opacity-50"
              >
                <ChevronLeft className="w-4 h-4 mr-1" />
                Previous
              </Button>
              {courseFinished ? (
                <Link
                  href={`/courses/${params.slug}`}
                  className="inline-flex items-center justify-center h-10 px-4 text-sm bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all"
                >
                  <Award className="w-4 h-4 mr-2" />
                  Get certificate
                </Link>
              ) : (
                <Button
                  onClick={() => nextLesson && navigateToLesson(nextLesson)}
                  disabled={!nextLesson || !!lockMap.get(nextLesson.id)?.locked}
                  title={
                    nextLesson && lockMap.get(nextLesson.id)?.locked
                      ? 'Complete this lesson (and pass its quiz) to continue'
                      : undefined
                  }
                  className="relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium rounded-full ring-1 ring-red-600/50 transition-all disabled:opacity-50"
                >
                  {nextLesson && lockMap.get(nextLesson.id)?.locked ? (
                    <Lock className="w-4 h-4 mr-2" />
                  ) : null}
                  Next
                  <ChevronRight className="w-4 h-4 ml-1" />
                </Button>
              )}
            </div>

            {/* ══════════════════════════════════════════════════════
                 LESSON WORKSPACE - Notes / AI Summary / Ask AI / Practice
                 ══════════════════════════════════════════════════════ */}
            {/* Quiz card on mobile: sidebar is hidden on phones, so surface it here */}
            {!isQuizLesson && <div className="lg:hidden">{renderQuizCard('main')}</div>}
            {!isQuizLesson && (
            <Card className="relative overflow-hidden bg-white rounded-xl border border-gray-200">
              <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true" />
              <CardContent className="p-4 sm:p-5">
                {/* Tab bar */}
                <div className="flex items-center gap-2 p-1 bg-gray-50 border border-gray-200 rounded-full w-fit max-w-full overflow-x-auto mb-4">
                  {(() => {
                    const tabs: { key: 'notes' | 'summary' | 'qa' | 'instructor'; label: string; icon: React.ElementType }[] = [
                      { key: 'notes', label: 'My Notes', icon: FileText },
                      { key: 'summary', label: 'AI Summary', icon: BookOpen },
                      { key: 'qa', label: 'Ask AI', icon: MessageSquare },
                      { key: 'instructor', label: 'Ask Instructor', icon: MessageCircleQuestion },
                    ]
                                        return tabs.map((tab) => (
                      <button
                        key={tab.key}
                        onClick={() => setActiveTab(tab.key)}
                        className={`flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium whitespace-nowrap transition-all cursor-pointer ${
                          activeTab === tab.key
                            ? 'bg-white text-red-600 shadow-sm ring-1 ring-gray-200'
                            : 'text-gray-500 hover:text-gray-800'
                        }`}
                      >
                        <tab.icon className="w-3.5 h-3.5" />
                        {tab.label}
                      </button>
                    ))
                  })()}
                </div>

                {/* Notes tab */}
                {activeTab === 'notes' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-medium text-gray-900">Notes for this lesson</p>
                      {notesSaved && (
                        <span className="text-xs bg-green-50 text-green-700 border border-green-100 font-medium flex items-center gap-1 px-2 py-1 rounded-full">
                          <CheckCircle className="w-3 h-3" />
                          Saved
                        </span>
                      )}
                    </div>
                    <Textarea
                      value={notesContent}
                      onChange={(e) => {
                        unsavedNotes.current = e.target.value
                        notesDrafts.current?.keep({ text: e.target.value, seen: savedNote.current })
                        setNotesContent(e.target.value)
                      }}
                      placeholder="Take notes while learning..."
                      rows={7}
                      className="w-full resize-none text-sm bg-white/70 border-gray-200 focus:border-red-300 focus:ring-red-300 rounded-xl"
                    />
                    {notesMerged && (
                      <p role="status" className="text-sm text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">
                        You also changed these notes in another window. We kept both. Read them through and take out what you do not need.
                      </p>
                    )}
                    <div className="flex flex-wrap items-center justify-end gap-3">
                      {notesKept && (
                        <p className="text-xs text-amber-700">You wrote these before. They are not saved yet.</p>
                      )}
                      <Button
                        onClick={saveNotes}
                        disabled={savingNotes || !notesContent.trim()}
                        className="relative overflow-hidden bg-red-600 hover:bg-red-700 text-white font-medium text-sm rounded-full ring-1 ring-red-600/50 transition-all disabled:opacity-50"
                        size="sm"
                      >
                        <Save className="w-3 h-3 mr-2" />
                        {savingNotes ? 'Saving...' : 'Save Notes'}
                      </Button>
                    </div>
                  </div>
                )}

                {/* AI Summary tab */}
                {activeTab === 'summary' && lesson && (
                  lesson.content_type === 'text' && lesson.content ? (
                    <LessonSummary lessonId={lesson.id} lessonContent={lesson.content} contentType={lesson.content_type} />
                  ) : (
                    <LessonSummary lessonId={lesson.id} contentType={lesson.content_type} />
                  )
                )}

                {/* Ask AI tab */}
                {activeTab === 'qa' && lesson && (
                  lesson.content_type === 'text' && lesson.content ? (
                    <LessonQA lessonId={lesson.id} lessonContent={lesson.content} contentType={lesson.content_type} />
                  ) : (
                    <LessonQA lessonId={lesson.id} contentType={lesson.content_type} />
                  )
                )}

                {/* Ask Instructor tab */}
                {activeTab === 'instructor' && lesson && (
                  <LessonQuestions lessonId={lesson.id} courseId={lesson.course_id} />
                )}

                {/* Practice quiz tab (only when the lesson has no instructor quiz) */}
              </CardContent>
            </Card>
            )}
          </div>

          {/* Sidebar */}
          <div className={`${showMobileSidebar ? 'block' : 'hidden'} lg:block lg:col-span-1 space-y-4`}>
            {/* Instructor Quiz Card (shared with the mobile main column) */}
            {!isQuizLesson && renderQuizCard('side')}

            {/* ══════════════════════════════════════════════════════
                 COURSE NAVIGATION (Modules → Lessons)
                 ══════════════════════════════════════════════════════ */}
            <Card className="relative overflow-hidden bg-white rounded-xl border border-gray-200">
              <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true" />
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center justify-between">
                  <span className="flex items-center gap-2">
                    <div className="w-8 h-8 bg-red-600 rounded-xl flex items-center justify-center">
                      <Layers className="w-4 h-4 text-white" />
                    </div>
                    Course Navigation
                  </span>
                  <span className="text-xs font-medium text-red-600 bg-red-50 border border-gray-200 px-2 py-1 rounded-full">
                    {completedLessonIds.size}/{lessons.length}
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2 max-h-96 overflow-y-auto pr-2">
                  {/* Modules */}
                  {modules.map((module) => {
                    const moduleLessons = lessonsByModule[module.id] || []
                    if (moduleLessons.length === 0) return null

                    const isExpanded = expandedModules.has(module.id)
                    const completedInModule = moduleLessons.filter((l) => completedLessonIds.has(l.id)).length
                    const moduleAllComplete = completedInModule === moduleLessons.length && moduleLessons.length > 0

                    return (
                      <div key={module.id} className="border border-gray-200 rounded-xl overflow-hidden bg-white/70">
                        <button
                          onClick={() => toggleModule(module.id)}
                          className="w-full flex items-center justify-between p-3 hover:bg-gray-50 transition-colors text-left"
                        >
                          <div className="flex items-center gap-2 flex-1 min-w-0">
                            <div
                              className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 ${
                                moduleAllComplete
                                  ? 'bg-green-600'
                                  : 'bg-red-50 border border-gray-200'
                              }`}
                            >
                              {moduleAllComplete ? (
                                <CheckCircle className="w-3.5 h-3.5 text-white" />
                              ) : (
                                <Layers className="w-3.5 h-3.5 text-red-500" />
                              )}
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-gray-900 truncate">{module.title}</p>
                              <p className="text-xs text-gray-500">
                                {completedInModule}/{moduleLessons.length} lessons
                              </p>
                            </div>
                          </div>
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4 text-gray-400 flex-shrink-0 ml-2" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-gray-400 flex-shrink-0 ml-2" />
                          )}
                        </button>

                        {isExpanded && (
                          <div className="px-2 pb-2 pt-0 border-t border-gray-200 bg-gray-50">
                            <div className="pt-2 space-y-1">
                              {moduleLessons.map((l) => {
                                const isActive = l.id === lesson?.id
                                const isLessonCompleted = completedLessonIds.has(l.id)
                                const isLocked = !!lockMap.get(l.id)?.locked
                                const globalIndex = lessonIndexMap.get(l.id) ?? 0
                                return (
                                  <button
                                    key={l.id}
                                    onClick={() => navigateToLesson(l)}
                                    title={isLocked ? 'Locked: finish the previous lesson first' : undefined}
                                    className={`w-full text-left p-3 rounded-lg transition-all text-sm group ${
                                      isActive
                                        ? 'bg-gray-50 border border-gray-200 text-red-600'
                                        : isLocked
                                        ? 'opacity-55 cursor-not-allowed border border-transparent'
                                        : 'hover:bg-gray-50 border border-transparent hover:border-gray-200'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-2 min-w-0 flex-1">
                                        {isLessonCompleted && !isActive ? (
                                          <span className="w-5 h-5 rounded-md bg-green-50 border border-green-100 flex items-center justify-center flex-shrink-0">
                                            <CheckCircle className="w-3.5 h-3.5 text-green-500" />
                                          </span>
                                        ) : isLocked ? (
                                          <span className="w-5 h-5 rounded-md bg-gray-50 border border-gray-200 flex items-center justify-center flex-shrink-0">
                                            <Lock className="w-3 h-3 text-gray-400" />
                                          </span>
                                        ) : (
                                          <span
                                            className={`text-xs font-medium flex-shrink-0 w-5 text-center ${
                                              isActive ? 'text-red-500' : 'text-gray-400'
                                            }`}
                                          >
                                            {globalIndex + 1}
                                          </span>
                                        )}
                                        <p
                                          className={`text-xs font-medium truncate ${
                                            isActive ? 'text-red-600' : isLocked ? 'text-gray-500' : 'text-gray-900'
                                          }`}
                                        >
                                          {l.title}
                                        </p>
                                      </div>
                                      <div className="flex items-center gap-1 flex-shrink-0">
                                        {l.content_type === 'quiz' && (
                                          <ListChecks
                                            className={`w-3.5 h-3.5 ${isActive ? 'text-red-400' : 'text-gray-400'}`}
                                          />
                                        )}
                                        {(l.content_type === 'youtube' || l.content_type === 'video') && (
                                          <PlayCircle
                                            className={`w-3.5 h-3.5 ${isActive ? 'text-red-400' : 'text-gray-400'}`}
                                          />
                                        )}
                                        {(l.content_type === 'pdf' ||
                                          l.content_type === 'powerpoint' ||
                                          l.content_type === 'text') && (
                                          <FileText
                                            className={`w-3.5 h-3.5 ${isActive ? 'text-red-400' : 'text-gray-400'}`}
                                          />
                                        )}
                                        {l.duration_minutes && (
                                          <span
                                            className={`text-xs ${
                                              isActive ? 'text-red-400' : 'text-gray-400'
                                            }`}
                                          >
                                            {l.duration_minutes}m
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </button>
                                )
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}

                  {/* Unassigned lessons fallback */}
                  {unassignedLessons.length > 0 && (
                    <div className="border border-gray-200 rounded-xl p-3 bg-white/70">
                      <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-2">
                        Other Lessons
                      </p>
                      <div className="space-y-1">
                        {unassignedLessons.map((l) => {
                          const isActive = l.id === lesson?.id
                          const isLessonCompleted = completedLessonIds.has(l.id)
                          const isLocked = !!lockMap.get(l.id)?.locked
                          const globalIndex = lessonIndexMap.get(l.id) ?? 0
                          return (
                            <button
                              key={l.id}
                              onClick={() => navigateToLesson(l)}
                              title={isLocked ? 'Locked: finish the previous lesson first' : undefined}
                              className={`w-full text-left p-3 rounded-lg transition-all text-sm ${
                                isActive
                                  ? 'bg-gray-50 border border-gray-200 text-red-600'
                                  : isLocked
                                  ? 'opacity-55 cursor-not-allowed border border-transparent'
                                  : 'hover:bg-gray-50 border border-transparent hover:border-gray-200'
                              }`}
                            >
                              <div className="flex items-center gap-2">
                                {isLessonCompleted && !isActive ? (
                                  <span className="w-5 h-5 rounded-md bg-green-50 border border-green-100 flex items-center justify-center flex-shrink-0">
                                    <CheckCircle className="w-3.5 h-3.5 text-green-500" />
                                  </span>
                                ) : isLocked ? (
                                  <span className="w-5 h-5 rounded-md bg-gray-50 border border-gray-200 flex items-center justify-center flex-shrink-0">
                                    <Lock className="w-3 h-3 text-gray-400" />
                                  </span>
                                ) : (
                                  <span
                                    className={`text-xs font-medium w-5 text-center ${
                                      isActive ? 'text-red-500' : 'text-gray-400'
                                    }`}
                                  >
                                    {globalIndex + 1}
                                  </span>
                                )}
                                <p
                                  className={`text-xs font-medium truncate ${
                                    isActive ? 'text-red-600' : isLocked ? 'text-gray-500' : 'text-gray-900'
                                  }`}
                                >
                                  {l.title}
                                </p>
                              </div>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Instructor Info */}
            <Card className="bg-white rounded-xl border border-gray-200">
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <div className="w-8 h-8 bg-gray-900 rounded-xl flex items-center justify-center">
                    <span className="text-white text-sm font-medium">
                      {course?.instructor?.full_name?.charAt(0) || 'I'}
                    </span>
                  </div>
                  Instructor
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="font-medium text-sm text-gray-900">{course?.instructor?.full_name}</p>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </div>
  )
}