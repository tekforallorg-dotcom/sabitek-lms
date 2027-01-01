import type { Learner } from '@/adaptive/learner.server'
import type { CourseCover } from '@/lib/access/course-cover.server'
import { mayGoOnLearning, must } from '@/lib/access/course-open.server'
import { programCourseStates, type CourseState } from '@/lib/access/program-sequence'
import { schoolDay } from '@/lib/cohorts/today'
import { loadPupilToday } from '@/lib/cohorts/today.server'
import { leftToDo } from '@/lib/cohorts/program-progress'
import { buildLessonSequence, computeLockMap, lessonToContinue } from '@/lib/lesson-gating'
import { readBestPasses } from '@/lib/quizzes/passes.server'
import { getQuizLessonIds } from '@/lib/quizzes/sanitize'
import { PAGE_SIZE, readAll } from '@/lib/read-all'
import { supabaseAdmin } from '@/lib/supabase-admin'

const DAY = 86_400_000
/** An answer nobody opened is not news for longer than this. */
const NEWS_FOR = 14 * DAY

export interface NextLesson {
  title: string
  href: string
  minutes: number | null
  /** The lesson is done and its quiz is not passed: that is what is left there. */
  quiz: boolean
}

/** One course of theirs, with what may be done with it now. */
export interface LearnerCourse {
  id: string
  title: string
  href: string
  cover: string | null
  /** The programme of theirs it is in. null: they found it themselves. */
  program: { id: string; name: string } | null
  enrolled: boolean
  /** May they go on learning in it? Not when it was taken down, or came with a cohort they have left. */
  open: boolean
  /** An earlier course of the programme comes first. `ready`: that one is open to them. */
  behind: { id: string; title: string; ready: boolean } | null
  lessons: number
  /** Lessons with nothing left to do in them: the same rule as the certificate's. */
  done: number
  started: boolean
  /** Where they go on, if they could. Look at `open` and `behind` as well. */
  next: NextLesson | null
  /** They worked in this one last. */
  latest: boolean
}

type Query<Row extends { id: string }> = ReturnType<Parameters<typeof readAll<Row>>[0]>

/** One request, which is nearly always everything; the rest is asked for when the first answer was full. */
async function whole<Row extends { id: string }>(query: () => Query<Row>): Promise<Row[]> {
  const first = must(await query().limit(PAGE_SIZE)) ?? []
  return first.length < PAGE_SIZE ? first : readAll(query)
}

/** Monday of the week this day is in, both as "2027-01-04". */
function mondayOf(day: string): string {
  const date = new Date(`${day}T12:00:00Z`)
  return new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10)
}

/**
 * What the blocks of a learner's page are made from: about the person whose
 * token was shown and nobody else, read once at most. Which lesson is open,
 * which course waits for another and what counts as finished is not decided
 * here: the rules of the lesson page, the programmes and the certificates are
 * asked, with what was read for all of them together.
 */
