import { supabaseAdmin } from '@/lib/supabase-admin'
import { givenByCohort, mayGoOnLearning } from '@/lib/access/course-open.server'
import { followsProgramOrder, needsCover, programsInPlay, readCourseCover } from '@/lib/access/course-cover.server'
import { getProgramLockForCourse } from '@/lib/access/program-sequence'
import { buildLessonSequence, lessonToContinue } from '@/lib/lesson-gating'
import { parseQuizQuestions } from '@/lib/quizzes/sanitize'

export interface Resume {
  course_id: string
  course_title: string
  course_slug: string
  lesson_title: string
  lesson_slug: string
  href: string
  completed_lessons: number
  total_lessons: number
}

/** Courses looked at before giving up: the first is nearly always the one. */
const MOST = 5

const must = <T>({ data, error }: { data: T; error: { message: string } | null }): NonNullable<T> => {
  if (error || data === null || data === undefined) throw new Error(error?.message ?? 'No answer')
  return data
}

/**
 * The lesson a learner goes on with: in the course they worked in last, or else
 * the newest one that is not finished. Never a lesson that is still locked, or
 * a course they may not open any more. Null when nothing is left to do; throws
 * when it could not be read.
 */
export async function resumeFor(userId: string): Promise<Resume | null> {
  const [enrolments, last] = await Promise.all([
    supabaseAdmin
      .from('course_enrollments')
      .select('course_id, progress_percentage')
      .eq('user_id', userId)
      .order('enrolled_at', { ascending: false })
      .then(must),
    supabaseAdmin
      .from('user_progress')
      .select('course_id')
      .eq('user_id', userId)
      .not('completed_at', 'is', null)
      .order('completed_at', { ascending: false })
      .limit(1)
      .then(must),
  ])

  const order = (one: (typeof enrolments)[number]) => {
    const progress = one.progress_percentage ?? 0
    if (one.course_id === last[0]?.course_id) return 0
    return progress > 0 && progress < 100 ? 1 : progress === 0 ? 2 : 3
  }
  const courseIds = [...enrolments].sort((a, b) => order(a) - order(b)).map((one) => one.course_id)

  for (const courseId of courseIds.slice(0, MOST)) {
    const found = await nextIn(userId, courseId)
    if (found) return found
  }
  return null
}

/**
 * A learner presses "Start" on a course of their cohort. As with today's lesson
 * (startToday), being in the cohort is what entitles them, so a course they
 * have not enrolled in yet is not a page they are sent away to first. Nobody is
 * newly enrolled for a cohort that is over, or that they are no longer in. Returns
 * the lesson to open, worked out now and not when the page was made; null when
 * there is none they can open.
 */
export async function startCourse(userId: string, courseId: string): Promise<string | null> {
  const next = await nextIn(userId, courseId)
  if (!next) return null
  const enrolled = must(
    await supabaseAdmin.from('course_enrollments').select('id').eq('user_id', userId).eq('course_id', courseId).limit(1)
  )
  if (enrolled.length === 0) {
    if (!(await givenByCohort(userId, courseId))) return null
    const { error } = await supabaseAdmin
      .from('course_enrollments')
      .upsert({ user_id: userId, course_id: courseId, progress_percentage: 0 }, { onConflict: 'user_id,course_id', ignoreDuplicates: true })
    if (error) throw new Error(error.message)
  }
  return next.href
}

async function nextIn(userId: string, courseId: string): Promise<Resume | null> {
  const [courses, lessons, modules, progress] = await Promise.all([
    supabaseAdmin
      .from('courses')
      .select('id, title, slug, status, instructor_id, institution_id, is_free, price')
      .eq('id', courseId)
      .then(must),
    supabaseAdmin.from('lessons').select('id, title, slug, lesson_order, module_id').eq('course_id', courseId).then(must),
    supabaseAdmin.from('modules').select('id, order_index').eq('course_id', courseId).then(must),
    supabaseAdmin
      .from('user_progress')
      .select('lesson_id')
      .eq('user_id', userId)
      .eq('course_id', courseId)
      .not('completed_at', 'is', null)
      .then(must),
  ])
  const course = courses[0]
  if (!course || lessons.length === 0) return null

  // A quiz holds somebody up only on a lesson they have done.
  const doneIds = progress.map((one) => one.lesson_id)
  const [quizzes, passes] = doneIds.length
    ? await Promise.all([
        supabaseAdmin.from('quizzes').select('lesson_id, questions').in('lesson_id', doneIds).then(must),
        supabaseAdmin
          .from('quiz_attempts')
          .select('lesson_id')
          .eq('user_id', userId)
          .eq('passed', true)
          .in('lesson_id', doneIds)
          .then(must),
      ])
    : [[], []]

  const done = new Set(doneIds)
  const next = lessonToContinue(
    buildLessonSequence(lessons, modules),
    done,
    new Set(quizzes.filter((quiz) => parseQuizQuestions(quiz.questions).length > 0).map((quiz) => quiz.lesson_id ?? '')),
    new Set(passes.map((attempt) => attempt.lesson_id))
  )
  if (!next) return null
  // Read once, for whether they may go on and for whether another course comes first.
  const cover = needsCover(userId, course) ? await readCourseCover(userId, courseId) : null
  if (!(await mayGoOnLearning(userId, course, cover ?? undefined))) return null
  if (followsProgramOrder(userId, course, cover) && (await getProgramLockForCourse(userId, courseId, programsInPlay(cover))).locked) return null

  return {
    course_id: course.id,
    course_title: course.title,
    course_slug: course.slug,
    lesson_title: next.title,
    lesson_slug: next.slug,
    href: `/courses/${course.slug}/lessons/${next.slug}`,
    completed_lessons: lessons.filter(({ id }) => done.has(id)).length,
    total_lessons: lessons.length,
  }
}
