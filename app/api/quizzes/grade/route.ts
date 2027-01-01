import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { XP_VALUES } from '@/lib/gamification/xp'
import { needsCover, readCourseCover } from '@/lib/access/course-cover.server'
import { maySeeCourse } from '@/lib/access/course-open.server'
import { canDoCourseWork } from '@/lib/access/course-entitlement'
import { isLessonLocked, LESSON_LOCKED_MESSAGE } from '@/lib/access/lesson-open'
import { classworkPupil } from '@/lib/classwork.server'
import { quizVersion, readLessonQuiz } from '@/lib/quizzes/sanitize'
import { QUIZ_CHANGED } from '@/lib/api-refusals'
import { uuidSchema } from '@/lib/validations'
import type { Json } from '@/types/supabase'

/**
 * Work started early, whose failure counts only when its turn comes: call the
 * result for the value, or to have the failure thrown.
 */
function early<T>(work: Promise<T>): Promise<() => T> {
  return work.then(
    (value) => () => value,
    (error) => () => {
      throw error
    }
  )
}

interface GradedAnswer {
  question_id: string
  selected_answer: number
  is_correct: boolean
  /** The answer key, for an attempt that passed. */
  correct_answer?: number
  explanation?: string | null
}

/**
 * Every quiz in a course counts towards its certificate and can be taken again,
 * so an attempt that did not pass says which questions were wrong and not what
 * is right. This is also how it is saved: a pupil can read their own attempts.
 */
const withoutKey = ({ question_id, selected_answer, is_correct }: GradedAnswer): GradedAnswer => ({
  question_id,
  selected_answer,
  is_correct,
})

/** What the page is told, whether the attempt was saved just now or the first time it was sent. */
function graded(score: number, passed: boolean, answers: GradedAnswer[]) {
  // An attempt saved before this rule may still have the key in it.
  const results = passed ? answers : answers.map(withoutKey)
  return NextResponse.json({
    score,
    passed,
    correctAnswers: results.filter((answer) => answer.is_correct).length,
    totalQuestions: results.length,
    results,
  })
}

/** The attempt these answers were saved as, if they already were. Only ever this pupil's own, for this lesson. */
async function savedAttempt(userId: string, lessonId: string, submissionId: string) {
  const { data } = await supabaseAdmin
    .from('quiz_attempts')
    .select('score_percentage, passed, answers')
    .eq('user_id', userId)
    .eq('lesson_id', lessonId)
    .eq('submission_id', submissionId)
    .maybeSingle()
  // A failed read is not an answer: the unique index still refuses a second copy.
  return data && graded(data.score_percentage, data.passed, (data.answers ?? []) as unknown as GradedAnswer[])
}

/** The database does not have `submission_id` until 20270102_lesson_and_quiz.sql has been run. */
const hasNoSubmissionColumn = (error: { code?: string } | null) => error?.code === 'PGRST204' || error?.code === '42703'

/**
 * Server-side quiz grading. The browser never sees correct answers before
 * submission and cannot assert `passed` - the score, pass verdict, and the
 * quiz_attempts row (which drives lesson gating and certificates) are all
 * computed and written here with the service role.
 *
 * `submissionId` is made by the page for one set of answers and sent again with
 * every retry of it. On a slow line the answers often arrive and the reply does
 * not: the retry then gets the first result back, and there is one attempt.
 *
 * `version` is the mark of the quiz the answers were chosen from. Answers to
 * questions that have changed since are not graded. A page opened before this
 * existed sends none, and is graded as it always was.
 */
