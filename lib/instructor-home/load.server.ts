import { supabaseAdmin } from '@/lib/supabase-admin'
import { getDefaultTerminology, type InstitutionVerticalType } from '@/lib/vertical-packs'
import { parseQuizQuestions } from '@/lib/quizzes/sanitize'
import { instructorSteps } from '@/lib/onboarding/instructor-steps'
import { recentChanges } from './changes'
import { readAll } from './paging'
import { summariseQuiz, type AttemptRow } from './quiz-summary'
import { buildLessonSequence, lessonStates, type LearnerFacts } from './states'
import type {
  HomeCourse,
  HomeSelected,
  InstructorHome,
  LearnerDetail,
  LessonDetail,
} from './types'

/**
 * Reads for the instructor's home page. Every function here uses the service
 * role, so every one of them checks who is asking before it reads a learner's
 * record: the course's own instructor, or a super admin. Nobody else.
 */

export class HomeError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404
  ) {
    super(message)
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEFAULT_PASS_MARK = 70
/** How many recent rows are enough to write six lines from. */
const RECENT_QUESTIONS = 6

const COURSE_COLUMNS =
  'id, title, slug, status, created_at, instructor_id, institution_id, lessons(count), course_enrollments(count)'

interface CourseRow {
  id: string
  title: string
  slug: string
  status: string | null
  created_at: string | null
  instructor_id: string
  institution_id: string | null
  lessons: { count: number }[]
  course_enrollments: { count: number }[]
}

/** A failed read is an error, never an empty list: "0 learners" must mean 0. */
function must<T>(result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message)
  return result.data
}

function mustRows<T>(result: { data: T[] | null; error: { message: string } | null }): T[] {
  return must(result) ?? []
}

function mustCount(result: { count: number | null; error: { message: string } | null }): number {
  if (result.error || result.count === null) throw new Error(result.error?.message ?? 'No count returned')
  return result.count
}

const toCourse = (row: CourseRow): HomeCourse => ({
  id: row.id,
  title: row.title,
  slug: row.slug,
  status: row.status === 'published' || row.status === 'archived' ? row.status : 'draft',
  createdAt: row.created_at,
  lessons: row.lessons[0]?.count ?? 0,
  learners: row.course_enrollments[0]?.count ?? 0,
})

/** Some accounts carry their email address as their name. It is not shown here. */
const showName = (name: string | null | undefined) => {
  const clean = (name ?? '').trim()
  return clean && !clean.includes('@') ? clean : 'Name not given'
}

/** The course, once we know this person may see its learners. */
async function courseFor(userId: string, courseId: string): Promise<CourseRow> {
  if (!UUID.test(courseId)) throw new HomeError('Not a course id', 400)
  const course = must(
    await supabaseAdmin.from('courses').select(COURSE_COLUMNS).eq('id', courseId).maybeSingle()
  ) as unknown as CourseRow | null
  if (!course) throw new HomeError('Course not found', 404)
  if (course.instructor_id !== userId) {
    const me = must(await supabaseAdmin.from('users').select('is_super_admin').eq('id', userId).maybeSingle())
    if (!me?.is_super_admin) throw new HomeError('Not your course', 403)
  }
  return course
}

/** The course learners touched last: a completion, a quiz attempt or a new enrolment. */
async function mostRecentlyActive(courseIds: string[]): Promise<string | null> {
  const [completion, attempt, enrolment] = await Promise.all([
    supabaseAdmin
      .from('user_progress')
      .select('course_id, completed_at')
      .in('course_id', courseIds)
      .not('completed_at', 'is', null)
      .order('completed_at', { ascending: false })
      .limit(1),
    supabaseAdmin
      .from('quiz_attempts')
      .select('course_id, created_at')
      .in('course_id', courseIds)
      .order('created_at', { ascending: false })
      .limit(1),
    supabaseAdmin
      .from('course_enrollments')
      .select('course_id, enrolled_at')
      .in('course_id', courseIds)
      .not('enrolled_at', 'is', null)
      .order('enrolled_at', { ascending: false })
      .limit(1),
  ])
  const latest = [
    ...mustRows(completion).map((r) => ({ id: r.course_id, at: r.completed_at ?? '' })),
    ...mustRows(attempt).map((r) => ({ id: r.course_id, at: r.created_at })),
    ...mustRows(enrolment).map((r) => ({ id: r.course_id, at: r.enrolled_at ?? '' })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1))
  return latest[0]?.id ?? null
}

