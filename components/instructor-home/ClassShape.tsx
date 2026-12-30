'use client'
import { memo, useMemo, useState } from 'react'
import shell from '@/components/shell/shell.module.css'
import { columnGap, drawClass, drawOpening, drawRow, rowHeight } from '@/lib/instructor-home/picture'
import { FILTERS, isWaiting, nextStep, type CourseSurvey, type RegisterFilter } from '@/lib/instructor-home/states'
import type { HomeLearner, HomeSelected } from '@/lib/instructor-home/types'
import Picker from './Picker'
import type { Measure } from './measure'
import css from './home.module.css'

/** Under this width a column's number does not fit over it. */
const NUMBER_WIDTH = 25
const two = (n: number) => String(n).padStart(2, '0')

interface Props {
  selected: HomeSelected
  /** Furthest on first. */
  rows: HomeLearner[]
  survey: CourseSurvey
  size: Measure
  width: number
  lesson: number
  filter: RegisterFilter
  onLesson: (lesson: number) => void
  onLearner: (id: string) => void
}

/**
 * The whole course at once. One row per learner, one column per lesson, sorted
 * by how far each has got, so the ends of the strokes make one edge; a step in
 * that edge is where people stopped.
 *
 * The drawing itself is hidden from screen readers and is not a tab stop: its
 * summary is written out, every column has a button (or the lesson list), and
 * every learner has a row in the register under it.
 */
export default function ClassShape(props: Props) {
  const { selected, rows, survey, size, width, lesson, filter, onLesson, onLearner } = props
  const { lessons, words } = selected
  const { pitch, narrow } = size
  const row = rowHeight(rows.length)
  const [pointed, setPointed] = useState(-1)
  const numbers = pitch >= NUMBER_WIDTH

  // The opening stands around the people whose place is this lesson. They are
  // together, because the rows are sorted by place, below everyone past it.
  const waiting = lesson >= 0 ? rows.filter((learner) => isWaiting(learner, lesson)).length : 0
  const opening = lesson >= 0 ? { y: survey.done[lesson] * row, height: Math.max(waiting * row, 30) } : null
  const below = opening && pitch - columnGap(pitch) < 26 && opening.y < 20 ? 24 : 2
  const height = Math.max(rows.length * row, opening ? opening.y + opening.height + below : 0)

  const rowAt = (event: React.PointerEvent | React.MouseEvent) => {
    const y = event.clientY - event.currentTarget.getBoundingClientRect().top
    const index = Math.floor(y / row)
    return index >= 0 && index < rows.length ? index : -1
  }
  const person = rows[pointed]

  // Words set beside the part of the picture they are about.
  const notes: { y: number; height: number; title: string; more?: string }[] = []
  if (!narrow && width - size.name - pitch * lessons.length > 170) {
    const note = (y: number, title: string, more?: string) => {
      const tall = more ? 40 : 20
      const previous = notes[notes.length - 1]
      notes.push({ y: Math.max(y - tall / 2, previous ? previous.y + previous.height + 6 : -4), height: tall, title, more })
    }
    if (survey.finished > 0) note((survey.finished * row) / 2, `${survey.finished} finished`)
    if (opening && waiting > 0)
      note(opening.y + opening.height / 2, `${waiting} at lesson ${lesson + 1}`, waitingWords(survey, lesson))
    if (lesson >= 0 && survey.earlier[lesson] > 0)
      note(rows.length * row - (survey.earlier[lesson] * row) / 2, `${survey.earlier[lesson]} on earlier lessons`)
  }

  return (
    <section className={css.shape} aria-label="Everyone on the course">
      <p className={shell.srOnly}>
        {rows.length} {rows.length === 1 ? words.one : words.many}, {lessons.length}{' '}
        {lessons.length === 1 ? 'lesson' : 'lessons'}. {survey.finished} finished.{' '}
        {lessons
          .map((_, i) => ({ i, n: survey.retry[i] + survey.ready[i] }))
          .filter(({ n }) => n > 0)
          .map(({ i, n }) => `${n} at lesson ${i + 1}`)
          .join(', ')}
      </p>

      <div className={css.columns} style={{ marginLeft: size.name }}>
        {numbers ? (
          lessons.map((item, i) => (
            <button
              key={item.id}
              type="button"
              style={{ width: pitch, paddingRight: columnGap(pitch) }}
              aria-pressed={i === lesson}
              aria-label={`Lesson ${i + 1}, ${item.title}. ${survey.retry[i] + survey.ready[i]} here now. Show them.`}
              title={item.title}
              onClick={() => onLesson(i)}
            >
              {two(i + 1)}
            </button>
          ))
        ) : (
          // A long course: the lesson is chosen from a list, not from a hair-thin column.
          <Picker
            label="Lesson"
            value={String(lesson)}
            options={[
              ...(lesson < 0 ? [{ value: '-1', text: 'Choose a lesson' }] : []),
              ...lessons.map((item, i) => ({ value: String(i), text: `Lesson ${i + 1}, ${item.title}` })),
            ]}
            onChange={(value) => onLesson(Number(value))}
          />
        )}
      </div>

      <div className={css.picture} style={{ height }}>
        {!narrow && (
          <p
            className={person ? css.pointedName : css.rowNote}
            style={{ width: size.name - 16, transform: `translateY(${person ? pointed * row + row / 2 - 10 : 0}px)` }}
          >
            {person ? person.name : `One row for each ${words.one}`}
          </p>
        )}

        <svg
          className={css.drawing}
          style={{ left: size.name }}
          width={pitch * lessons.length}
          height={height}
          aria-hidden="true"
          onPointerMove={(event) => event.pointerType !== 'touch' && setPointed(rowAt(event))}
          onPointerLeave={(event) => event.pointerType !== 'touch' && setPointed(-1)}
          onClick={(event) => {
            const index = rowAt(event)
            if (index < 0) return
            // A finger is wider than a row: the first tap says whose it is.
            if (narrow) setPointed(index)
            else onLearner(rows[index].id)
          }}
        >
          <rect width="100%" height="100%" className={css.surface} />
          <Strokes rows={rows} lessons={lessons.length} pitch={pitch} row={row} lesson={lesson} filter={filter} opening={opening} faded={!!person} />
          {person && <path d={drawRow(person, pointed, { pitch, row })} className={css.done} />}
          {opening && (
            <Opening
              lesson={lesson}
              pitch={pitch}
              drawn={pitch * lessons.length}
              y={opening.y}
              height={opening.height}
              hasTicks={survey.retry[lesson] > 0}
            />
          )}
        </svg>

        {notes.map((note) => (
          <p key={note.title} className={css.note} style={{ left: size.name + pitch * lessons.length + 24, top: note.y }}>
            <span className={shell.strong}>{note.title}</span>
            {note.more && <span className={shell.quiet}>{note.more}</span>}
          </p>
        ))}
      </div>

      {(narrow || notes.length === 0) && (
        <p className={css.readout} role="status">
          {person ? (
            <>
              <span>
                <span className={shell.strong}>{person.name}</span> · {nextStep(person)}
              </span>
              <button type="button" className={shell.textButton} onClick={() => onLearner(person.id)}>
                Open
              </button>
            </>
          ) : (
            <span className={shell.quiet}>
              {narrow ? `One row for each ${words.one}. Tap a row to see whose it is.` : summary(survey, lesson)}
            </span>
          )}
        </p>
      )}
    </section>
  )
}

