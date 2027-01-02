'use client'
import { useState, useEffect, useRef } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { QUIZ_CHANGED } from '@/lib/api-refusals'
import { askServer, inTime, whatToDo, worthTryingAgain } from '@/lib/lessons/ask'
import { dropSentQuizDraft, keepQuizDraft, openNotesDrafts, quizDraft, type NotesDrafts } from '@/lib/lessons/drafts'
import { signInPath } from '@/lib/post-auth-redirect'
import { bothNotes, saveNote, type SavedNote } from '@/lib/lessons/notes'
import { createSubmissions } from '@/lib/quizzes/submission'
import { useAuthContext } from '@/components/providers/auth-provider'
import LessonSummary from '@/components/ai/lesson-summary'
import LessonQA from '@/components/ai/lesson-qa'
import CourseOutline from '@/components/viewer/CourseOutline'
import { Fold, Folds } from '@/components/viewer/Folds'
import LessonFrame from '@/components/viewer/LessonFrame'
import LessonMedia, { opensHere } from '@/components/viewer/LessonMedia'
import LessonNotes from '@/components/viewer/LessonNotes'
import { QuizForm, QuizResult } from '@/components/viewer/LessonQuiz'
import LessonReader, { hasSomethingToRead } from '@/components/viewer/LessonReader'
import { NextPanel, NextStep, Quiet, StepActions } from '@/components/viewer/NextStep'
import { MessageBox, Notice, type Message } from '@/components/viewer/parts'
import { lessonStep, lockedSentence, missingAnswer, NOT_OPEN, quizFacts, WHOM_TO_ASK } from '@/components/viewer/steps'
import LessonQuestions from '@/components/lessons/LessonQuestions'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { toast } from '@/components/ui/toast'
import { buildLessonSequence, computeLockMap, lessonToContinue, type LockInfo } from '@/lib/lesson-gating'
import { isModuleQuiz } from '@/lib/lessons/module-quiz'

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

const CHANGED = 'Your instructor has changed this quiz. Please choose your answers again.'
const SENT = 'Your answers are still here, but we did not get your result.'

/**
 * This person's own session, renewed if it has run out. Null when they are signed
 * out, or somebody else has signed in on this computer meanwhile: nothing of one
 * person is ever sent as another. Throws when it could not be renewed.
 */
async function tokenOf(userId: string): Promise<string | null> {
  const { data, error } = await supabase.auth.getSession()
  if (!data.session && error?.name === 'AuthRetryableFetchError') throw error
  return data.session?.user.id === userId ? data.session.access_token : null
}

/** Each person has a page of their own: nothing of the last one is left on it. */
export default function LessonPage() {
  const { user } = useAuthContext()
  return <LessonViewer key={user?.id ?? 'nobody'} />
}