async function wordsFor(institutionId: string | null): Promise<{ one: string; many: string }> {
  if (!institutionId) return { one: 'learner', many: 'learners' }
  const org = must(
    await supabaseAdmin.from('institutions').select('type, terminology_pack').eq('id', institutionId).maybeSingle()
  )
  const defaults = getDefaultTerminology((org?.type ?? 'other') as InstitutionVerticalType)
  const own = (org?.terminology_pack ?? {}) as { learner?: string; learner_plural?: string }
  return {
    one: (own.learner || defaults.learner).toLowerCase(),
    many: (own.learner_plural || defaults.learner_plural).toLowerCase(),
  }
}

async function readCourse(row: CourseRow): Promise<HomeSelected> {
  const course = toCourse(row)
  const [lessonRows, moduleRows, enrolments, words, unanswered] = await Promise.all([
    supabaseAdmin.from('lessons').select('id, title, lesson_order, module_id').eq('course_id', row.id).then(mustRows),
    supabaseAdmin.from('modules').select('id, title, order_index').eq('course_id', row.id).then(mustRows),
    readAll((from, to, first) =>
      supabaseAdmin
        .from('course_enrollments')
        .select('id, user_id, enrolled_at, users(full_name)', first ? { count: 'exact' } : undefined)
        .eq('course_id', row.id)
        .order('id')
        .range(from, to)
    ),
    wordsFor(row.institution_id),
    supabaseAdmin
      .from('lesson_questions')
      .select('user_id, lesson_id, created_at, users!lesson_questions_user_id_fkey(full_name)', { count: 'exact' })
      .eq('course_id', row.id)
      .is('answer', null)
      .neq('user_id', row.instructor_id)
      .order('created_at', { ascending: false })
      .limit(RECENT_QUESTIONS),
  ])
  const questions = mustCount(unanswered)
  const questionRows = mustRows(unanswered)

  const sequence = buildLessonSequence(lessonRows, moduleRows)
  const lessonIds = sequence.map((lesson) => lesson.id)
  const indexOf = new Map(lessonIds.map((id, i) => [id, i]))
  const enrolled = new Set(enrolments.map((e) => e.user_id))

  const [quizRows, completions, attempts] = lessonIds.length
    ? await Promise.all([
        supabaseAdmin
          .from('quizzes')
          .select('lesson_id, pass_percentage, questions')
          .in('lesson_id', lessonIds)
          .then(mustRows),
        readAll((from, to, first) =>
          supabaseAdmin
            .from('user_progress')
            .select('id, user_id, lesson_id, completed_at', first ? { count: 'exact' } : undefined)
            .in('lesson_id', lessonIds)
            .not('completed_at', 'is', null)
            .order('id')
            .range(from, to)
        ),
        readAll((from, to, first) =>
          supabaseAdmin
            .from('quiz_attempts')
            .select('id, user_id, lesson_id, passed', first ? { count: 'exact' } : undefined)
            .in('lesson_id', lessonIds)
            .order('id')
            .range(from, to)
        ),
      ])
    : [[], [], []]

  const passMarks = new Map<string, number>()
  for (const quiz of quizRows) {
    if (quiz.lesson_id && parseQuizQuestions(quiz.questions).length > 0) {
      passMarks.set(quiz.lesson_id, quiz.pass_percentage ?? DEFAULT_PASS_MARK)
    }
  }
  const quizLessons = new Set(passMarks.keys())

  const facts = new Map<string, LearnerFacts & { last: string | null }>()
  for (const user of enrolled) {
    facts.set(user, { completed: new Set(), passed: new Set(), attempted: new Set(), last: null })
  }
  // Rows from people who are not enrolled (a preview, someone who has left)
  // belong to no row of the register.
  for (const { user_id, lesson_id, completed_at } of completions) {
    const learner = facts.get(user_id)
    if (!learner) continue
    learner.completed.add(lesson_id)
    if (completed_at && (!learner.last || completed_at > learner.last)) learner.last = completed_at
  }
  for (const { user_id, lesson_id, passed } of attempts) {
    const learner = facts.get(user_id)
    if (!learner) continue
    learner.attempted.add(lesson_id)
    if (passed) learner.passed.add(lesson_id)
  }

  const learners = enrolments.map((enrolment) => {
    const learner = facts.get(enrolment.user_id)!
    return {
      id: enrolment.user_id,
      name: showName(enrolment.users?.full_name),
      ...lessonStates(sequence, quizLessons, learner),
      last: learner.last,
    }
  })

  const names = new Map(learners.map((learner) => [learner.id, learner.name]))
  for (const q of questionRows) if (!names.has(q.user_id)) names.set(q.user_id, showName(q.users?.full_name))

  const moduleTitles = new Map(moduleRows.map((m) => [m.id, m.title]))
  return {
    course,
    words,
    lessons: sequence.map((lesson) => ({
      id: lesson.id,
      title: lesson.title,
      module: (lesson.module_id && moduleTitles.get(lesson.module_id)) || null,
      passMark: passMarks.get(lesson.id) ?? null,
    })),
    learners,
    questions,
    changes: recentChanges({
      enrolments: enrolments.flatMap((e) => (e.enrolled_at ? [{ user: e.user_id, at: e.enrolled_at }] : [])),
      completions: completions.flatMap((c) =>
        c.completed_at && enrolled.has(c.user_id)
          ? [{ user: c.user_id, lesson: indexOf.get(c.lesson_id)!, at: c.completed_at }]
          : []
      ),
      questions: questionRows.flatMap((q) =>
        indexOf.has(q.lesson_id) ? [{ user: q.user_id, lesson: indexOf.get(q.lesson_id)!, at: q.created_at }] : []
      ),
      nameOf: (user) => names.get(user) ?? 'Name not given',
      finished: new Set(learners.filter((l) => l.next < 0 && lessonIds.length > 0).map((l) => l.id)),
    }),
  }
}