/** The notes in one line, where there is no room for them beside the picture. */
function summary(survey: CourseSurvey, lesson: number): string {
  const parts: string[] = []
  const waiting = lesson >= 0 ? survey.retry[lesson] + survey.ready[lesson] : 0
  if (waiting > 0) parts.push(`${waiting} at lesson ${lesson + 1}: ${waitingWords(survey, lesson)}`)
  if (survey.finished > 0) parts.push(`${survey.finished} finished`)
  if (lesson >= 0 && survey.earlier[lesson] > 0) parts.push(`${survey.earlier[lesson]} on earlier lessons`)
  return parts.length ? `${parts.join('. ')}.` : ''
}

/** "6 to try again, 4 ready to begin" */
function waitingWords(survey: CourseSurvey, lesson: number): string {
  if (lesson < 0) return ''
  return [
    survey.retry[lesson] > 0 && `${survey.retry[lesson]} to try again`,
    survey.ready[lesson] > 0 && `${survey.ready[lesson]} ready to begin`,
  ]
    .filter(Boolean)
    .join(', ')
}

const Strokes = memo(function Strokes({
  rows,
  lessons,
  pitch,
  row,
  lesson,
  filter,
  opening,
  faded,
}: {
  rows: HomeLearner[]
  lessons: number
  pitch: number
  row: number
  lesson: number
  filter: RegisterFilter
  opening: { y: number; height: number } | null
  faded: boolean
}) {
  const picture = useMemo(
    () => drawClass(rows, lessons, { pitch, row }, (learner) => lesson < 0 || FILTERS[filter](learner, lesson)),
    [rows, lessons, pitch, row, lesson, filter]
  )
  return (
    <g className={faded ? css.faded : undefined}>
      <path d={picture.ahead} className={css.ahead} />
      {opening && (
        <rect x={lesson * pitch} y={opening.y} width={pitch - columnGap(pitch)} height={opening.height} className={css.clear} />
      )}
      <path d={picture.done.rest} className={`${css.done} ${css.rest}`} />
      <path d={picture.done.kept} className={css.done} />
      <path d={picture.retry.rest} className={`${css.retry} ${css.rest}`} />
      <path d={picture.retry.kept} className={css.retry} />
    </g>
  )
})

/** The one red mark on the page. It moves; nothing else does. */
function Opening({
  lesson,
  pitch,
  drawn,
  y,
  height,
  hasTicks,
}: {
  lesson: number
  pitch: number
  /** Width of the whole drawing, which the number stays inside. */
  drawn: number
  y: number
  height: number
  hasTicks: boolean
}) {
  const width = Math.max(pitch - columnGap(pitch), 9)
  const inside = width >= 26
  // Too narrow for its number: the number stands just over the opening, on a
  // clear patch, or just under it when the opening is at the very top.
  const labelWidth = lesson > 98 ? 32 : 24
  const labelY = y >= 20 ? -20 : height + 3
  const labelX = Math.max(-lesson * pitch, Math.min(width / 2 - labelWidth / 2, drawn - lesson * pitch - labelWidth))
  return (
    <g className={css.opening} style={{ transform: `translate(${lesson * pitch}px, ${y}px)` }}>
      <path d={drawOpening(0, 0, width, height)} />
      {inside ? (
        <text x={width / 2 + (hasTicks && width < 60 ? 5 : 0)} y={height / 2 + 5} fontSize={width < 45 ? 14 : 16}>
          {two(lesson + 1)}
        </text>
      ) : (
        <>
          <rect x={labelX} y={labelY} width={labelWidth} height={18} className={css.clear} />
          <text x={labelX + labelWidth / 2} y={labelY + 14} fontSize={15}>
            {two(lesson + 1)}
          </text>
        </>
      )}
    </g>
  )
}
