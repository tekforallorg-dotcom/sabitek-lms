import { supabaseAdmin } from '@/lib/supabase-admin'
import { getDefaultTerminology, type InstitutionVerticalType } from '@/lib/vertical-packs'
import { parseQuizQuestions } from '@/lib/quizzes/sanitize'
import { instructorSteps } from '@/lib/onboarding/instructor-steps'
import { COURSE_REFUSED } from '@/lib/api-refusals'
import { INBOX_PAGE } from './inbox'
import { readAll } from './paging'
import { buildLessonSequence, lessonStates, type LearnerFacts } from './states'
import type {
  CourseList,
  CourseStatus,
  HomeCourse,
  HomeSelected,
  Inbox,
  InstructorHome,
} from './types'

/**
 * Reads for the instructor's pages. Every function here uses the service role,
 * so two things hold for all of them:
 *
 *  - The caller has been through `requireActiveUser` (lib/api-auth.ts), and a
 *    course's learners are read only after `courseFor` has said that it is this
 *    person's own. That goes for super admins too: these are a teacher's pages,
 *    and the list, the figures and the inbox all cover the same courses.
 *  - "A learner" means the same everywhere: enrolled, not deleted, and not the
 *    course's own instructor trying it out.
 *
 * A failed read is an error, never an empty list or a 0.
 */

/** Who is asking, as `requireActiveUser` returns it. */
export interface Viewer {
  userId: string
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
const DELETED = 'soft_deleted'
/** Far more than anybody reads. The database answers 1,000 rows at a time. */
const INBOX_MOST = 10_000
const ROWS_AT_ONCE = 1_000

const COURSE_COLUMNS =
  'id, title, slug, status, created_at, cover_image_url, instructor_id, institution_id, lessons(count), course_enrollments(count)'

export interface CourseRow {
  id: string
  title: string
  slug: string
  status: CourseStatus | null
  created_at: string | null
  cover_image_url: string | null
  instructor_id: string
  institution_id: string | null
  lessons: { count: number }[] | null
  course_enrollments: { count: number }[] | null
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
  school: row.institution_id !== null,
  cover: row.cover_image_url || null,
  lessons: countIn(row.lessons),
  learners,
})

/** A count that came inside another row. Null, and never 0, when it is not there. */
const countIn = (counted: { count: number }[] | null | undefined): number | null =>
  typeof counted?.[0]?.count === 'number' ? counted[0].count : null

/** Some accounts carry their email address as their name. It is not shown here. */
const showName = (name: string | null | undefined) => {
  const clean = (name ?? '').trim()
  return clean && !clean.includes('@') ? clean : 'Name not given'
}

/** The course, once we know it is this person's own. */
export async function courseFor(viewer: Viewer, courseId: string): Promise<CourseRow> {
  if (!UUID.test(courseId)) throw new HomeError('Not a course id', 400)
  const course = must(
    await supabaseAdmin.from('courses').select(COURSE_COLUMNS).eq('id', courseId).maybeSingle()
  ) as unknown as CourseRow | null
  return ownOnly(viewer, course)
}

function ownOnly(viewer: Viewer, course: CourseRow | null): CourseRow {
  if (!course) throw new HomeError('Course not found', 404)
  if (course.instructor_id !== viewer.userId) {
    throw new HomeError('Not your course', 403, COURSE_REFUSED)
  }
  return course
}