function LessonViewer() {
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
  // Enrolled, and the server does not hand out the lesson: the access has ended.
  const [notOpen, setNotOpen] = useState(false)
  const [programLock, setProgramLock] = useState<{ title: string; slug: string } | null>(null)
  // The lesson whose video or file has been opened on this page.
  const [openedMedia, setOpenedMedia] = useState<string | null>(null)
  // "Mark as finished" was pressed, and is on its way.
  const finishing = useRef(false)
  const [savingFinish, setSavingFinish] = useState(false)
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
  // An answer that comes back after the page was left, or after somebody else
  // signed in, finds nobody here: it changes nothing and sends nobody anywhere.
  useEffect(
    () => () => {
      shownFor.current = null
      askingFor.current = null
    },
    []
  )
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

  const [modal, setModal] = useState<Message>({ isOpen: false, title: '', message: '', type: 'info' })

  const showModal = (
    title: string,
    message: string,
    type: 'info' | 'success' | 'error' | 'warning' = 'info',
    actions?: Message['actions']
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
        // What was on its way for the lesson before is that lesson's.
        sending.current = false
        finishing.current = false
        setSubmitting(false)
        setSavingFinish(false)
        setSavingNotes(false)
        setOpenedMedia(null)
        setNotOpen(false)
        closeModal()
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
        () => tokenOf(user.id)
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

      // The server leaves the lesson's text and files out for somebody who may not
      // go on with the course. An empty lesson has them, with nothing in them.
      const opened = (data.lessons || []).find((l: { slug: string }) => l.slug === params.lessonSlug)
      setNotOpen(!isInstructor && !!data.enrollment && !('content' in opened))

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
        toast.warning('Your instructor has taken this quiz away.')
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

    // The same check as the notes have: whose lesson is on screen when the answer is in.
    const shown = shownFor.current
    const onScreen = () => shownFor.current === shown

    const notReached = () =>
      onScreen() &&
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
      // Saved even if they have opened another lesson since. Not if they have left.
      if (!(await inTime(() => tokenOf(user.id)))) {
        if (onScreen()) showModal('Not saved yet', 'You are signed out. Sign in to Sabitek in another tab, then press Mark as finished again.', 'warning')
        return
      }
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
        if (!onScreen()) return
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
    if (onScreen()) setIsCompleted(true)
    setCompletedLessonIds((prev) => {
      const next = new Set(prev)
      next.add(lesson.id)
      return next
    })

    // Completing a lesson counts toward the daily goal + streak
    askServer(
      '/api/sabibot/memory',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'update_streak' }) },
      () => tokenOf(user.id)
    )

    // The lesson is complete whether or not this figure is kept up to date.
    try {
      await inTime(async (signal) => {
        if (!(await tokenOf(user.id))) return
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
      if (shownFor.current === shown) showModal(
        'Not saved yet',
        'Your notes are kept on this computer for now. Check your internet connection, then press Save notes again.',
        'error'
      )
    } finally {
      if (shownFor.current === shown) setSavingNotes(false)
    }
  }

  const handleAnswerSelect = (questionId: string, answerIndex: number) => {
    setQuizMessage(null)
    const answers = { ...selectedAnswers, [questionId]: answerIndex }
    setSelectedAnswers(answers)
    if (user && lesson && quiz) keepQuizDraft(user.id, lesson.id, { answers, version: quiz.version })
  }

  const goToQuestion = (index: number) => {
    document.querySelector<HTMLInputElement>(`[data-question="${index}"] input`)?.focus()
  }

  const submitQuiz = async () => {
    if (!quiz || !user || !lesson || !course || sending.current) return

    const unanswered = quiz.questions.findIndex(
      (question, index) => selectedAnswers[question.id || `q-${index}`] === undefined
    )
    if (unanswered !== -1) {
      setQuizMessage({ text: missingAnswer(unanswered), retry: false })
      goToQuestion(unanswered)
      return
    }

    let quizIsOld = false
    // The same check as the notes have: whose lesson is on screen when the answer is in.
    const shown = shownFor.current
    const onScreen = () => shownFor.current === shown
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
        () => tokenOf(user.id)
      )

      if (!onScreen()) {
        // Marked all the same. Their own work is finished for them, and the screen
        // is somebody else's, or another lesson's. Without a result the answers
        // wait on this computer, as sent, for when they open the lesson again.
        if (reply.status === 200) {
          dropSentQuizDraft(user.id, lesson.id, submissionId)
          if (reply.body.passed && !isCompleted) await markAsComplete({ quizJustPassed: true })
        }
        return
      }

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
        dropSentQuizDraft(user.id, lesson.id, submissionId)
        submissions.current.finished()
        setSelectedAnswers({})
        setQuizMessage({ text: CHANGED, retry: false })
        quizIsOld = true
        return
      }
      if (reply.status !== 200) {
        // 404: the teacher has taken the quiz, or the lesson, away.
        quizIsOld = reply.status === 404
        setQuizMessage({ text: reply.body.error || 'Your quiz could not be marked. Please tell your instructor.', retry: false })
        return
      }

      const { score, passed, correctAnswers, totalQuestions, results } = reply.body

      submissions.current.finished()
      dropSentQuizDraft(user.id, lesson.id, submissionId)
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
      if (onScreen()) setQuizMessage({
        text: `${SENT} ${whatToDo({ status: 0, body: null })} Your answers will only count once.`,
        retry: true,
      })
    } finally {
      if (onScreen()) {
        sending.current = false
        setSubmitting(false)
        if (quizIsOld) fetchLessonData()
      }
    }
  }

  const resetQuiz = () => {
    setSelectedAnswers({})
    setQuizSubmitted(false)
    setQuizResults(null)
    setQuizMessage(null)
    setShowQuiz(false)
  }

  /** What keeps a lesson closed, by name. */
  const blockingOf = (one: Lesson) => {
    const lock = lockMap.get(one.id)
    const first = lock?.locked ? lessons.find(({ id }) => id === lock.blockingLessonId) : undefined
    return first ? { lesson: first, title: first.title, quiz: lock?.reason === 'quiz_required' } : null
  }

  const navigateToLesson = (nextLesson: Lesson) => {
    if (lockMap.get(nextLesson.id)?.locked) {
      const blocking = blockingOf(nextLesson)
      const close = { label: 'Close', onClick: closeModal, variant: 'secondary' as const }
      const go = blocking && blocking.lesson.id !== lesson?.id
        ? [{ label: 'Go to that lesson', onClick: () => { closeModal(); navigateToLesson(blocking.lesson) }, variant: 'primary' as const }, close]
        : undefined
      showModal(lockedSentence(blocking), '', 'info', go)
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

  if (authLoading || loading) {
    return (
      <SabiPageLoader text={authLoading ? 'Checking authentication...' : 'Loading lesson...'} />
    )
  }

  if (loadProblem) {
    return <Notice alert title="This lesson did not open" text={loadProblem} button="Try again" onPress={fetchLessonData} />
  }

  if (programLock) {
    return programLock.title ? (
      <Notice
        title={`Finish “${programLock.title}” to open this course.`}
        button="Go to that course"
        onPress={() => router.push(programLock.slug ? `/courses/${programLock.slug}` : '/courses')}
      />
    ) : (
      <Notice title="Finish the course before this one to open it." button="See your courses" onPress={() => router.push('/dashboard')} />
    )
  }

  if (!enrollmentStatus && course?.instructor_id !== user?.id) {
    return (
      <Notice
        title="Enroll in this course to open its lessons."
        button="Go to the course"
        onPress={() => router.push(`/courses/${params.slug}`)}
      />
    )
  }

  if (notOpen) {
    return (
      <Notice title={NOT_OPEN} text={WHOM_TO_ASK} button="See your courses" onPress={() => router.push('/dashboard')}>
        <Quiet onClick={() => router.push('/support')}>Get help</Quiet>
      </Notice>
    )
  }

  if (!lesson) return null

  const currentIndex = lessons.findIndex((l) => l.id === lesson.id)
  const previousLesson = currentIndex > 0 ? lessons[currentIndex - 1] : null
  const nextLesson = currentIndex < lessons.length - 1 ? lessons[currentIndex + 1] : null
  const nextIsOpen = !!nextLesson && !lockMap.get(nextLesson.id)?.locked

  const coursePath = `/courses/${params.slug}`
  const finishedCount = lessons.filter((l) => completedLessonIds.has(l.id)).length
  const media = lesson.content_type === 'text' || isQuizLesson ? null : { ...lesson, content_type: lesson.content_type as 'youtube' | 'video' | 'pdf' | 'powerpoint' }
  const unopened = !!media && openedMedia !== lesson.id && opensHere(media)
  const blocking = nextLesson ? blockingOf(nextLesson) : null
  const left =
    !nextLesson && gatingBase && !gatingBase.instructor
      ? lessonToContinue(lessons, completedLessonIds, new Set(gatingBase.quizIds), new Set(gatingBase.passedIds))
      : null
  // Done, with a quiz still to pass: added since, by the instructor.
  const quizzesLeft = new Set(
    gatingBase && !gatingBase.instructor
      ? gatingBase.quizIds.filter((id) => completedLessonIds.has(id) && !gatingBase.passedIds.includes(id))
      : []
  )
  // Nothing left to do but claim the certificate, on the course page.
  const courseFinished = !!gatingBase && !gatingBase.instructor && !nextLesson && !left && finishedCount === lessons.length
  const hasQuiz = !!quiz && quiz.questions?.length > 0

  // The one thing to do next, right after the lesson.
  const step = lessonStep({
    type: lesson.content_type,
    unopened,
    finished: isCompleted,
    hasQuiz,
    quizPending: currentQuizPending,
    next: nextLesson && { title: nextLesson.title, locked: !nextIsOpen },
    blocking,
    left: left?.title ?? null,
    quizzesLeft: quizzesLeft.size,
    empty: !media && !isQuizLesson && !hasSomethingToRead(lesson.content),
    done: finishedCount,
    total: lessons.length,
    courseFinished,
  })

  const startQuiz = () => {
    setShowQuiz(true)
    setQuizSubmitted(false)
    setQuizResults(null)
    setSelectedAnswers({})
  }

  const finishLesson = async () => {
    if (finishing.current) return
    finishing.current = true
    setSavingFinish(true)
    try {
      await markAsComplete()
    } finally {
      finishing.current = false
      setSavingFinish(false)
    }
  }

  const openMedia = () => {
    setOpenedMedia(lesson.id)
    document.getElementById('lesson-material')?.scrollIntoView?.({ block: 'start' })
  }

  const doStep = () => {
    switch (step.act) {
      case 'play':
      case 'open':
        return openMedia()
      case 'quiz':
        return startQuiz()
      case 'finish':
        return finishLesson()
      case 'next':
        return nextLesson && navigateToLesson(nextLesson)
      case 'blocking':
        return blocking && navigateToLesson(blocking.lesson)
      case 'left':
        return left && navigateToLesson(left)
      default:
        return router.push(coursePath)
    }
  }

  const quizOpen = showQuiz && hasQuiz
  const marked = quizOpen && quizSubmitted && quizResults ? quizResults : null
  const savingPass = submitting || savingFinish

  const nextPanel = (
    <NextPanel stage={marked ? 'result' : quizOpen ? 'answering' : step.act}>
      {marked ? (
        <QuizResult
          quiz={quiz!}
          results={marked}
          chosen={selectedAnswers}
          passedBefore={!marked.passed && !!gatingBase?.passedIds.includes(lesson.id)}
          next={
            <StepActions
              step={step}
              // The heading says that it is passed. This is what is left to say.
              support={step.act === 'next' ? step.support : step.act !== 'finish' ? step.sentence : savingPass ? undefined : 'The lesson is not marked as finished yet.'}
              busy={step.act === 'finish' && savingPass}
              onAct={doStep}
              certificateHref={coursePath}
            >
              <Quiet onClick={resetQuiz}>Close</Quiet>
            </StepActions>
          }
          onRetry={() => {
            setSelectedAnswers({})
            setQuizSubmitted(false)
            setQuizResults(null)
          }}
          onExplain={() =>
            router.push(
              `/sabibot/chat?lessonId=${lesson.id}&lessonTitle=${encodeURIComponent(lesson.title)}&prompt=${encodeURIComponent(
                `I scored ${quizResults?.score}% on the quiz for "${lesson.title}". Explain the parts of this lesson I most likely misunderstood, then help me get ready to retake it.`
              )}`
            )
          }
          onClose={resetQuiz}
        />
      ) : quizOpen ? (
        <QuizForm
          quiz={quiz!}
          attempts={quizAttempts}
          chosen={selectedAnswers}
          onChoose={handleAnswerSelect}
          message={quizMessage}
          sending={submitting}
          onSubmit={submitQuiz}
          onCancel={() => {
            setShowQuiz(false)
            setSelectedAnswers({})
            setQuizMessage(null)
            if (user) keepQuizDraft(user.id, lesson.id, null)
          }}
        />
      ) : (
        <NextStep
          step={step}
          facts={step.act === 'quiz' ? quizFacts(quiz!, quizAttempts) : undefined}
          busy={step.act === 'finish' && savingFinish}
          onAct={doStep}
          certificateHref={coursePath}
        >
          {/* Seen in another tab or on paper, or it does not play here. */}
          {(step.act === 'play' || step.act === 'open') && !currentQuizPending && (
            <Quiet onClick={finishLesson}>{step.act === 'play' ? 'I have already watched it' : 'I have already read it'}</Quiet>
          )}
          {hasQuiz && step.act !== 'quiz' && <Quiet onClick={startQuiz}>{quizAttempts > 0 ? 'Take the quiz again' : 'Take the quiz'}</Quiet>}
          {nextIsOpen && step.act !== 'next' && <Quiet onClick={() => navigateToLesson(nextLesson!)}>Next lesson</Quiet>}
        </NextStep>
      )}
    </NextPanel>
  )

  const lessonText = lesson.content_type === 'text' && lesson.content ? lesson.content : undefined

  return (
    <>
      <MessageBox {...modal} onClose={closeModal} />

      <LessonFrame
        back={coursePath}
        course={course?.title}
        place={[`Lesson ${currentIndex + 1} of ${lessons.length}`, media && lesson.duration_minutes ? `${lesson.duration_minutes} min` : null].filter(Boolean).join(' · ')}
        title={lesson.title}
        count={`${finishedCount} of ${lessons.length} finished${quizzesLeft.size === 0 ? '' : quizzesLeft.size === 1 ? ', one quiz remains' : `, ${quizzesLeft.size} quizzes remain`}`}
        outline={(picked) => (
          <CourseOutline
            lessons={lessons}
            modules={modules}
            done={completedLessonIds}
            locks={lockMap}
            quizzesLeft={quizzesLeft}
            here={lesson.id}
            expanded={expandedModules}
            onToggle={toggleModule}
            onOpen={(one) => {
              picked()
              if (one.id !== lesson.id) navigateToLesson(one)
            }}
          />
        )}
      >
        {/* A quiz lesson is its quiz, and that is asked for just below. */}
        {!isQuizLesson && (
          <div id="lesson-material" className="scroll-mt-20">
            {media ? (
              <LessonMedia key={lesson.id} {...media} open={openedMedia === lesson.id} onOpen={() => setOpenedMedia(lesson.id)} />
            ) : (
              <LessonReader content={lesson.content || ''} />
            )}
          </div>
        )}

        {nextPanel}

        {!isQuizLesson && (
          <Folds>
            <Fold title="My notes" says={notesKept ? 'Not saved yet' : undefined} open={notesKept}>
              <LessonNotes
                text={notesContent}
                onChange={(text) => {
                  unsavedNotes.current = text
                  notesDrafts.current?.keep({ text, seen: savedNote.current })
                  setNotesContent(text)
                }}
                onSave={saveNotes}
                saving={savingNotes}
                saved={notesSaved}
                merged={notesMerged}
                kept={notesKept}
              />
            </Fold>
            <Fold title="Ask your instructor" waits>
              <LessonQuestions lessonId={lesson.id} courseId={lesson.course_id} />
            </Fold>
            <Fold title="Summary of this lesson" waits>
              <LessonSummary lessonId={lesson.id} lessonContent={lessonText} contentType={lesson.content_type} />
            </Fold>
            <Fold title="Ask AI about this lesson" waits>
              <LessonQA lessonId={lesson.id} lessonContent={lessonText} contentType={lesson.content_type} />
            </Fold>
          </Folds>
        )}

        {previousLesson && (
          <div className="mt-6 border-t border-gray-200 pt-4">
            <Quiet onClick={() => navigateToLesson(previousLesson)}>Previous lesson</Quiet>
          </div>
        )}
      </LessonFrame>
    </>
  )
}
