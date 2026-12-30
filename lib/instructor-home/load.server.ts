import { supabaseAdmin } from '@/lib/supabase-admin'
import { getDefaultTerminology, type InstitutionVerticalType } from '@/lib/vertical-packs'
import { checkCourseAccess } from '@/lib/course-access'
import { getProgramLockForCourse } from '@/lib/access/program-sequence'
import { parseQuizQuestions } from '@/lib/quizzes/sanitize'
import { instructorSteps } from '@/lib/onboarding/instructor-steps'
import { COURSE_REFUSED } from '@/lib/api-refusals'
import { recentChanges } from './changes'
import { readAll } from './paging'
import { summariseQuiz, type AttemptRow } from './quiz-summary'
import { buildLessonSequence, lessonStates, type LearnerFacts } from './states'
import type {
  CourseList,
  CourseStatus,
  HomeCourse,
  HomeSelected,
  Inbox,
  InstructorHome,
  LearnerDetail,
  LessonDetail,
} from './types'

/**
 * Reads for the instructor's pages. Every function here uses the service role,
 * so two things hold for all of them:
 *
 *  - The caller has been through `requireActiveUser` (lib/api-auth.ts), and a
 *    course's learners are read only after `courseFor` has said that this
 *    person may see them: the course's own instructor, or a super admin.
 *  - "A learner" means the same everywhere: enrolled, not deleted, and not the
 *    course's own instructor trying it out.
 *
 * A failed read is an error, never an empty list or a 0.
 */

/** Who is asking, as `requireActiveUser` returns it. */
export interface Viewer {
  userId: string
  isSuperAdmin: boolean
}