export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization') || ''
    const token = authHeader.replace(/^Bearer\s+/i, '')
    if (!token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const pupil = await classworkPupil(request, token)
    if ('refusal' in pupil) return pupil.refusal
    const { userId } = pupil

    const body = await request.json()
    const { lessonId, answers, submissionId, version } = body as {
      lessonId?: string
      answers?: Record<string, number>
      submissionId?: string
      version?: string
    }
    if (!lessonId || !answers || typeof answers !== 'object') {
      return NextResponse.json({ error: 'lessonId and answers required' }, { status: 400 })
    }
    if (submissionId !== undefined && !uuidSchema.safeParse(submissionId).success) {
      return NextResponse.json({ error: 'submissionId must be a uuid' }, { status: 400 })
    }

    const { data: lesson, error: lessonError } = await supabaseAdmin
      .from('lessons')
      .select(
        'id, course_id, courses!lessons_course_id_fkey(id, status, instructor_id, institution_id, is_free, price)'
      )
      .eq('id', lessonId)
      .maybeSingle()
    // 22P02: the id is not a uuid, so it is nobody's lesson.
    if (lessonError && lessonError.code !== '22P02') throw new Error(lessonError.message)
    const course = lesson?.courses
    if (!lesson?.course_id || !course) {
      return NextResponse.json({ error: 'Lesson not found' }, { status: 404 })
    }
    const courseId = lesson.course_id

    // Read together, answered in order: whoever may not be here is told so
    // first, whatever the later reads came back with.
    const cover = needsCover(userId, course) ? readCourseCover(userId, courseId) : null
    const [mayRead, mayWork, isLocked, readQuiz, alreadySaved] = await Promise.all([
      early(Promise.resolve(cover).then((known) => maySeeCourse(userId, course, known ?? undefined))),
      early(canDoCourseWork(userId, courseId, course)),
      early(isLessonLocked(userId, lessonId, courseId, { course, cover })),
      early(readLessonQuiz(lessonId)),
      submissionId ? savedAttempt(userId, lessonId, submissionId) : null,
    ])

    if (!mayRead()) {
      return NextResponse.json({ error: 'No access to this course' }, { status: 403 })
    }
    // A graded attempt feeds lesson unlocking and the certificate, so it is
    // only recorded for people the lesson page would let in.
    if (!mayWork()) {
      return NextResponse.json({ error: 'Enrol in this course to take its quizzes' }, { status: 403 })
    }
    // Passing returns the correct answers and explanations, and counts towards
    // unlocking and the certificate. A quiz is only graded for a lesson the
    // learner has reached.
    if (isLocked()) {
      return NextResponse.json({ error: LESSON_LOCKED_MESSAGE }, { status: 403 })
    }
    if (alreadySaved) return alreadySaved

    const quizRow = readQuiz()
    if (!quizRow) {
      return NextResponse.json({ error: 'No quiz for this lesson' }, { status: 404 })
    }
    const questions = quizRow.questions
    if (version !== undefined && version !== quizVersion(questions)) {
      return NextResponse.json(
        { error: 'Your teacher has changed this quiz. Please choose your answers again.', code: QUIZ_CHANGED },
        { status: 409 }
      )
    }

    // Every question must be answered
    const unanswered = questions.filter((q: any, i: number) => {
      const qid = q.id || `q-${i}`
      return typeof answers[qid] !== 'number'
    })
    if (unanswered.length > 0) {
      return NextResponse.json(
        { error: `Answer all questions (${unanswered.length} missing)` },
        { status: 400 }
      )
    }

    // Grade
    let correctCount = 0
    const marked: GradedAnswer[] = questions.map((q: any, i: number) => {
      const qid = q.id || `q-${i}`
      const selected = answers[qid]
      const isCorrect = selected === q.correct_answer
      if (isCorrect) correctCount++
      return {
        question_id: qid,
        selected_answer: selected,
        correct_answer: q.correct_answer,
        is_correct: isCorrect,
        explanation: q.explanation || null,
      }
    })

    const score = Math.round((correctCount / questions.length) * 100)
    const passed = score >= quizRow.pass_percentage
    const results = passed ? marked : marked.map(withoutKey)

    const attempt = {
      user_id: userId,
      lesson_id: lessonId,
      course_id: courseId,
      score_percentage: score,
      passed,
      answers: results as unknown as Json,
    }
    let { error: insertError } = await supabaseAdmin
      .from('quiz_attempts')
      .insert(submissionId ? { ...attempt, submission_id: submissionId } : attempt)
    if (submissionId && hasNoSubmissionColumn(insertError)) {
      ;({ error: insertError } = await supabaseAdmin.from('quiz_attempts').insert(attempt))
    }
    // The same answers sent twice at the same moment: the other copy was saved first.
    if (submissionId && insertError?.code === '23505') {
      const first = await savedAttempt(userId, lessonId, submissionId)
      if (first) return first
    }
    if (insertError) {
      console.error('quiz attempt insert failed:', insertError)
      return NextResponse.json({ error: 'Failed to save attempt' }, { status: 500 })
    }

    // Instant XP on pass; the unique (user, source, ref) key means
    // retakes never double-award (best-effort, non-blocking)
    if (passed) {
      const xpRows = [
        { user_id: userId, source: 'quiz_pass', points: XP_VALUES.quiz_pass, ref_id: lessonId },
        ...(score === 100
          ? [{ user_id: userId, source: 'quiz_perfect', points: XP_VALUES.quiz_perfect, ref_id: lessonId }]
          : []),
      ]
      supabaseAdmin
        .from('xp_events')
        .upsert(xpRows, { onConflict: 'user_id,source,ref_id', ignoreDuplicates: true })
        .then(({ error }) => {
          if (error) console.log('xp award skipped:', error.message)
        })
    }

    // Keep cohort activity fresh (reports' at-risk flag reads this)
    supabaseAdmin
      .from('cohort_members')
      .update({ last_activity_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('status', 'active')
      .then(() => {})

    // A graded attempt is a study action: tick the streak (best-effort)
    supabaseAdmin
      .rpc('update_study_streak', { p_user_id: userId })
      .then(({ error }) => {
        if (error) console.log('streak update skipped:', error.message)
      })

    return graded(score, passed, results)
  } catch (error) {
    console.error('quiz grade error:', error)
    return NextResponse.json({ error: 'Failed to grade quiz' }, { status: 500 })
  }
}
