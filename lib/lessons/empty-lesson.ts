import { isModuleQuiz } from './module-quiz'

interface Written {
  content_type?: string | null
  content?: string | null
  youtube_url?: string | null
  pdf_url?: string | null
  powerpoint_url?: string | null
}

/** Something to see that is not text. */
const SHOWS = /<(img|video|audio|iframe|svg)\b/i

/** Nothing for a learner to read, watch or open. A quiz-only lesson has its questions, which are asked about elsewhere. */
export function isEmptyLesson(lesson: Written): boolean {
  if (isModuleQuiz(lesson)) return false
  const blank = (address: string | null | undefined) => !address?.trim()
  switch (lesson.content_type || 'text') {
    case 'youtube':
      return blank(lesson.youtube_url)
    case 'pdf':
      return blank(lesson.pdf_url)
    case 'powerpoint':
      return blank(lesson.powerpoint_url)
    case 'text': {
      const html = lesson.content ?? ''
      return !SHOWS.test(html) && html.replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;|\s/g, '') === ''
    }
    // Kinds from before the builder, such as an uploaded video.
    default:
      return false
  }
}
