import shell from '@/components/shell/shell.module.css'
import type { Span } from '@/lib/instructor-home/picture'
import type { HomeLesson } from '@/lib/instructor-home/types'
import css from './home.module.css'

/** Which of the course's windows is shown. One choice, for the shape and the register alike. */
export interface Window {
  span: Span
  index: number
  count: number
  onTurn: (index: number) => void
}

/** "Lessons 1 to 14 of 55", and the way to the ones before and after. */
export default function LessonWindow({
  lessons,
  window,
  short = false,
}: {
  lessons: HomeLesson[]
  window: Window
  /** On a phone: one line, so more of the register stays on the first screen. */
  short?: boolean
}) {
  const { span, index, count, onTurn } = window
  if (count < 2) return null
  const names = [...new Set(lessons.slice(span.from, span.to).map((item) => item.module ?? 'Lessons outside a module'))]
  return (
    <div className={css.window}>
      <p>
        <span className={shell.strong}>
          Lessons {span.from + 1} to {span.to}
        </span>{' '}
        <span className={shell.quiet}>
          of {lessons.length}
          {!short && ` · ${names.length > 2 ? `${names[0]} to ${names[names.length - 1]}` : names.join(', ')}`}
        </span>
      </p>
      <div className={css.turns}>
        <button
          type="button"
          className={shell.textButton}
          disabled={index === 0}
          aria-label="Earlier lessons"
          onClick={() => onTurn(index - 1)}
        >
          {short ? 'Earlier' : 'Earlier lessons'}
        </button>
        <button
          type="button"
          className={shell.textButton}
          disabled={index === count - 1}
          aria-label="Later lessons"
          onClick={() => onTurn(index + 1)}
        >
          {short ? 'Later' : 'Later lessons'}
        </button>
      </div>
    </div>
  )
}
