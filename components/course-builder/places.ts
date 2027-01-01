import { inTime } from '@/lib/ask-server'
import { authFetch } from '@/lib/auth-fetch'
import { MODULE_QUIZ_TYPE, findModuleQuiz, isModuleQuiz, moduleQuizTitle, orderAfterAll, quizOrderAfterNewLesson, uniqueSlug } from '@/lib/lessons/module-quiz'
import { supabase } from '@/lib/supabase'
import { generateSlug } from '@/lib/utils'
import { idFrom } from './device'
import { faultIn, formOfQuiz, quizToEdit, USUAL_PASS_MARK, type QuizForm, type QuizRow } from './quiz'
import { formOfCourse, formOfLesson, formOfModule, type Course, type CourseForm, type Lesson, type LessonForm, type Module, type ModuleForm } from './types'
import { Refused, same, type Place } from './work'

/** How lessons, modules, the details of a course and quizzes are read and saved. What happens to the typed text is work.ts. */

/** The database's word for "there is one with this id, or this address, already". */
const TAKEN = '23505'
const now = () => new Date().toISOString()

type Answer<R> = { data: R; error: { code?: string; message: string } | null }
async function must<R>(ask: PromiseLike<Answer<R>>): Promise<R> {
  const { data, error } = await inTime(ask)
  if (error) throw error
  return data
}
/** An insert with an id of ours. Null: something has that id, or the same address, already. */
async function made<R>(ask: PromiseLike<Answer<R>>): Promise<R | null> {
  const { data, error } = await inTime(ask)
  if (error?.code === TAKEN) return null
  if (error) throw error
  return data
}

/** What is there is not the version that was meant. Nothing was changed. */
class Changed extends Error {}

/** Calls our API. An answer in words is said to the instructor as it is. */
export async function callApi<R>(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: object): Promise<R> {
  const res = await inTime(authFetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }))
  const answer = await res.json().catch(() => null)
  if (!res.ok) {
    if (res.status === 409) throw new Changed()
    if (res.status < 500 && typeof answer?.error === 'string') throw new Refused('title', answer.error)
    throw new Error(answer?.error || `No usable answer (${res.status})`)
  }
  return answer?.data ?? answer
}

// ── Modules ────────────────────────────────────────────────────────

export const createModule = (courseId: string, id: string, form: { title: string; description?: string }) =>
  callApi<Module>(`/api/courses/${courseId}/modules`, 'POST', { id, title: form.title, description: form.description || undefined })

export const modulePlace = (courseId: string): Place<ModuleForm, Module> => {
  const read = (id: string) => must<Module | null>(supabase.from('modules').select('*').eq('id', id).maybeSingle() as never)
  return {
    formOf: formOfModule,
    idOf: (row) => row.id,
    read,
    tidy: (form) => ({ title: form.title.trim(), description: form.description.trim() }),
    faultIn: (form) => (form.title.trim() ? null : { where: 'title', message: 'Give the module a name.' }),
    // The same id twice is answered with the module that is there.
    insert: (id, form) => createModule(courseId, id, form),
    async replace(row, form) {
      let known = row
      for (let tries = 0; tries < 5; tries++) {
        try {
          return await callApi<Module>(`/api/modules/${row.id}`, 'PATCH', { ...form, version: known.updated_at || undefined })
        } catch (error) {
          if (!(error instanceof Changed)) throw error
        }
        // Its place in the course is part of the version as well. When only that changed, it is still the text that was opened.
        const there = await read(row.id)
        if (!there || !same(formOfModule(there), formOfModule(row))) return null
        known = there
      }
      throw new Error('The module would not stay still')
    },
  }
}

// ── Lessons ────────────────────────────────────────────────────────

