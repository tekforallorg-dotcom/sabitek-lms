/** A course as the builder works on it, and what is typed about it before it is saved. */

export interface Lesson {
  id: string
  title: string
  slug: string
  content?: string | null
  content_type: string
  youtube_url?: string | null
  pdf_url?: string | null
  powerpoint_url?: string | null
  lesson_order: number
  duration_minutes?: number | null
  module_id?: string | null
  /** Changes at every save of the lesson: which version this is. */
  updated_at?: string | null
}

export interface Module {
  id: string
  course_id: string
  title: string
  description: string | null
  order_index: number
  lesson_count: number
  /** Changes at every change, also of its place in the course. */
  updated_at?: string | null
}

export interface Course {
  id: string
  title: string
  slug: string
  description: string | null
  status: string
  difficulty_level: string
  category: string
  institution_id?: string | null
  cover_image_url?: string | null
  intro_video_url?: string | null
  is_free: boolean
  price: number | null
  /** Changes when the details are saved: which version this is. */
  updated_at?: string | null
}

export interface LessonForm {
  title: string
  content: string
  content_type: string
  youtube_url: string
  pdf_url: string
  powerpoint_url: string
  duration_minutes: number
  /** Empty: in no module. */
  module_id: string
}

export const EMPTY_LESSON: LessonForm = {
  title: '', content: '', content_type: 'text', youtube_url: '', pdf_url: '', powerpoint_url: '', duration_minutes: 0, module_id: '',
}

export const formOfLesson = (lesson: Lesson): LessonForm => ({
  title: lesson.title,
  content: lesson.content || '',
  content_type: lesson.content_type || 'text',
  youtube_url: lesson.youtube_url || '',
  pdf_url: lesson.pdf_url || '',
  powerpoint_url: lesson.powerpoint_url || '',
  duration_minutes: lesson.duration_minutes || 0,
  module_id: lesson.module_id || '',
})

export interface CourseForm {
  title: string
  description: string
  category: string
  difficulty_level: string
  cover_image_url: string
  intro_video_url: string
  is_free: boolean
  price: number
}

export const EMPTY_COURSE: CourseForm = {
  title: '', description: '', category: '', difficulty_level: 'beginner', cover_image_url: '', intro_video_url: '', is_free: true, price: 0,
}

export const formOfCourse = (course: Course): CourseForm => ({
  title: course.title,
  description: course.description || '',
  category: course.category || '',
  difficulty_level: course.difficulty_level || 'beginner',
  cover_image_url: course.cover_image_url || '',
  intro_video_url: course.intro_video_url || '',
  is_free: course.is_free ?? true,
  price: course.price || 0,
})

export interface ModuleForm {
  title: string
  description: string
}

export const EMPTY_MODULE: ModuleForm = { title: '', description: '' }

export const formOfModule = (module: Module): ModuleForm => ({ title: module.title, description: module.description || '' })
