import { isRunning, type Learner } from '@/adaptive/learner.server'
import { followsProgramOrder, type CourseCover } from '@/lib/access/course-cover.server'
import { mayGoOnLearning, must } from '@/lib/access/course-open.server'
import { programCourseStates, type CourseState } from '@/lib/access/program-sequence'
import { schoolDay } from '@/lib/cohorts/today'
import { pupilSees, todaysChoices } from '@/lib/cohorts/today.server'
import { leftToDo, programProgress } from '@/lib/cohorts/program-progress'
import { buildLessonSequence, computeLockMap, lessonToContinue } from '@/lib/lesson-gating'
import { bestPasses, quizzesThatCount } from '@/lib/quizzes/passes.server'
import { allInside, allOf, ID_BATCH, PAGE_SIZE, readAll, readAllIn } from '@/lib/read-all'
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

/** A programme of theirs, and how far they are through it: the rule of the organisation's own reports. */
export interface LearnerProgram {
  id: string
  name: string
  sponsored: boolean
  finished: boolean
  /** Courses finished, of those that have to be. */
  done: number
  courses: number
}

/** One course of theirs, with what may be done with it now. */
export interface LearnerCourse {
  id: string
  title: string
  href: string
  cover: string | null
  /** The programme of theirs it is in. null: they found it themselves. */
  program: LearnerProgram | null
  enrolled: boolean
  /** May they go on learning in it, or enrol in it? Not when it was taken down, or came with a cohort that is over or that they have left. */
  open: boolean
  /** Enrolled, or given by a cohort that is running: then /api/learner/start enrols them. */
  startable: boolean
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

type Query<Row extends { id: string }> = ReturnType<Parameters<typeof readAll<Row>>[0]> & PromiseLike<{ count: number | null }>

/** One request, which is nearly always everything; the rest is asked for when the database says there is more. `count: 'exact'`, as for allOf. */
async function whole<Row extends { id: string }>(query: () => Query<Row>): Promise<Row[]> {
  const first = await query().limit(PAGE_SIZE)
  const rows = must(first) ?? []
  return first.count !== null && rows.length >= first.count ? rows : readAll(query)
}

/** The quizzes of these lessons: none to ask about, one request, or batches. */
async function quizzesOf(lessonIds: string[]) {
  const some = (ids: string[]) => supabaseAdmin.from('quizzes').select('id, lesson_id, questions, created_at, updated_at', { count: 'exact' }).in('lesson_id', ids)
  if (lessonIds.length === 0) return []
  return lessonIds.length <= ID_BATCH ? whole(() => some(lessonIds)) : readAllIn(lessonIds, some)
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
      whole(() => supabaseAdmin.from('user_progress').select('id, course_id, lesson_id, completed_at', { count: 'exact' }).eq('user_id', userId).not('completed_at', 'is', null)),
      whole(() => supabaseAdmin.from('quiz_attempts').select('id, lesson_id, score_percentage, answers, created_at', { count: 'exact' }).eq('user_id', userId).eq('passed', true)),
    ])
    return { progress, passed, done: new Set(progress.map((row) => row.lesson_id)) }
  })

  const read = once(async () => {
    const [{ done }, enrolled, bought] = await Promise.all([
      work(),
      supabaseAdmin.from('course_enrollments').select('course_id, enrolled_at', { count: 'exact' }).eq('user_id', userId).order('enrolled_at', { ascending: false }).then(allOf),
      supabaseAdmin.from('course_purchases').select('course_id', { count: 'exact' }).eq('user_id', userId).eq('status', 'successful').then(allOf),
    ])
    const order = [...new Set([...places.flatMap(({ program }) => program.courses), ...enrolled].map((row) => row.course_id))]
    const [courses, quizzes] = await Promise.all([
      order.length
        ? supabaseAdmin
            .from('courses')
            .select(`id, title, slug, status, instructor_id, institution_id, is_free, price, cover_image_url,
              lessons(id, title, slug, lesson_order, module_id, duration_minutes), all_lessons:lessons(count),
              modules(id, order_index), all_modules:modules(count)`, { count: 'exact' })
            .in('id', order)
            .then(allOf)
        : [],
      // A quiz holds somebody up only on a lesson they have done.
      quizzesOf([...done]),
    ])
    // Every lock hangs on the lessons of every course: with one missing, what is open is not known.
    if (courses.length < order.length) throw new Error('A course of theirs could not be read')
    for (const one of courses) {
      allInside(one.lessons, one.all_lessons)
      allInside(one.modules, one.all_modules)
    }
    return { order, enrolled: new Set(enrolled.map((row) => row.course_id)), bought: new Set(bought.map((row) => row.course_id)), courses: new Map(courses.map((one) => [one.id, one])), quizzes: quizzesThatCount(quizzes) }
  })

  /** Each course's lessons in order, which of them are locked, and what is left in them. */
  const lessonsOf = once(async () => {
    const [{ courses, quizzes }, { done, passed }] = await Promise.all([read(), work()])
    const passedOnce = new Set(passed.map((row) => row.lesson_id))
    const passes = bestPasses(quizzes, passed)
    return (courseId: string) => {
      const { lessons = [], modules = [] } = courses.get(courseId) ?? {}
      const sequence = buildLessonSequence(lessons, modules)
      const left = leftToDo(sequence.map((one) => one.id), done, quizzes, passes)
      const locks = computeLockMap(sequence, done, new Set(quizzes.keys()), passedOnce)
      return {
        sequence,
        left,
        /** Not being told is neither open nor locked. */
        isLocked: (lessonId: string): boolean => {
          const lock = locks.get(lessonId)
          if (!lock) throw new Error('Whether this lesson is open is not known')
          return lock.locked
        },
        // All passed once, and a quiz rewritten since: that one is what the certificate waits for.
        next: lessonToContinue(sequence, done, new Set(quizzes.keys()), passedOnce) ?? sequence.find((one) => left.quizzes.includes(one.id)) ?? null,
      }
    }
  })

  /** Which course of their programmes has to be finished before this one, where that order holds (followsProgramOrder). As getProgramLockForCourse: the programmes of the cohorts they are in now, and every one that has it. */
  const blocking = once(async () => {
    const [{ courses }, { done }] = await Promise.all([read(), work()])
    const lessons = new Map([...courses].map(([id, course]) => [id, course.lessons.map((one) => one.id)]))
    const states = new Map(places.filter((place) => place.status === 'active').map(({ program }) => [program.id, programCourseStates(program.courses, lessons, done)]))
    return (courseId: string): string | null => {
      const covering = [...states.values()].map((one) => one.get(courseId)).filter((one): one is CourseState => !!one)
      return covering.length > 0 && covering.every((one) => one.locked) ? covering[0].blockingCourseId : null
    }
  })
  const having = (courseId: string) => places.filter(({ program }) => program.courses.some((row) => row.course_id === courseId))
  const coverOf = async (courseId: string): Promise<CourseCover> => ({
    bought: (await read()).bought.has(courseId),
    places: having(courseId).map(({ status, cohortStatus, program }) => ({ status, cohorts: { status: cohortStatus, program_id: program.id } })),
  })

  const programs = once(async () => {
    const [{ courses }, outline] = await Promise.all([read(), lessonsOf()])
    return new Map(
      // (The place that comes first has the last word: it is where they are learning now.)
      [...places].reverse().map(({ program, finished, sponsored }): [string, LearnerProgram] => {
        const all = program.courses.filter((row) => courses.has(row.course_id)).map((row) => ({ id: row.course_id, required: row.is_required === true, lessons: courses.get(row.course_id)!.lessons.map((one) => one.id) }))
        const ready = new Set(all.flatMap(({ id, lessons }) => { const { left } = outline(id); return lessons.filter((one) => !left.lessons.includes(one) && !left.quizzes.includes(one)) }))
        const { needed, done, finished: now } = programProgress(all, ready)
        return [program.id, { id: program.id, name: program.name, sponsored, finished: finished || now, done, courses: needed }]
      })
    )
  })

  const courses = once(async (): Promise<LearnerCourse[]> => {
    const [all, { progress, done }, outline, before, programOf] = await Promise.all([read(), work(), lessonsOf(), blocking(), programs()])
    const last = [...progress].sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)))[0]?.course_id
    const found = await Promise.all(
      all.order.map(async (id): Promise<LearnerCourse | null> => {
        const course = all.courses.get(id)
        const enrolled = all.enrolled.has(id)
        // Still being written, and never theirs: nothing to tell them about yet.
        if (!course || (course.status !== 'published' && !enrolled)) return null
        const cover = await coverOf(id)
        const free = course.is_free === true || !course.price
        // What the browser may enrol in (can_self_enroll): a cohort that is over still gives what costs nothing.
        const mayEnrol = free || cover.bought || cover.places.some((place) => place.cohorts.status === 'active')
        const { sequence, left, next } = outline(id)
        const first = followsProgramOrder(userId, course, cover) ? before(id) : null
        const [earlier, place] = [first && all.courses.get(first), having(id)[0]]
        return {
          id,
          title: course.title,
          href: `/courses/${course.slug}`,
          cover: course.cover_image_url,
          program: (place && programOf.get(place.program.id)) ?? null,
          enrolled,
          open: (enrolled || mayEnrol) && (await mayGoOnLearning(userId, course, cover)),
          startable: enrolled || having(id).some(isRunning),
          behind: first ? { id: first, title: earlier ? earlier.title : '', ready: !!earlier && earlier.status === 'published' } : null,
          lessons: sequence.length,
          done: sequence.length - left.lessons.length - left.quizzes.length,
          started: sequence.some((one) => done.has(one.id)),
          next: next && { title: next.title, href: `/courses/${course.slug}/lessons/${next.slug}`, minutes: next.duration_minutes || null, quiz: done.has(next.id) },
          latest: id === last,
        }
      })
    )
    return found.filter((one) => one !== null)
  })

  /**
   * What the facilitators of their cohorts chose for today, from what was read
   * already. The answer is that of loadPupilToday, which reads everything again
   * when a lesson is started; the tests hold the two against each other.
   */
  const today = once(async () => {
    const here = places.filter(isRunning)
    if (here.length === 0) return []
    const [chosen, { done }] = await Promise.all([todaysChoices(here.map((place) => place.cohortId)), work()])
    if (chosen.length === 0) return []
    const [outline, before] = await Promise.all([lessonsOf(), blocking()])
    return Promise.all(
      chosen.flatMap((row) => {
        const place = here.find((one) => one.cohortId === row.cohort_id)
        return place && place.program.courses.some((one) => one.course_id === row.course_id) ? [{ row, place }] : []
      }).map(async ({ row, place }) => {
        const teaches = row.courses.instructor_id === userId
        // As isLessonLocked: the order of the lessons, and that of the programme where it holds.
        const inOrder = followsProgramOrder(userId, row.courses, await coverOf(row.course_id))
        const locked = () => !teaches && (outline(row.course_id).isLocked(row.lesson_id) || (inOrder && before(row.course_id) !== null))
        return pupilSees(row, place.cohort, done.has(row.lesson_id) ? 'done' : locked() ? 'locked' : 'open')
      })
    )
  })

  /** Lessons between where they are in a course and this one, or null when it is not a lesson of it. */
  const before = async (courseId: string, lessonId: string): Promise<number | null> => {
    const { sequence, next } = (await lessonsOf())(courseId)
    const [at, from] = [sequence.findIndex((one) => one.id === lessonId), sequence.findIndex((one) => one.id === next?.id)]
    return at < 0 || from < 0 ? null : at - from
  }
  const lessonOf = async (courseId: string, lessonId: string) => (await read()).courses.get(courseId)?.lessons.find((one) => one.id === lessonId) ?? null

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
    if ((await lessonsOf())(course.id).isLocked(newest.lesson_id)) return null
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