export const lessonPlace = (course: { id: string }, modules: () => Module[], onModule: (module: Module) => void): Place<LessonForm, Lesson> => {
  /** As they are now: another tab may have added one. */
  const others = async (id: string) =>
    (await must<Lesson[]>(supabase.from('lessons').select('id, slug, title, module_id, content_type, lesson_order').eq('course_id', course.id) as never)).filter((one) => one.id !== id)
  /** A module's quiz stays last. */
  const quizLast = async (lessons: Lesson[], moduleId: string | null, order: number) => {
    const behind = quizOrderAfterNewLesson(lessons, moduleId, order)
    if (behind) await supabase.from('lessons').update({ lesson_order: behind.lesson_order }).eq('id', behind.id)
  }
  const columns = (form: LessonForm) => ({
    course_id: course.id,
    module_id: form.module_id || null,
    title: form.title,
    content: form.content,
    content_type: form.content_type,
    youtube_url: form.youtube_url || null,
    pdf_url: form.pdf_url || null,
    powerpoint_url: form.powerpoint_url || null,
    duration_minutes: form.duration_minutes || null,
  })
  return {
    formOf: formOfLesson,
    idOf: (row) => row.id,
    read: (id) => must<Lesson | null>(supabase.from('lessons').select('*').eq('id', id).maybeSingle() as never),
    faultIn: (form) => (form.title.trim() ? null : { where: 'title', message: 'Give the lesson a title.' }),
    async prepare(form) {
      if (form.module_id) return form
      const [first] = modules()
      if (first) return { ...form, module_id: first.id }
      // The first module of a course that has none goes by the id of the course, so two tabs make one and not two.
      const main = await createModule(course.id, course.id, { title: 'Main Content' })
      onModule({ ...main, lesson_count: 0 })
      return { ...form, module_id: main.id }
    },
    async insert(id, form) {
      const lessons = await others(id)
      // One brought back after it was deleted, when its module has a new one.
      if (isModuleQuiz(form) && findModuleQuiz(lessons, form.module_id)) throw new Refused('module_id', 'This module has a quiz already. Open that one and change it.')
      // Highest order in the course plus 10. Counting lessons instead gave a
      // new lesson the same order as an existing one after a deletion, and
      // two lessons with one order can lock a learner out.
      const lesson_order = orderAfterAll(lessons)
      const row = await made<Lesson>(
        supabase.from('lessons').insert({ id, ...columns(form), slug: uniqueSlug(generateSlug(form.title), lessons.map((one) => one.slug)), lesson_order }).select('*').single() as never
      )
      if (row) await quizLast(lessons, row.module_id ?? null, lesson_order)
      return row
    },
    async replace(row, form) {
      // A quiz that closes a module is a lesson of the kind "quiz" and nothing else is (lib/lessons/module-quiz.ts).
      // Moved, its new module could end in two, one of them before the lessons it asks about.
      if (isModuleQuiz(row) && (row.module_id || '') !== form.module_id) throw new Refused('module_id', 'A quiz stays in its own module. Use “Add a quiz” in the other one.')
      // Keep the address a lesson already has unless its title changed, and
      // never reuse another lesson's address in this course: the lesson page
      // finds lessons by address and would open the wrong one.
      const renamed = row.title !== form.title
      const moved = (row.module_id || '') !== form.module_id
      const lessons = renamed || moved ? await others(row.id) : []
      // Saved only over the version that was opened. (The order is not sent: it may have been changed since as well.)
      const save = supabase
        .from('lessons')
        .update({ ...columns(form), slug: renamed ? uniqueSlug(generateSlug(form.title), lessons.map((one) => one.slug)) : row.slug, updated_at: now() })
        .eq('id', row.id)
      const [saved] = await must<Lesson[]>((row.updated_at ? save.eq('updated_at', row.updated_at) : save.is('updated_at', null)).select('*') as never)
      if (!saved) return null
      if (moved) await quizLast(lessons, saved.module_id ?? null, saved.lesson_order)
      // Edited content invalidates AI caches built from the old version
      authFetch('/api/ai/invalidate-lesson', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lessonId: row.id }),
      }).catch(() => {})
      return saved
    },
  }
}

/**
 * The quiz at the end of a module: the one it has, or a new one. Returns its id.
 * A new one goes by the id of its module, so that a second press, a lost answer
 * or another tab finds the same one. Where that one was moved to another module,
 * the next id comes from the two together, and so on: every page that asks goes
 * the same way and arrives at the same quiz.
 */
export async function quizOfModule(course: { id: string }, module: Module): Promise<string> {
  const lessons = await must<Lesson[]>(supabase.from('lessons').select('id, slug, module_id, content_type, lesson_order').eq('course_id', course.id) as never)
  const there = findModuleQuiz(lessons, module.id)
  if (there) return there.id

  const title = moduleQuizTitle(module.title)
  for (let id = module.id, tries = 0; tries < 50; tries++) {
    const row = await made<Lesson>(
      supabase.from('lessons').insert({
        id,
        course_id: course.id,
        module_id: module.id,
        title,
        slug: uniqueSlug(generateSlug(title), lessons.map((one) => one.slug)),
        content: '',
        content_type: MODULE_QUIZ_TYPE,
        lesson_order: orderAfterAll(lessons),
      }).select('id').single() as never
    )
    if (row) return id
    const taken = await must<Lesson | null>(supabase.from('lessons').select('id, module_id, content_type').eq('id', id).maybeSingle() as never)
    if (taken && taken.module_id === module.id && isModuleQuiz(taken)) return id
    // Gone again in between: the same id once more.
    if (taken) id = idFrom(module.id, taken.id)
  }
  throw new Error('No quiz was added')
}

