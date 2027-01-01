import { noteLessonOpened } from '@/lib/cohorts/today.server'
import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { mayGoOnLearning, maySeeCourse, must } from '@/lib/access/course-open.server'
import { accessTypeOf, needsCover, programsInPlay, readCourseCover } from '@/lib/access/course-cover.server'
import { extractBearerToken } from '@/lib/validations'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { classworkPupil } from '@/lib/classwork.server'
import { getLessonQuiz, getQuizLessonIds } from '@/lib/quizzes/sanitize'
import { getProgramLockForCourse } from '@/lib/access/program-sequence'
import { LESSON_BODY_COLUMNS, LESSON_OUTLINE_COLUMNS, stripLessonBody } from '@/lib/access/lesson-payload'
import { buildLessonSequence, computeLockMap } from '@/lib/lesson-gating'

/**
 * GET /api/learner/lesson-data?courseSlug=&lessonSlug=
 *
 * Consolidated lesson-viewer loader. Replaces the 5-stage browser waterfall
 * (course -> [enrollment, lessons, modules, progress] -> [notes, attempts,
 * session] -> access -> quiz) with token-verified, parallel service-role
 * reads returning one payload.
 *
 * Only the opened lesson's body and quiz are read. A class opening a lesson
 * together used to read the whole course, every text and every question bank,
 * once for each pupil.
 *
 * A read that fails is an error, which the page answers with "Try again". It is
 * never taken for "no such lesson" or "nothing completed yet", which would send
 * a pupil out of a lesson they may open.
 *
 * Identity comes from the token only. The sanitized quiz is produced by the
 * shared getLessonQuiz helper, so correct answers/explanations
 * never enter this payload. Grading still happens in /api/quizzes/grade.
 */
