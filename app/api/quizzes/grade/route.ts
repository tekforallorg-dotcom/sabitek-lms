import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { XP_VALUES } from '@/lib/gamification/xp'
import { canAccessCourseContent } from '@/lib/access/course-tenancy'
import { canDoCourseWork } from '@/lib/access/course-entitlement'
import { isLessonLocked, LESSON_LOCKED_MESSAGE } from '@/lib/access/lesson-open'

function parseQuestions(raw: unknown): any[] {
  let qs = raw
  if (typeof qs === 'string') {
    try {
      qs = JSON.parse(qs)
    } catch {
      qs = []
    }
  }
  return Array.isArray(qs) ? qs : []
}

/**
 * Server-side quiz grading. The browser never sees correct answers before
 * submission and cannot assert `passed` - the score, pass verdict, and the
 * quiz_attempts row (which drives lesson gating and certificates) are all
 * computed and written here with the service role.
 */
export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization') || ''
    const token = authHeader.replace(/^Bearer\s+/i, '')
    if (!token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const { data: userData, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !userData?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const userId = userData.user.id

    const body = await request.json()
    const { lessonId, answers } = body as { lessonId?: string; answers?: Record<string, number> }
    if (!lessonId || !answers || typeof answers !== 'object') {
      return NextResponse.json({ error: 'lessonId and answers required' }, { status: 400 })
    }

    const { data: lesson } = await supabaseAdmin
      .from('lessons')
      .select('id, course_id')
      .eq('id', lessonId)
      .single()
    if (!lesson || !lesson.course_id) {
      return NextResponse.json({ error: 'Lesson not found' }, { status: 404 })
    }
    const courseId = lesson.course_id
    if (!(await canAccessCourseContent(userId, courseId))) {
      return NextResponse.json({ error: 'No access to this course' }, { status: 403 })
    }
    // A graded attempt feeds lesson unlocking and the certificate, so it is
    // only recorded for people the lesson page would let in.
    if (!(await canDoCourseWork(userId, courseId))) {
      return NextResponse.json({ error: 'Enrol in this course to take its quizzes' }, { status: 403 })
    }
    // Grading returns the correct answers and explanations, and a pass counts
    // towards unlocking and the certificate. A quiz is only graded for a
    // lesson the learner has reached.
    if (await isLessonLocked(userId, lessonId, courseId)) {
      return NextResponse.json({ error: LESSON_LOCKED_MESSAGE }, { status: 403 })
    }

    const { data: quizRow } = await supabaseAdmin
      .from('quizzes')
      .select('id, pass_percentage, questions')
      .eq('lesson_id', lessonId)
      .single()
    const questions = parseQuestions(quizRow?.questions)
    if (!quizRow || questions.length === 0) {
      return NextResponse.json({ error: 'No quiz for this lesson' }, { status: 404 })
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
    const results = questions.map((q: any, i: number) => {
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
    const passed = score >= (quizRow.pass_percentage ?? 70)

    const { error: insertError } = await supabaseAdmin.from('quiz_attempts').insert({
      user_id: userId,
      lesson_id: lessonId,
      course_id: courseId,
      score_percentage: score,
      passed,
      answers: results,
    })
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

    return NextResponse.json({
      score,
      passed,
      correctAnswers: correctCount,
      totalQuestions: questions.length,
      results,
    })
  } catch (error) {
    console.error('quiz grade error:', error)
    return NextResponse.json({ error: 'Failed to grade quiz' }, { status: 500 })
  }
}