/** The same by the course's address, which no two courses share. */
export async function courseBySlug(viewer: Viewer, slug: string): Promise<CourseRow> {
  return ownOnly(
    viewer,
    must(
      await supabaseAdmin.from('courses').select(COURSE_COLUMNS).eq('slug', slug).maybeSingle()
    ) as unknown as CourseRow | null
  )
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

/** The same people with their email addresses: for writing to them, and for nothing that is sent to a page. */
export const addressesOf = (course: CourseRow) =>
  readAll((options) =>
    supabaseAdmin
      .from('course_enrollments')
      .select('id, user_id, users!inner(full_name, email, status)', options)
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
          // A quiz without a question is not one to a learner.
          .neq('questions', '[]')
          // Some are stored as text inside the json (see parseQuizQuestions).
          .neq('questions', '"[]"')
          .then(mustCount)
      )
    ),
  ])
  const courses = rows.map((row) => {
    const enrolled = countIn(row.course_enrollments)
    return toCourse(row, others && enrolled !== null ? enrolled - (others.get(row.id) ?? 0) : null)
  })
  const sumOf = (what: 'lessons' | 'learners') =>
    courses.reduce<number | null>((sum, { [what]: n }) => (sum === null || n === null ? null : sum + n), 0)
  const [lessons, learners] = [sumOf('lessons'), sumOf('learners')]
  return {
    courses,
    questions,
    setup:
      lessons !== null && learners !== null && quizzes !== null
        ? instructorSteps({
            courses: courses.length,
            lessons,
            quizzes,
            published: courses.filter((course) => course.status === 'published').length,
            learners,
          })
        : null,
  }
}

/** The course list. Reads no learner's record. */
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

/** What the register needs of these three. A page that shows more asks for more of each row, and not for the rows again. */
export interface Records<
  Quiz extends { lesson_id: string | null; questions: unknown },
  Completion extends { user_id: string; lesson_id: string },
  Attempt extends { user_id: string; lesson_id: string; passed: boolean },
> {
  quizzes: Promise<Quiz[]>
  completions: Promise<Completion[]>
  attempts: Promise<Attempt[]>
}

/**
 * Everything the register is drawn from, asked for in one go: no read here
 * waits for another, and each is made once. Progress and attempts are therefore
 * selected by course, and rows whose lesson is not one of this course's are
 * dropped as they are sorted (the two columns are separate in the database and
 * can disagree).
 */
export async function readRegister<
  Quiz extends { lesson_id: string | null; questions: unknown },
  Completion extends { user_id: string; lesson_id: string },
  Attempt extends { user_id: string; lesson_id: string; passed: boolean },
>(row: CourseRow, reads: Records<Quiz, Completion, Attempt>) {
  const [lessonRows, moduleRows, enrolments, words, quizRows, completions, attempts] = await Promise.all([
    readAll((options) =>
      supabaseAdmin.from('lessons').select('id, title, lesson_order, module_id', options).eq('course_id', row.id)
    ),
    readAll((options) =>
      supabaseAdmin.from('modules').select('id, order_index', options).eq('course_id', row.id)
    ),
    enrolmentsOf(row),
    wordsFor(row.institution_id),
    reads.quizzes,
    reads.completions,
    reads.attempts,
  ])

  const sequence = buildLessonSequence(lessonRows, moduleRows)
  const ours = new Set(sequence.map((lesson) => lesson.id))

  const quizLessons = new Set(
    quizRows.flatMap((quiz) => (quiz.lesson_id && parseQuizQuestions(quiz.questions).length > 0 ? [quiz.lesson_id] : []))
  )

  const records = new Map<string, LearnerFacts>(
    enrolments.map((e) => [e.user_id, { completed: new Set(), passed: new Set(), attempted: new Set() }])
  )
  /** The record a row belongs to; none for people and lessons outside this register. */
  const recordFor = (r: { user_id: string; lesson_id: string }) =>
    ours.has(r.lesson_id) ? records.get(r.user_id) : undefined

  for (const r of completions) recordFor(r)?.completed.add(r.lesson_id)
  for (const r of attempts) {
    const record = recordFor(r)
    record?.attempted.add(r.lesson_id)
    if (r.passed) record?.passed.add(r.lesson_id)
  }

  const learners = enrolments.map((enrolment) => ({
    id: enrolment.user_id,
    name: showName(enrolment.users.full_name),
    ...lessonStates(sequence, quizLessons, records.get(enrolment.user_id)!),
  }))

  return {
    course: { ...toCourse(row, learners.length), lessons: sequence.length },
    words,
    lessons: sequence.map(({ id, title }) => ({ id, title })),
    learners,
    enrolments,
    quizRows,
    completions,
    attempts,
  }
}