export async function GET(request: NextRequest) {
  try {
    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) return ApiErrors.unauthorized()

    const pupil = await classworkPupil(request, token)
    if ('refusal' in pupil) return pupil.refusal
    const { userId } = pupil

    const { searchParams } = new URL(request.url)
    const courseSlug = searchParams.get('courseSlug')
    const lessonSlug = searchParams.get('lessonSlug')
    if (!courseSlug || !lessonSlug) {
      return ApiErrors.badRequest('courseSlug and lessonSlug required')
    }

    // Stage 1: resolve the course by slug.
    const course = must(await supabaseAdmin
      .from('courses')
      .select('id, title, slug, status, instructor_id, institution_id, is_free, price, instructor:users!courses_instructor_id_fkey(full_name)')
      .eq('slug', courseSlug)
      .maybeSingle())

    if (!course) {
      return NextResponse.json({ error: 'Course not found', code: 'course_not_found' }, { status: 404 })
    }

    const isInstructor = course.instructor_id === userId

    // Stage 2: everything that only needs the course id, in parallel.
    const [lessonsRes, modulesRes, enrollmentRes, progressRes, cover] = await Promise.all([
      supabaseAdmin.from('lessons').select(LESSON_OUTLINE_COLUMNS).eq('course_id', course.id).order('lesson_order'),
      supabaseAdmin
        .from('modules')
        .select('id, course_id, title, description, order_index')
        .eq('course_id', course.id)
        .order('order_index', { ascending: true }),
      isInstructor
        ? Promise.resolve({ data: { id: 'instructor' }, error: null })
        : supabaseAdmin
            .from('course_enrollments')
            .select('id')
            .eq('user_id', userId)
            .eq('course_id', course.id)
            .maybeSingle(),
      supabaseAdmin
        .from('user_progress')
        .select('lesson_id, completed_at')
        .eq('user_id', userId)
        .eq('course_id', course.id)
        .not('completed_at', 'is', null),
      needsCover(userId, course) ? readCourseCover(userId, course.id) : null,
    ])

    // Teaching material goes only to the people the lesson page will show it
    // to: the instructor and enrolled learners. Enrolling is gated by the
    // database, so anyone else gets the outline and the page's "Enrollment
    // Required" screen, never the lesson bodies or the quiz.
    const enrolled = !!must(enrollmentRes)
    const canView = isInstructor || (enrolled && (await mayGoOnLearning(userId, course, cover ?? undefined)))
    if (!canView && !(await maySeeCourse(userId, course, cover ?? undefined))) {
      return NextResponse.json({ error: 'Course not found', code: 'course_not_found' }, { status: 404 })
    }

    // Only the lesson being opened travels with its body. The other lessons
    // are there for the sidebar and Previous/Next, which use titles and order
    // only. Sending every lesson's text and files made opening one lesson as
    // heavy as downloading the whole course, and put lessons that are still
    // locked into the browser.
    // The lesson being opened is the first one with this slug, which is also
    // the one the page picks. It is matched by id from here on: slugs are not
    // unique within a course, and a second lesson sharing the slug must not
    // ride along with its body.
    const outline = must(lessonsRes) ?? []
    const modules = must(modulesRes) ?? []
    const completedLessonIds = (must(progressRes) ?? []).map((p) => p.lesson_id)
    const opened = outline.find((l) => l.slug === lessonSlug)
    if (!opened) {
      return NextResponse.json({ error: 'Lesson not found', code: 'lesson_not_found' }, { status: 404 })
    }

    const lessonIds = outline.map((l) => l.id)

    // Stage 3: reads that need the current lesson / full lesson id set.
    const [bodyRes, notesRes, attemptsRes, quiz, quizLessonIds, programLock] = await Promise.all([
      canView
        ? supabaseAdmin.from('lessons').select(LESSON_BODY_COLUMNS).eq('id', opened.id).maybeSingle()
        : { data: null, error: null },
      supabaseAdmin
        .from('lesson_notes')
        .select('*')
        .eq('lesson_id', opened.id)
        .eq('user_id', userId)
        .maybeSingle(),
      supabaseAdmin
        .from('quiz_attempts')
        .select('lesson_id, passed')
        .eq('user_id', userId)
        .in('lesson_id', lessonIds),
      canView ? getLessonQuiz(opened.id) : null,
      getQuizLessonIds(lessonIds),
      // Program sequencing: mirror /api/courses/[id]/access - only a
      // cohort-sponsored course can be sequence-locked. Instructors bypass.
      !isInstructor && accessTypeOf(course, cover) === 'cohort_sponsored'
        ? getProgramLockForCourse(userId, course.id, programsInPlay(cover))
        : { locked: false, blocking: null },
    ])
    const attempts = must(attemptsRes) ?? []
    const body = must(bodyRes)

    // The locks the lesson page draws are enforced here as well. The page
    // works them out from this payload and sends a learner away from a locked
    // lesson, but by then the lesson's text, files and quiz had already been
    // delivered. Same inputs and the same function as the page, so the two
    // cannot disagree: a lesson is open once it is completed, or once every
    // lesson before it is completed and its quiz passed. A course still locked
    // behind an earlier course in the learner's program counts as locked too.
    // Instructors are never locked.
    const lockMap = computeLockMap(
      buildLessonSequence(outline, modules),
      new Set(completedLessonIds),
      new Set(quizLessonIds),
      new Set(attempts.filter((a) => a.passed).map((a) => a.lesson_id))
    )
    const lessonLocked = !isInstructor && (programLock.locked || !!lockMap.get(opened.id)?.locked)
    const lessons = outline.map((l) =>
      l.id === opened.id && body && !lessonLocked ? { ...l, ...body } : stripLessonBody(l)
    )

    // The class's teacher sees how many have today's lesson open.
    if (!isInstructor && !lessonLocked && body) noteLessonOpened(userId, opened.id)

    const notesData = must(notesRes)
    const noteText = notesData
      ? notesData.notes || notesData.content || ''
      : ''

    return apiSuccess({
      course: {
        id: course.id,
        title: course.title,
        slug: course.slug,
        instructor_id: course.instructor_id,
        instructor: course.instructor,
      },
      isInstructor,
      enrollment: enrolled,
      lessons,
      modules,
      completedLessonIds,
      notes: notesData ? { id: notesData.id, content: noteText, updated_at: notesData.updated_at } : null,
      quiz: canView && !lessonLocked ? quiz : null,
      quizLessonIds,
      attempts,
      programLock: programLock.locked
        ? { title: programLock.blocking?.title || '', slug: programLock.blocking?.slug || '' }
        : null,
    })
  } catch (error) {
    console.error('lesson-data error:', error)
    return ApiErrors.internal('Failed to load lesson')
  }
}