// ── The course itself ──────────────────────────────────────────────

const TITLE_TAKEN = 'There is already a course with this title. Choose a different one.'

const details = (form: CourseForm) => ({
  title: form.title,
  description: form.description,
  category: form.category,
  difficulty_level: form.difficulty_level as never,
  cover_image_url: form.cover_image_url || null,
  intro_video_url: form.intro_video_url || null,
  is_free: form.is_free,
  price: form.price,
})

export const coursePlace = (instructorId: string): Place<CourseForm, Course> => ({
  formOf: formOfCourse,
  idOf: (row) => row.id,
  read: (id) => must<Course | null>(supabase.from('courses').select('*').eq('id', id).eq('instructor_id', instructorId).maybeSingle() as never),
  tidy: (form) => ({ ...form, price: form.is_free ? 0 : Math.round(form.price * 100) / 100 }),
  faultIn: (form) => (form.title.trim() ? null : { where: 'title', message: 'Give the course a title.' }),
  async replace(row, form) {
    const save = supabase.from('courses').update({ ...details(form), updated_at: now() }).eq('id', row.id)
    const [saved] = await must<Course[]>((row.updated_at ? save.eq('updated_at', row.updated_at) : save.is('updated_at', null)).select('*') as never)
    return saved ?? null
  },
  async insert(id, form) {
    const slug = generateSlug(form.title)
    if (await must(supabase.from('courses').select('id').eq('slug', slug).neq('id', id).maybeSingle() as never)) throw new Refused('title', TITLE_TAKEN)

    // Institution instructors author PROPRIETARY courses: stamp the
    // owning institution so tenancy rules scope visibility to its
    // members and cohorts. Independent instructors stay public (null).
    const member = await inTime(authFetch('/api/institutions/my-membership?for=teaching'))
    // 404: not in an organisation. Anything else is not an answer, and an
    // organisation's course must not be made public because the connection dropped.
    if (!member.ok && member.status !== 404) throw new Refused('organisation', 'We could not check your organisation. Check your connection, then try again.')
    const institutionId: string | null = member.ok ? (await member.json()).institution_id : null

    const row = await made<Course>(
      supabase.from('courses').insert({ id, ...details(form), slug, institution_id: institutionId, instructor_id: instructorId, status: 'draft' }).select('*').single() as never
    )
    // The id is there, or somebody else has the address: a course this person may not see.
    if (!row && !(await coursePlace(instructorId).read(id))) throw new Refused('title', TITLE_TAKEN)
    return row
  },
})

// ── Quizzes ────────────────────────────────────────────────────────

export const quizPlace = (lessonId: string): Place<QuizForm, QuizRow> => {
  const columns = (form: QuizForm) => ({
    lesson_id: lessonId,
    title: form.title,
    pass_percentage: form.pass_percentage ?? USUAL_PASS_MARK,
    time_limit_minutes: form.time_limit_minutes,
    questions: form.questions as never,
    updated_at: now(),
  })
  return {
    formOf: formOfQuiz,
    idOf: (row) => row.id,
    /** Not by its id: a lesson may have two from before, and learners get one of them. */
    read: async () => quizToEdit(await must<QuizRow[]>(supabase.from('quizzes').select('*').eq('lesson_id', lessonId).order('created_at').order('id') as never)),
    tidy: (form) => ({ ...form, pass_percentage: form.pass_percentage ?? USUAL_PASS_MARK }),
    faultIn,
    isBlank: (row) => formOfQuiz(row).questions.length === 0,
    insert: (id, form) => made<QuizRow>(supabase.from('quizzes').insert({ id, ...columns(form) }).select('*').single() as never),
    async replace(row, form) {
      const save = supabase.from('quizzes').update(columns(form)).eq('id', row.id)
      const [saved] = await must<QuizRow[]>((row.updated_at ? save.eq('updated_at', row.updated_at) : save.is('updated_at', null)).select('*') as never)
      return saved ?? null
    },
  }
}