/** The register as Home draws it. */
async function readCourse(row: CourseRow): Promise<HomeSelected> {
  const [{ course, words, lessons, learners }, questions] = await Promise.all([
    readRegister(row, {
      quizzes: readAll((options) =>
        supabaseAdmin
          .from('quizzes')
          .select('id, lesson_id, questions, lessons!inner(course_id)', options)
          .eq('lessons.course_id', row.id)
      ),
      completions: readAll((options) =>
        supabaseAdmin
          .from('user_progress')
          .select('id, user_id, lesson_id', options)
          .eq('course_id', row.id)
          .not('completed_at', 'is', null)
      ),
      attempts: readAll((options) =>
        supabaseAdmin
          .from('quiz_attempts')
          .select('id, user_id, lesson_id, passed', options)
          .eq('course_id', row.id)
      ),
    }),
    waitingQuestions([row.id], row.instructor_id),
  ])
  return { course, words, lessons, learners, questions }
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
  return { ...list, selected }
}

/**
 * The questions inbox, from the database: the unanswered ones first asked
 * first, or the answered ones last asked first. One course, or all of the
 * instructor's own. Both go by when the question was asked, the one date every
 * question has (`answered_at` can be missing).
 *
 * Always from the start, `size` questions long: answering takes questions out
 * of the list, so a page further on would mean something else each time.
 */
export async function loadInbox(
  viewer: Viewer,
  { courseId, answered, size }: { courseId: string | null; answered: boolean; size: number }
): Promise<Inbox> {
  const course = courseId ? await courseFor(viewer, courseId) : null
  const courseIds = course ? [course.id] : (await coursesOf(viewer)).map((row) => row.id)
  if (courseIds.length === 0) return { questions: [], waiting: 0, answered: 0, more: false }
  const instructorId = viewer.userId

  const shown = Math.min(Math.max(Math.trunc(size) || INBOX_PAGE, INBOX_PAGE), INBOX_MOST)
  /** So many, after a question that has been read or from the start. */
  const part = (many: number, after?: { created_at: string; id: string }) => {
    let list = supabaseAdmin
      .from('lesson_questions')
      .select(
        `id, question, answer, answered_at, created_at,
         lessons!inner(title, course_id, courses!inner(title)),
         users!lesson_questions_user_id_fkey!inner(full_name, status)`
      )
      .in('lessons.course_id', courseIds)
      .neq('user_id', instructorId)
      .neq('users.status', DELETED)
    list = answered ? list.not('answer', 'is', null) : list.is('answer', null)
    if (after) {
      const past = answered ? 'lt' : 'gt'
      list = list.or(
        `created_at.${past}."${after.created_at}",and(created_at.eq."${after.created_at}",id.${past}.${after.id})`
      )
    }
    return list
      .order('created_at', { ascending: !answered })
      .order('id', { ascending: !answered })
      .limit(many)
      .then(mustRows)
  }
  // One more than is shown, to know whether there are more. Each part starts
  // after the last question of the one before, not at a row number: a question
  // answered between the two would move every row after it.
  const read = async () => {
    const found = await part(Math.min(shown + 1, ROWS_AT_ONCE))
    let latest = found.length
    while (found.length <= shown && latest === ROWS_AT_ONCE) {
      const next = await part(Math.min(shown + 1 - found.length, ROWS_AT_ONCE), found[found.length - 1])
      latest = next.length
      found.push(...next)
    }
    return found
  }

  const [rows, waiting, done] = await Promise.all([
    read(),
    waitingQuestions(courseIds, instructorId),
    countQuestions(courseIds, instructorId).not('answer', 'is', null).then(mustCount),
  ])

  return {
    questions: rows.slice(0, shown).map((row) => ({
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
    more: rows.length > shown && shown < INBOX_MOST,
  }
}