export async function loadInstructorHome(userId: string, courseId: string | null): Promise<InstructorHome> {
  const [ownRows, asked] = await Promise.all([
    supabaseAdmin
      .from('courses')
      .select(COURSE_COLUMNS)
      .eq('instructor_id', userId)
      .order('created_at', { ascending: false })
      .then((result) => must(result) as unknown as CourseRow[]),
    // Checked on the server for every id, whoever sent it.
    courseId ? courseFor(userId, courseId) : null,
  ])

  const ownIds = ownRows.map((course) => course.id)
  let chosen = asked
  if (!chosen && ownRows.length > 0) {
    const active = ownRows.length > 1 ? await mostRecentlyActive(ownIds) : null
    chosen =
      ownRows.find((course) => course.id === active) ??
      ownRows.find((course) => course.status === 'published') ??
      ownRows[0]
  }

  const [selected, questions, quizzes] = await Promise.all([
    chosen ? readCourse(chosen) : null,
    ownIds.length
      ? supabaseAdmin
          .from('lesson_questions')
          .select('id', { count: 'exact', head: true })
          .in('course_id', ownIds)
          .is('answer', null)
          .neq('user_id', userId)
          .then(mustCount)
      : 0,
    ownIds.length
      ? supabaseAdmin
          .from('quizzes')
          .select('id, lessons!inner(course_id)', { count: 'exact', head: true })
          .in('lessons.course_id', ownIds)
          .then(mustCount)
      : 0,
  ])

  const own = ownRows.map(toCourse)
  return {
    // A super admin looking at somebody else's course sees it in the list too.
    courses: chosen && !ownIds.includes(chosen.id) ? [toCourse(chosen), ...own] : own,
    questions,
    setup: instructorSteps({
      courses: own.length,
      lessons: own.reduce((sum, course) => sum + course.lessons, 0),
      quizzes,
      published: own.filter((course) => course.status === 'published').length,
      learners: own.reduce((sum, course) => sum + course.learners, 0),
    }),
    selected,
  }
}