export class HomeError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404,
    readonly code?: string
  ) {
    super(message)
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEFAULT_PASS_MARK = 70
const DELETED = 'soft_deleted'
/** How many recent questions are enough to write six lines from. */
const RECENT_QUESTIONS = 6
const INBOX_PAGE = 20

const COURSE_COLUMNS =
  'id, title, slug, status, created_at, cover_image_url, instructor_id, institution_id, lessons(count), course_enrollments(count)'

interface CourseRow {
  id: string
  title: string
  slug: string
  status: CourseStatus | null
  created_at: string | null
  cover_image_url: string | null
  instructor_id: string
  institution_id: string | null
  lessons: { count: number }[]
  course_enrollments: { count: number }[]
}

interface Failure {
  message: string
}

function must<T>(result: { data: T; error: Failure | null }): T {
  if (result.error) throw new Error(result.error.message)
  return result.data
}

function mustRows<T>(result: { data: T[] | null; error: Failure | null }): T[] {
  return must(result) ?? []
}

function mustCount(result: { count: number | null; error: Failure | null }): number {
  if (result.error || result.count === null) throw new Error(result.error?.message ?? 'No count returned')
  return result.count
}

/** For a figure the page can do without: null says "not known", and the page leaves it out. */
function orNull<T>(what: string, answer: Promise<T>): Promise<T | null> {
  return answer.catch((error) => {
    console.error(`instructor home: ${what} not read:`, error)
    return null
  })
}

const toCourse = (row: CourseRow, learners: number | null): HomeCourse => ({
  id: row.id,
  title: row.title,
  slug: row.slug,
  status: row.status ?? 'draft',
  createdAt: row.created_at,
  cover: row.cover_image_url || null,
  lessons: row.lessons[0]?.count ?? 0,
  learners,
})

/** Some accounts carry their email address as their name. It is not shown here. */
const showName = (name: string | null | undefined) => {
  const clean = (name ?? '').trim()
  return clean && !clean.includes('@') ? clean : 'Name not given'
}

/** The course, once we know this person may see its learners. */
async function courseFor(viewer: Viewer, courseId: string): Promise<CourseRow> {
  if (!UUID.test(courseId)) throw new HomeError('Not a course id', 400)
  const course = must(
    await supabaseAdmin.from('courses').select(COURSE_COLUMNS).eq('id', courseId).maybeSingle()
  ) as unknown as CourseRow | null
  if (!course) throw new HomeError('Course not found', 404)
  if (course.instructor_id !== viewer.userId && !viewer.isSuperAdmin) {
    throw new HomeError('Not your course', 403, COURSE_REFUSED)
  }
  return course
}

/** Newest first. */
async function coursesOf(viewer: Viewer): Promise<CourseRow[]> {
  const rows = await readAll((options) =>
    supabaseAdmin.from('courses').select(COURSE_COLUMNS, options).eq('instructor_id', viewer.userId)
  )
  return (rows as CourseRow[]).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
}

/** Everybody who is a learner on one course. The register, and nothing outside it, is about these people. */
const enrolmentsOf = (course: CourseRow) =>
  readAll((options) =>
    supabaseAdmin
      .from('course_enrollments')
      .select('id, user_id, enrolled_at, users!inner(full_name, status)', options)
      .eq('course_id', course.id)
      .neq('user_id', course.instructor_id)
      .neq('users.status', DELETED)
  )

/**
 * Questions from learners, for counting. A question belongs to the teacher of
 * the LESSON it was asked in. Its own course_id is not used anywhere: the
 * database lets the person asking write any course there. Somebody who has
 * since left the course has still asked, so enrolment is not looked at.
 */
const countQuestions = (courseIds: string[], instructorId: string) =>
  supabaseAdmin
    .from('lesson_questions')
    .select('id, lessons!inner(course_id), users!lesson_questions_user_id_fkey!inner(status)', {
      count: 'exact',
      head: true,
    })
    .in('lessons.course_id', courseIds)
    .neq('user_id', instructorId)
    .neq('users.status', DELETED)

/** The ones still without an answer. */
const waitingQuestions = (courseIds: string[], instructorId: string) =>
  countQuestions(courseIds, instructorId).is('answer', null).then(mustCount)

/** How many enrolments per course are not learners: deleted accounts, and the instructor's own. */
async function notLearners(courseIds: string[], instructorId: string): Promise<Map<string, number>> {
  const [deleted, own] = await Promise.all([
    readAll((options) =>
      supabaseAdmin
        .from('course_enrollments')
        .select('id, course_id, user_id, users!inner(status)', options)
        .in('course_id', courseIds)
        .eq('users.status', DELETED)
    ),
    readAll((options) =>
      supabaseAdmin
        .from('course_enrollments')
        .select('id, course_id, user_id', options)
        .in('course_id', courseIds)
        .eq('user_id', instructorId)
    ),
  ])
  const people = new Map<string, Set<string>>()
  for (const { course_id, user_id } of [...deleted, ...own]) {
    people.set(course_id, (people.get(course_id) ?? new Set()).add(user_id))
  }
  return new Map([...people].map(([course, users]) => [course, users.size]))
}

/** The list, from the instructor's own courses. Only the courses themselves are essential to it. */
async function listOf(viewer: Viewer, rows: CourseRow[]): Promise<CourseList> {
  const ids = rows.map((course) => course.id)
  if (ids.length === 0) {
    return {
      courses: [],
      questions: 0,
      setup: instructorSteps({ courses: 0, lessons: 0, quizzes: 0, published: 0, learners: 0 }),
    }
  }
  const [others, questions, quizzes] = await Promise.all([
    orNull('learner counts', notLearners(ids, viewer.userId)),
    orNull('question count', Promise.resolve(waitingQuestions(ids, viewer.userId))),
    orNull(
      'quiz count',
      Promise.resolve(
        supabaseAdmin
          .from('quizzes')
          .select('id, lessons!inner(course_id)', { count: 'exact', head: true })
          .in('lessons.course_id', ids)
          .then(mustCount)
      )
    ),
  ])
  const courses = rows.map((row) =>
    toCourse(row, others && (row.course_enrollments[0]?.count ?? 0) - (others.get(row.id) ?? 0))
  )
  return {
    courses,
    questions,
    setup:
      others && quizzes !== null
        ? instructorSteps({
            courses: courses.length,
            lessons: courses.reduce((sum, course) => sum + course.lessons, 0),
            quizzes,
            published: courses.filter((course) => course.status === 'published').length,
            learners: courses.reduce((sum, course) => sum + (course.learners ?? 0), 0),
          })
        : null,
  }
}

/** Courses, for the menu, the search and the course list. Reads no learner's record. */
export async function loadCourseList(viewer: Viewer): Promise<CourseList> {
  return listOf(viewer, await coursesOf(viewer))
}

/** The course learners touched last: a completion, a quiz attempt or a new enrolment. */
async function mostRecentlyActive(courseIds: string[], instructorId: string): Promise<string | null> {
  const [completion, attempt, enrolment] = await Promise.all([
    supabaseAdmin
      .from('user_progress')
      .select('course_id, completed_at, users!inner(status)')
      .in('course_id', courseIds)
      .neq('user_id', instructorId)
      .neq('users.status', DELETED)
      .not('completed_at', 'is', null)
      .order('completed_at', { ascending: false })
      .limit(1),
    supabaseAdmin
      .from('quiz_attempts')
      .select('course_id, created_at, users!inner(status)')
      .in('course_id', courseIds)
      .neq('user_id', instructorId)
      .neq('users.status', DELETED)
      .order('created_at', { ascending: false })
      .limit(1),
    supabaseAdmin
      .from('course_enrollments')
      .select('course_id, enrolled_at, users!inner(status)')
      .in('course_id', courseIds)
      .neq('user_id', instructorId)
      .neq('users.status', DELETED)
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

/**
 * Everything the register is drawn from, asked for in one go: no read here
 * waits for another. Progress and attempts are therefore selected by course,
 * and rows whose lesson is not one of this course's are dropped as they are
 * sorted (the two columns are separate in the database and can disagree).
 */
async function readCourse(row: CourseRow): Promise<HomeSelected> {
  const [lessonRows, moduleRows, quizRows, enrolments, words, asked, completions, passes, misses] = await Promise.all([
    readAll((options) =>
      supabaseAdmin.from('lessons').select('id, title, lesson_order, module_id', options).eq('course_id', row.id)
    ),
    readAll((options) =>
      supabaseAdmin.from('modules').select('id, title, order_index', options).eq('course_id', row.id)
    ),
    readAll((options) =>
      supabaseAdmin
        .from('quizzes')
        .select('id, lesson_id, pass_percentage, questions, lessons!inner(course_id)', options)
        .eq('lessons.course_id', row.id)
    ),
    enrolmentsOf(row),
    wordsFor(row.institution_id),
    supabaseAdmin
      .from('lesson_questions')
      .select(
        `user_id, lesson_id, created_at, lessons!inner(course_id),
         users!lesson_questions_user_id_fkey!inner(full_name, status)`,
        { count: 'exact' }
      )
      .eq('lessons.course_id', row.id)
      .is('answer', null)
      .neq('user_id', row.instructor_id)
      .neq('users.status', DELETED)
      .order('created_at', { ascending: false })
      .limit(RECENT_QUESTIONS),
    readAll((options) =>
      supabaseAdmin
        .from('user_progress')
        .select('id, user_id, lesson_id, completed_at', options)
        .eq('course_id', row.id)
        .not('completed_at', 'is', null)
    ),
    // Passes and misses separately: a pass is needed with its date, a miss
    // only as "tried", and the two are read side by side.
    readAll((options) =>
      supabaseAdmin
        .from('quiz_attempts')
        .select('id, user_id, lesson_id, created_at', options)
        .eq('course_id', row.id)
        .eq('passed', true)
    ),
    readAll((options) =>
      supabaseAdmin
        .from('quiz_attempts')
        .select('id, user_id, lesson_id', options)
        .eq('course_id', row.id)
        .eq('passed', false)
    ),
  ])
  const questions = mustCount(asked)
  const questionRows = mustRows(asked)

  const sequence = buildLessonSequence(lessonRows, moduleRows)
  const indexOf = new Map(sequence.map((lesson, i) => [lesson.id, i]))

  const passMarks = new Map<string, number>()
  for (const quiz of quizRows) {
    if (quiz.lesson_id && parseQuizQuestions(quiz.questions).length > 0) {
      passMarks.set(quiz.lesson_id, quiz.pass_percentage ?? DEFAULT_PASS_MARK)
    }
  }
  const quizLessons = new Set(passMarks.keys())

  interface Record extends LearnerFacts {
    completedAt: Map<string, string>
    passedAt: Map<string, string>
  }
  const records = new Map<string, Record>(
    enrolments.map((e) => [
      e.user_id,
      { completed: new Set(), passed: new Set(), attempted: new Set(), completedAt: new Map(), passedAt: new Map() },
    ])
  )
  /** The record a row belongs to; none for people and lessons outside this register. */
  const recordFor = (r: { user_id: string; lesson_id: string }) =>
    indexOf.has(r.lesson_id) ? records.get(r.user_id) : undefined

  for (const r of completions) {
    const record = recordFor(r)
    if (!record || !r.completed_at) continue
    record.completed.add(r.lesson_id)
    record.completedAt.set(r.lesson_id, r.completed_at)
  }
  for (const r of passes) {
    const record = recordFor(r)
    if (!record) continue
    record.attempted.add(r.lesson_id)
    record.passed.add(r.lesson_id)
    const earlier = record.passedAt.get(r.lesson_id)
    if (!earlier || r.created_at < earlier) record.passedAt.set(r.lesson_id, r.created_at)
  }
  for (const r of misses) recordFor(r)?.attempted.add(r.lesson_id)

  const finished = new Map<string, string>()
  const learners = enrolments.map((enrolment) => {
    const record = records.get(enrolment.user_id)!
    const states = lessonStates(sequence, quizLessons, record)
    if (states.next < 0 && sequence.length > 0) {
      const met = sequence.flatMap((lesson) => [
        record.completedAt.get(lesson.id) ?? '',
        ...(quizLessons.has(lesson.id) ? [record.passedAt.get(lesson.id) ?? ''] : []),
      ])
      finished.set(enrolment.user_id, met.sort()[met.length - 1])
    }
    const dates = [...record.completedAt.values()].sort()
    return {
      id: enrolment.user_id,
      name: showName(enrolment.users.full_name),
      ...states,
      last: dates[dates.length - 1] ?? null,
    }
  })

  const names = new Map(learners.map((learner) => [learner.id, learner.name]))
  for (const q of questionRows) if (!names.has(q.user_id)) names.set(q.user_id, showName(q.users.full_name))

  const moduleTitles = new Map(moduleRows.map((m) => [m.id, m.title]))
  return {
    course: { ...toCourse(row, learners.length), lessons: sequence.length },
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
      completions: [...records].flatMap(([user, record]) =>
        [...record.completedAt].map(([lesson, at]) => ({ user, lesson: indexOf.get(lesson)!, at }))
      ),
      questions: questionRows.flatMap((q) =>
        indexOf.has(q.lesson_id) ? [{ user: q.user_id, lesson: indexOf.get(q.lesson_id)!, at: q.created_at }] : []
      ),
      nameOf: (user) => names.get(user) ?? 'Name not given',
      finished,
    }),
  }
}

export async function loadInstructorHome(viewer: Viewer, courseId: string | null): Promise<InstructorHome> {
  const [ownRows, asked] = await Promise.all([
    coursesOf(viewer),
    // Checked on the server for every id, whoever sent it.
    courseId ? courseFor(viewer, courseId) : null,
  ])

  let chosen = asked
  if (!chosen && ownRows.length > 0) {
    const active =
      ownRows.length > 1
        ? await mostRecentlyActive(
            ownRows.map((course) => course.id),
            viewer.userId
          )
        : null
    chosen =
      ownRows.find((course) => course.id === active) ??
      ownRows.find((course) => course.status === 'published') ??
      ownRows[0]
  }

  const [selected, list] = await Promise.all([chosen ? readCourse(chosen) : null, listOf(viewer, ownRows)])
  return {
    ...list,
    // A super admin looking at somebody else's course sees it in the list too.
    courses:
      selected && !ownRows.some((course) => course.id === selected.course.id)
        ? [selected.course, ...list.courses]
        : list.courses,
    selected,
  }
}

/** One learner on one course: when they joined, what they completed, every quiz attempt. */
export async function loadLearnerDetail(viewer: Viewer, courseId: string, learnerId: string): Promise<LearnerDetail> {
  const course = await courseFor(viewer, courseId)
  if (!UUID.test(learnerId)) throw new HomeError('Not a learner id', 400)

  const enrolment = must(
    await supabaseAdmin
      .from('course_enrollments')
      .select('enrolled_at, users!inner(status)')
      .eq('course_id', courseId)
      .eq('user_id', learnerId)
      .neq('user_id', course.instructor_id)
      .neq('users.status', DELETED)
      .maybeSingle()
  )
  // Without this, an instructor could read anybody's record by their id.
  if (!enrolment) throw new HomeError('Not on this course', 404)

  const [lessons, completed, attempts, behind] = await Promise.all([
    readAll((options) =>
      supabaseAdmin.from('lessons').select('id', options).eq('course_id', courseId)
    ),
    readAll((options) =>
      supabaseAdmin
        .from('user_progress')
        .select('id, lesson_id, completed_at', options)
        .eq('course_id', courseId)
        .eq('user_id', learnerId)
        .not('completed_at', 'is', null)
    ),
    readAll((options) =>
        supabaseAdmin
          .from('quiz_attempts')
          .select('id, lesson_id, score_percentage, passed, created_at', options)
          .eq('course_id', courseId)
          .eq('user_id', learnerId)
    ),
    behindInProgramme(learnerId, courseId),
  ])
  const ours = new Set(lessons.map((lesson) => lesson.id))

  return {
    joined: enrolment.enrolled_at,
    completed: completed.flatMap((c) =>
      c.completed_at && ours.has(c.lesson_id) ? [{ lesson: c.lesson_id, at: c.completed_at }] : []
    ),
    attempts: attempts
      .filter((a) => ours.has(a.lesson_id))
      .map((a) => ({ lesson: a.lesson_id, score: a.score_percentage, passed: a.passed, at: a.created_at }))
      .sort((a, b) => (a.at < b.at ? 1 : -1)),
    behind,
  }
}

/**
 * The register is about this course's own lessons. A learner sponsored through
 * a programme can also be held back by a course that comes before this one;
 * the product works that out per person, the same way the lesson page does.
 */
async function behindInProgramme(learnerId: string, courseId: string): Promise<string | null> {
  const access = await checkCourseAccess(supabaseAdmin, learnerId, courseId)
  if (access.accessType !== 'cohort_sponsored') return null
  const { locked, blocking } = await getProgramLockForCourse(learnerId, courseId)
  return locked ? (blocking?.title ?? 'an earlier course') : null
}

/** One lesson's quiz results, for the people in the register. No learner is named here. */
export async function loadLessonDetail(viewer: Viewer, courseId: string, lessonId: string): Promise<LessonDetail> {
  const course = await courseFor(viewer, courseId)
  if (!UUID.test(lessonId)) throw new HomeError('Not a lesson id', 400)

  const lesson = must(
    await supabaseAdmin.from('lessons').select('id').eq('id', lessonId).eq('course_id', courseId).maybeSingle()
  )
  if (!lesson) throw new HomeError('Lesson not found', 404)

  const [quiz, enrolments, attempts] = await Promise.all([
    supabaseAdmin
      .from('quizzes')
      .select('questions, created_at, updated_at')
      .eq('lesson_id', lessonId)
      .limit(1)
      .then(mustRows),
    enrolmentsOf(course),
    readAll<AttemptRow & { id: string }>((options) =>
      supabaseAdmin
        .from('quiz_attempts')
        .select('id, user_id, score_percentage, passed, answers, created_at', options)
        .eq('course_id', courseId)
        .eq('lesson_id', lessonId)
    ),
  ])
  const learners = new Set(enrolments.map((e) => e.user_id))
  return summariseQuiz(
    parseQuizQuestions(quiz[0]?.questions),
    quiz[0]?.updated_at ?? quiz[0]?.created_at ?? null,
    attempts.filter((attempt) => learners.has(attempt.user_id))
  )
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/

/**
 * The questions inbox, a page at a time, from the database: the unanswered
 * ones first asked first, or the answered ones last asked first. One course,
 * or all of the instructor's own.
 *
 * Both lists go by when the question was asked, the one date every question
 * has (`answered_at` can be missing). A page starts after the last question the
 * browser has, not at a row number: answering takes questions out of the
 * unanswered list, and counting rows would then skip as many as were answered.
 */
export async function loadInbox(
  viewer: Viewer,
  { courseId, answered, after }: { courseId: string | null; answered: boolean; after: string | null }
): Promise<Inbox> {
  const course = courseId ? await courseFor(viewer, courseId) : null
  const courseIds = course ? [course.id] : (await coursesOf(viewer)).map((row) => row.id)
  if (courseIds.length === 0) return { questions: [], waiting: 0, answered: 0, after: null }
  const instructorId = course?.instructor_id ?? viewer.userId

  let page = supabaseAdmin
    .from('lesson_questions')
    .select(
      `id, question, answer, answered_at, created_at,
       lessons!inner(title, course_id, courses!inner(title)),
       users!lesson_questions_user_id_fkey!inner(full_name, status)`
    )
    .in('lessons.course_id', courseIds)
    .neq('user_id', instructorId)
    .neq('users.status', DELETED)
  page = answered ? page.not('answer', 'is', null) : page.is('answer', null)
  if (after) {
    const [at, id] = after.split('~')
    if (!TIMESTAMP.test(at) || !UUID.test(id ?? '')) throw new HomeError('Not a place in the list', 400)
    const past = answered ? 'lt' : 'gt'
    page = page.or(`created_at.${past}."${at}",and(created_at.eq."${at}",id.${past}.${id})`)
  }

  const [rows, waiting, done] = await Promise.all([
    page
      .order('created_at', { ascending: !answered })
      .order('id', { ascending: !answered })
      .limit(INBOX_PAGE + 1)
      .then(mustRows),
    waitingQuestions(courseIds, instructorId),
    countQuestions(courseIds, instructorId).not('answer', 'is', null).then(mustCount),
  ])

  const shown = rows.slice(0, INBOX_PAGE)
  const last = shown[shown.length - 1]
  return {
    questions: shown.map((row) => ({
      id: row.id,
      question: row.question,
      askedAt: row.created_at,
      name: showName(row.users.full_name),
      course: { id: row.lessons.course_id ?? '', title: row.lessons.courses.title },
      lesson: row.lessons.title,
      answer: row.answer,
      answeredAt: row.answered_at,
    })),
    waiting,
    answered: done,
    after: rows.length > INBOX_PAGE && last ? `${last.created_at}~${last.id}` : null,
  }
}