export function learnerFactsOf({ userId, places }: Learner, now = Date.now()) {
  const once = <T>(read: () => Promise<T>) => {
    let asked: Promise<T> | undefined
    return () => (asked ??= read())
  }

  const work = once(async () => {
    const [progress, passed] = await Promise.all([
      whole(() => supabaseAdmin.from('user_progress').select('id, course_id, lesson_id, completed_at').eq('user_id', userId).not('completed_at', 'is', null)),
      whole(() => supabaseAdmin.from('quiz_attempts').select('id, lesson_id, created_at').eq('user_id', userId).eq('passed', true)),
    ])
    return { progress, passed }
  })

  const read = once(async () => {
    const programIds = [...new Set(places.map(({ program }) => program.id))]
    const [{ progress, passed }, enrolled, bought, inPrograms] = await Promise.all([
      work(),
      supabaseAdmin.from('course_enrollments').select('course_id, enrolled_at').eq('user_id', userId).order('enrolled_at', { ascending: false }).then(must),
      supabaseAdmin.from('course_purchases').select('course_id').eq('user_id', userId).eq('status', 'successful').then(must),
      programIds.length
        ? supabaseAdmin.from('program_courses').select('program_id, course_id, position, is_required, unlock_rules').in('program_id', programIds).order('position', { ascending: true }).then(must)
        : [],
    ])
    const courseIds = [...new Set([...(inPrograms ?? []), ...(enrolled ?? [])].map((row) => row.course_id))]
    const doneIds = progress.map((row) => row.lesson_id)
    const [courses, lessons, modules, withQuiz, passes] = await Promise.all([
      courseIds.length
        ? supabaseAdmin.from('courses').select('id, title, slug, status, instructor_id, institution_id, is_free, price, cover_image_url').in('id', courseIds).then(must)
        : [],
      courseIds.length ? whole(() => supabaseAdmin.from('lessons').select('id, course_id, title, slug, lesson_order, module_id, duration_minutes').in('course_id', courseIds)) : [],
      courseIds.length ? whole(() => supabaseAdmin.from('modules').select('id, course_id, order_index').in('course_id', courseIds)) : [],
      // A quiz holds somebody up only on a lesson they have done.
      getQuizLessonIds(doneIds),
      readBestPasses([userId], doneIds),
    ])
    return { progress, passed, enrolled: enrolled ?? [], bought: bought ?? [], inPrograms: inPrograms ?? [], courses: courses ?? [], lessons, modules, withQuiz: new Set(withQuiz), passes: passes.get(userId) ?? new Map<string, number>() }
  })

  /** Each course's lessons in order, and which of them are locked. */
  const lessonsOf = once(async () => {
    const { lessons, modules, progress, passed, withQuiz } = await read()
    const done = new Set(progress.map((row) => row.lesson_id))
    const passedOnce = new Set(passed.map((row) => row.lesson_id ?? ''))
    return (courseId: string) => {
      const sequence = buildLessonSequence(
        lessons.filter((one) => one.course_id === courseId),
        modules.filter((one) => one.course_id === courseId)
      )
      return { sequence, done, locks: computeLockMap(sequence, done, withQuiz, passedOnce), next: lessonToContinue(sequence, done, withQuiz, passedOnce) }
    }
  })

  const courses = once(async (): Promise<LearnerCourse[]> => {
    const all = await read()
    const outline = await lessonsOf()
    const lessonsByCourse = new Map(all.courses.map(({ id }) => [id, all.lessons.filter((one) => one.course_id === id).map((one) => one.id)]))
    const completed = new Set(all.progress.map((row) => row.lesson_id))
    const last = [...all.progress].sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)))[0]?.course_id

    const states = new Map<string, Map<string, CourseState>>()
    // As getProgramLockForCourse: the programmes of the cohorts they are in now.
    for (const place of places) {
      if (place.status === 'active') states.set(place.program.id, programCourseStates(all.inPrograms.filter((row) => row.program_id === place.program.id), lessonsByCourse, completed))
    }
    const blocking = (courseId: string): string | null => {
      const covering = [...states.values()].map((one) => one.get(courseId)).filter((one): one is CourseState => !!one)
      return covering.length > 0 && covering.every((one) => one.locked) ? covering[0].blockingCourseId : null
    }

    const order = [...new Set([...places.flatMap((place) => all.inPrograms.filter((row) => row.program_id === place.program.id)), ...all.enrolled].map((row) => row.course_id))]
    const found = await Promise.all(
      order.map(async (id): Promise<(LearnerCourse & { published: boolean }) | null> => {
        const course = all.courses.find((one) => one.id === id)
        if (!course) return null
        const enrolled = all.enrolled.some((row) => row.course_id === id)
        const cover: CourseCover = {
          bought: all.bought.some((row) => row.course_id === id),
          places: places
            .filter((place) => all.inPrograms.some((row) => row.course_id === id && row.program_id === place.program.id))
            .map(({ status, cohortStatus, program: { id: program_id } }) => ({ status, cohorts: { status: cohortStatus, program_id } })),
        }
        const { sequence, done, next } = outline(id)
        const left = leftToDo(sequence.map((one) => one.id), done, all.withQuiz, all.passes)
        // All passed once, and a quiz rewritten since: that one is what the certificate waits for.
        const goOn = next ?? sequence.find((one) => left.quizzes.includes(one.id)) ?? null
        const before = blocking(id)
        return {
          id,
          title: course.title,
          href: `/courses/${course.slug}`,
          cover: course.cover_image_url,
          program: places.find((place) => all.inPrograms.some((row) => row.course_id === id && row.program_id === place.program.id))?.program ?? null,
          published: course.status === 'published',
          enrolled,
          open: await mayGoOnLearning(userId, course, cover),
          behind: before ? { id: before, title: all.courses.find((one) => one.id === before)?.title ?? '', ready: all.courses.find((one) => one.id === before)?.status === 'published' } : null,
          lessons: sequence.length,
          done: sequence.length - left.lessons.length - left.quizzes.length,
          started: sequence.some((one) => done.has(one.id)),
          next: goOn && { title: goOn.title, href: `/courses/${course.slug}/lessons/${goOn.slug}`, minutes: goOn.duration_minutes || null, quiz: done.has(goOn.id) },
          latest: id === last,
        }
      })
    )
    // Still being written, and never theirs: nothing to tell them about yet.
    return found.filter((one) => one !== null).filter((one) => one.published || one.enrolled).map(({ published: _, ...one }) => one)
  })

  /** What the facilitators of their cohorts chose for today. */
  const today = once(() => (places.some((place) => place.status === 'active' && place.cohortStatus === 'active') ? loadPupilToday(userId) : Promise.resolve([])))

  /** Lessons between where they are in a course and this one, or null when it is not a lesson of it. */
  const before = async (courseId: string, lessonId: string): Promise<number | null> => {
    const { sequence, next } = (await lessonsOf())(courseId)
    const [at, from] = [sequence.findIndex((one) => one.id === lessonId), sequence.findIndex((one) => one.id === next?.id)]
    return at < 0 || from < 0 ? null : at - from
  }
  const lessonOf = async (lessonId: string) => (await read()).lessons.find((one) => one.id === lessonId) ?? null

  /** Monday to Sunday of this week in Nigeria: the days they finished a lesson or passed a quiz. null: they never did yet. */
  const week = once(async () => {
    const { progress, passed } = await work()
    const learned = new Set([...progress.map((row) => row.completed_at), ...passed.map((row) => row.created_at)].filter((at) => at !== null).map((at) => schoolDay(new Date(at))))
    if (learned.size === 0) return null
    const monday = new Date(`${mondayOf(schoolDay(new Date(now)))}T12:00:00Z`).getTime()
    return Array.from({ length: 7 }, (_, i) => learned.has(new Date(monday + i * DAY).toISOString().slice(0, 10)))
  })

  const certificate = once(async () => {
    const rows = must(
      await supabaseAdmin
        .from('certificates')
        .select('id, issued_at, course:courses(title), program:programs(name)')
        .eq('user_id', userId)
        .is('revoked_at', null)
        .order('issued_at', { ascending: false })
        .limit(1)
    )
    const newest = rows?.[0]
    return newest ? { id: newest.id, title: newest.course?.title ?? newest.program?.name ?? null, issued: newest.issued_at } : null
  })

  /**
   * The newest answer to a question of theirs, while it is news: of these two
   * weeks, in a lesson they can open, and not opened from the bell or from here.
   */
  const reply = once(async () => {
    const rows = must(
      await supabaseAdmin
        .from('lesson_questions')
        .select('id, question, answer, answered_at, lesson_id, lessons!inner(title, slug, course_id)')
        .eq('user_id', userId)
        .not('answer', 'is', null)
        .gte('answered_at', new Date(now - NEWS_FOR).toISOString())
        .order('answered_at', { ascending: false })
        .limit(1)
    )
    const newest = rows?.[0]
    if (!newest?.answer || !newest.answered_at || !newest.lessons.course_id) return null
    const course = (await courses()).find((one) => one.id === newest.lessons.course_id)
    if (!course?.open || course.behind || !course.enrolled) return null
    if ((await lessonsOf())(course.id).locks.get(newest.lesson_id)?.locked !== false) return null
    const href = `${course.href}/lessons/${newest.lessons.slug}`
    // Told of at the same moment, by api/instructor/answer-question.
    const told = must(
      await supabaseAdmin
        .from('notifications')
        .select('id, read_at')
        .eq('user_id', userId)
        .eq('href', href)
        .gte('created_at', new Date(Date.parse(newest.answered_at) - 60_000).toISOString())
        .order('created_at', { ascending: true })
        .limit(1)
    )?.[0]
    if (told?.read_at) return null
    return { question: newest.question, answer: newest.answer, lesson: newest.lessons.title, href, notification: told?.id ?? null }
  })

  return { now, places, courses, today, before, lessonOf, week, certificate, reply }
}
export type LearnerFacts = ReturnType<typeof learnerFactsOf>