/** One learner on one course: when they joined, what they completed, every quiz attempt. */
export async function loadLearnerDetail(
  userId: string,
  courseId: string,
  learnerId: string
): Promise<LearnerDetail> {
  await courseFor(userId, courseId)
  if (!UUID.test(learnerId)) throw new HomeError('Not a learner id', 400)

  const enrolment = must(
    await supabaseAdmin
      .from('course_enrollments')
      .select('enrolled_at')
      .eq('course_id', courseId)
      .eq('user_id', learnerId)
      .maybeSingle()
  )
  // Without this, an instructor could read anybody's record by their id.
  if (!enrolment) throw new HomeError('Not on this course', 404)

  const lessons = mustRows(await supabaseAdmin.from('lessons').select('id').eq('course_id', courseId)).map(
    (lesson) => lesson.id
  )
  if (lessons.length === 0) return { joined: enrolment.enrolled_at, completed: [], attempts: [] }

  const [completed, attempts] = await Promise.all([
    supabaseAdmin
      .from('user_progress')
      .select('lesson_id, completed_at')
      .eq('user_id', learnerId)
      .in('lesson_id', lessons)
      .not('completed_at', 'is', null)
      .then(mustRows),
    readAll((from, to, first) =>
      supabaseAdmin
        .from('quiz_attempts')
        .select('id, lesson_id, score_percentage, passed, created_at', first ? { count: 'exact' } : undefined)
        .eq('user_id', learnerId)
        .in('lesson_id', lessons)
        .order('id')
        .range(from, to)
    ),
  ])

  return {
    joined: enrolment.enrolled_at,
    completed: completed.flatMap((c) => (c.completed_at ? [{ lesson: c.lesson_id, at: c.completed_at }] : [])),
    attempts: attempts
      .map((a) => ({ lesson: a.lesson_id, score: a.score_percentage, passed: a.passed, at: a.created_at }))
      .sort((a, b) => (a.at < b.at ? 1 : -1)),
  }
}

/** One lesson's quiz results. No learner is named here. */
export async function loadLessonDetail(userId: string, courseId: string, lessonId: string): Promise<LessonDetail> {
  await courseFor(userId, courseId)
  if (!UUID.test(lessonId)) throw new HomeError('Not a lesson id', 400)

  const lesson = must(
    await supabaseAdmin.from('lessons').select('id').eq('id', lessonId).eq('course_id', courseId).maybeSingle()
  )
  if (!lesson) throw new HomeError('Lesson not found', 404)

  const [quiz, attempts] = await Promise.all([
    supabaseAdmin.from('quizzes').select('questions').eq('lesson_id', lessonId).limit(1).then(mustRows),
    readAll<AttemptRow & { id: string }>((from, to, first) =>
      supabaseAdmin
        .from('quiz_attempts')
        .select('id, user_id, score_percentage, passed, answers', first ? { count: 'exact' } : undefined)
        .eq('lesson_id', lessonId)
        .order('id')
        .range(from, to)
    ),
  ])
  return summariseQuiz(parseQuizQuestions(quiz[0]?.questions), attempts)
}
