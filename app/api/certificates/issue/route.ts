import { NextRequest, NextResponse } from 'next/server'
import { insertWithFreshNumber } from '@/lib/certificate-number'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { canDoCourseWork } from '@/lib/access/course-entitlement'
import { buildLessonSequence } from '@/lib/lesson-gating'
import { readQuizzesOfLessons } from '@/lib/quizzes/sanitize'

/**
 * Server-side certificate issuance.
 *
 * Replaces the old client-side insert: the browser could previously write
 * any grade/course directly to `certificates`. This route re-verifies the
 * completion requirements with the service role before issuing:
 *   1. course exists and is published
 *   2. no certificate already exists for (user, course)
 *   3. every lesson of the course is completed (user_progress.completed_at)
 *   4. every quiz of the course is passed, by the pass mark its teacher gave it
 *
 * The grade is the average, over the quizzes, of the learner's best passing
 * score in each. Failed attempts never lower it.
 *
 * Responses use stable `code` values the client maps to its modals.
 */
export async function POST(request: NextRequest) {
  try {
    return await issue(request)
  } catch (error) {
    console.error('Certificate issuance error:', error)
    return NextResponse.json({ code: 'issuance_failed' }, { status: 500 })
  }
}

/** The certificate this learner has for the course already. */
async function existingCertificate(userId: string, courseId: string) {
  const { data, error } = await supabaseAdmin
    .from('certificates')
    .select('id')
    .eq('user_id', userId)
    .eq('course_id', courseId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data && NextResponse.json({ code: 'already_exists', certificate_id: data.id })
}

async function issue(request: NextRequest): Promise<NextResponse> {
  // Authenticate the caller from the bearer token.
  const authHeader = request.headers.get('authorization')
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
  if (!token) {
    return NextResponse.json({ code: 'unauthorized' }, { status: 401 })
  }

  const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
  if (authError || !user) {
    return NextResponse.json({ code: 'unauthorized' }, { status: 401 })
  }

  const body = await request.json().catch(() => ({}))
  const courseId = typeof body.course_id === 'string' ? body.course_id : null
  if (!courseId) {
    return NextResponse.json({ code: 'invalid_request' }, { status: 400 })
  }

  // Course must exist and be published.
  const { data: course, error: courseError } = await supabaseAdmin
    .from('courses')
    .select('id, title, status')
    .eq('id', courseId)
    .single()

  if (courseError || !course || course.status !== 'published') {
    return NextResponse.json({ code: 'course_not_found' }, { status: 404 })
  }

  // Only someone who was let into the course can earn its certificate.
  // Progress rows alone are not proof of that: the database lets any signed-in
  // person write progress for a public course.
  if (!(await canDoCourseWork(user.id, course.id))) {
    return NextResponse.json({ code: 'not_enrolled' }, { status: 403 })
  }

  // Already issued?
  const already = await existingCertificate(user.id, course.id)
  if (already) return already

  // All lessons completed?
  const { data: lessons, error: lessonsError } = await supabaseAdmin
    .from('lessons')
    .select('id, title, slug, lesson_order, module_id')
    .eq('course_id', course.id)

  if (lessonsError) throw new Error(lessonsError.message)
  if (lessons.length === 0) {
    return NextResponse.json({ code: 'course_not_found' }, { status: 404 })
  }

  const lessonIds = lessons.map((l) => l.id)

  const { data: progress, error: progressError } = await supabaseAdmin
    .from('user_progress')
    .select('lesson_id')
    .eq('user_id', user.id)
    .eq('course_id', course.id)
    .not('completed_at', 'is', null)
  if (progressError) throw new Error(progressError.message)

  const completedIds = new Set(progress.map((p) => p.lesson_id))
  const completedCount = lessonIds.filter((id) => completedIds.has(id)).length

  if (completedCount < lessonIds.length) {
    return NextResponse.json({
      code: 'incomplete_lessons',
      completed: completedCount,
      total: lessonIds.length,
    })
  }

  // Every quiz passed? `passed` was decided by the quiz's own pass mark when it
  // was handed in, and is what opened the lessons after it.
  const quizzes = await readQuizzesOfLessons(lessonIds)
  let grade = 100

  if (quizzes.size > 0) {
    const { data: attempts, error: attemptsError } = await supabaseAdmin
      .from('quiz_attempts')
      .select('lesson_id, score_percentage')
      .eq('user_id', user.id)
      .in('lesson_id', [...quizzes.keys()])
      .eq('passed', true)
    if (attemptsError) throw new Error(attemptsError.message)

    const best = new Map<string, number>()
    for (const { lesson_id, score_percentage } of attempts) {
      best.set(lesson_id, Math.max(best.get(lesson_id) ?? 0, score_percentage))
    }

    if (best.size < quizzes.size) {
      const { data: modules } = await supabaseAdmin.from('modules').select('id, order_index').eq('course_id', course.id)
      const outstanding = buildLessonSequence(lessons, modules ?? [])
        .filter((lesson) => quizzes.has(lesson.id) && !best.has(lesson.id))
        .map((lesson) => ({ ...quizzes.get(lesson.id)!, lesson_title: lesson.title, lesson_slug: lesson.slug }))
      return NextResponse.json({ code: 'quizzes_required', outstanding })
    }

    grade = Math.round([...best.values()].reduce((sum, score) => sum + score, 0) / best.size)
  }

  // Issue.
  const now = new Date().toISOString()

  const { data: newCert, error: certError } = await insertWithFreshNumber(course.title, (certificateNumber) =>
    supabaseAdmin
      .from('certificates')
      .insert({
        user_id: user.id,
        course_id: course.id,
        certificate_number: certificateNumber,
        grade_percentage: grade,
        issued_at: now,
        completion_date: now,
      })
      .select()
      .single()
  )

  if (certError) {
    // Pressed twice: the other press saved it first.
    const saved = certError.code === '23505' ? await existingCertificate(user.id, course.id) : null
    if (saved) return saved
    throw new Error(certError.message)
  }

  await supabaseAdmin
    .from('course_enrollments')
    .update({ progress_percentage: 100, completed_at: now })
    .eq('user_id', user.id)
    .eq('course_id', course.id)

  return NextResponse.json({ code: 'issued', certificate: newCert })
}
