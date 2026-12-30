'use client'
import { useMemo } from 'react'
import shell from '@/components/shell/shell.module.css'
import { plainDate } from '@/lib/instructor-home/dates'
import { columnGap, type Span } from '@/lib/instructor-home/picture'
import { matches } from '@/lib/instructor-home/search'
import {
  FILTERS,
  groupName,
  isRetrying,
  nextStep,
  stateInWords,
  type CourseSurvey,
} from '@/lib/instructor-home/states'
import type { HomeLearner, HomeSelected, LessonState } from '@/lib/instructor-home/types'
import type { View } from './Home'
import LessonWindow, { type Window } from './LessonWindow'
import type { Measure } from './measure'
import css from './home.module.css'

const ROWS = 50
const two = (n: number) => String(n).padStart(2, '0')
const capital = (word: string) => word[0].toUpperCase() + word.slice(1)

interface Props {
  selected: HomeSelected
  /** By name. */
  rows: HomeLearner[]
  survey: CourseSurvey
  size: Measure
  window: Window
  view: View
  openLearner: string | null
  heading: React.RefObject<HTMLHeadingElement | null>
  onView: (change: Partial<View>) => void
  onLearner: (id: string) => void
  onResults: (lesson: number) => void
}

/** The course register: every learner by name, a mark for each lesson, and what comes next. */
export default function Register(props: Props) {
  const { selected, rows, survey, size, window, view, openLearner, heading, onView, onLearner, onResults } = props
  const { lessons, words } = selected
  const { lesson, filter, query, page } = view

  const listed = useMemo(
    () =>
      rows.filter(
        (learner) =>
          (lesson < 0 || FILTERS[filter](learner, lesson)) && (query.trim() === '' || matches(learner.name, query))
      ),
    [rows, filter, lesson, query]
  )
  const pages = Math.max(1, Math.ceil(listed.length / ROWS))
  const current = Math.min(page, pages - 1)
  const shown = listed.slice(current * ROWS, (current + 1) * ROWS)

  const turn = (to: number) => {
    onView({ page: to })
    heading.current?.scrollIntoView({ block: 'start' })
    heading.current?.focus({ preventScroll: true })
  }

  // Shorter words on a phone, so the whole line of filters fits across it.
  const label = (long: string, short: string) => (size.narrow ? short : long)
  const groups = (['all', 'past', 'retry', 'next', 'earlier'] as const).map((group) => ({
    group,
    name: groupName(group, lesson, size.narrow),
    people: group === 'all' ? rows.length : (survey[group][lesson] ?? 0),
  }))

  return (
    <section className={css.register} aria-labelledby="register-title">
      <div className={css.registerTop}>
        <h2 id="register-title" ref={heading} tabIndex={-1} className={shell.h2}>
          Course register
        </h2>
        {size.narrow && lesson >= 0 && (
          <button type="button" className={shell.textButton} onClick={() => onResults(lesson)}>
            Results for lesson {lesson + 1}
          </button>
        )}
        {lesson >= 0 && rows.length > 1 && (
          <div className={css.filters} role="group" aria-label={`Show by lesson ${lesson + 1}`}>
            {!size.narrow && <span className={css.filterLead}>At lesson {lesson + 1}</span>}
            {groups
              .filter(({ group, people }) => group === 'all' || people > 0)
              .map(({ group, name, people }) => (
                <button
                  key={group}
                  type="button"
                  aria-pressed={filter === group || (filter === 'waiting' && (group === 'retry' || group === 'next'))}
                  onClick={() => onView({ filter: group, page: 0 })}
                >
                  <span>
                    {name}: {people}
                  </span>
                </button>
              ))}
          </div>
        )}
      </div>

      <div className={css.keyRow}>
        {/* What the marks mean. Each mark also says it in words to a screen reader. */}
        <p className={css.key} aria-hidden="true">
          <span>
            <Mark state="d" /> {label('Completed', 'Done')}
          </span>
          <span>
            <Mark state="o" /> {label('Next lesson', 'Next')}
          </span>
          <span>
            <Mark state="r" /> {label('Needs another try', 'Try again')}
          </span>
          <span>
            <Mark state="l" /> {label('Not open yet', 'Not open')}
          </span>
        </p>
        {/* On a phone, Search in the bottom bar finds a name and opens the record. */}
        {!size.narrow && rows.length > 12 && (
          <input
            type="search"
            className={css.find}
            aria-label={`Find a ${words.one} by name`}
            placeholder={`Find a ${words.one}`}
            autoComplete="off"
            value={query}
            onChange={(event) => onView({ query: event.target.value, page: 0 })}
          />
        )}
      </div>

      {listed.length === 0 ? (
        <p className={css.nobody} role="status">
          No {words.one} here matches.{' '}
          <button type="button" className={shell.textButton} onClick={() => onView({ query: '', filter: 'all', page: 0 })}>
            Show everyone
          </button>
        </p>
      ) : size.narrow ? (
        <NarrowTable
          rows={shown}
          lessons={lessons}
          words={words}
          span={window.span}
          lesson={lesson}
          onLearner={onLearner}
        />
      ) : (
        <WideTable
          rows={shown}
          selected={selected}
          size={size}
          window={window}
          lesson={lesson}
          openLearner={openLearner}
          onLearner={onLearner}
          onResults={onResults}
        />
      )}

      {pages > 1 && (
        <nav className={css.pager} aria-label="Register pages">
          <span className={shell.quiet}>
            {current * ROWS + 1} to {current * ROWS + shown.length} of {listed.length}
          </span>
          {current > 0 && (
            <button type="button" className={shell.textButton} onClick={() => turn(current - 1)}>
              Previous {ROWS}
            </button>
          )}
          {current < pages - 1 && (
            <button type="button" className={shell.textButton} onClick={() => turn(current + 1)}>
              Next {Math.min(ROWS, listed.length - (current + 1) * ROWS)}
            </button>
          )}
        </nav>
      )}
    </section>
  )
}

const MARK_CLASS: Record<LessonState, string> = { d: css.markDone, r: css.markRetry, o: css.markOpen, l: css.markAhead }

function Mark({ state, label }: { state: LessonState; label?: string }) {
  return <span className={`${css.mark} ${MARK_CLASS[state]}`} role={label ? 'img' : undefined} aria-label={label} />
}

function WideTable({
  rows,
  selected,
  size,
  window,
  lesson,
  openLearner,
  onLearner,
  onResults,
}: {
  rows: HomeLearner[]
  selected: HomeSelected
  size: Measure
  window: Window
  lesson: number
  openLearner: string | null
  onLearner: (id: string) => void
  onResults: (lesson: number) => void
}) {
  const { lessons, words, course } = selected
  const { column } = size
  const { from, to } = window.span
  const columns = lessons.slice(from, to)
  const gap = columnGap(column)

  return (
    <>
      {/* When the shape is in windows as well, the control stands over the shape. */}
      {!size.shapeInWindows && <LessonWindow lessons={lessons} window={window} />}
      <table className={css.table}>
        <caption className={shell.srOnly}>
          {course.title}: where each {words.one} is, lesson by lesson
        </caption>
        <colgroup>
          <col style={{ width: size.name }} />
          {columns.map((item) => (
            <col key={item.id} style={{ width: column }} />
          ))}
          <col />
          {size.last > 0 && <col style={{ width: size.last }} />}
        </colgroup>
        <thead>
          <tr>
            <th scope="col">{capital(words.one)}</th>
            {columns.map((item, i) => (
              <th key={item.id} scope="col" className={from + i === lesson ? css.here : undefined}>
                <button
                  type="button"
                  className={css.lessonHead}
                  style={{ paddingRight: gap }}
                  title={item.title}
                  aria-label={`Lesson ${from + i + 1}, ${item.title}. Open its results`}
                  onClick={() => onResults(from + i)}
                >
                  {two(from + i + 1)}
                </button>
              </th>
            ))}
            <th scope="col" className={css.nextCell}>
              Next step
            </th>
            {size.last > 0 && (
              <th scope="col" className={css.lastCell}>
                Last completion
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((learner) => (
            <tr key={learner.id} className={learner.id === openLearner ? css.openRow : undefined}>
              <th scope="row">
                <button type="button" className={css.nameButton} onClick={() => onLearner(learner.id)}>
                  {learner.name}
                </button>
              </th>
              {columns.map((item, i) => {
                const state = learner.states[from + i] as LessonState
                return (
                  <td key={item.id} className={from + i === lesson ? css.here : undefined} style={{ paddingRight: gap }}>
                    <Mark state={state} label={`Lesson ${from + i + 1}: ${stateInWords(learner, from + i)}`} />
                  </td>
                )
              })}
              <td className={`${css.nextCell} ${isRetrying(learner) ? css.again : ''}`}>{nextStep(learner)}</td>
              {size.last > 0 && (
                <td className={css.lastCell}>{learner.last ? plainDate(learner.last) : 'None yet'}</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

/** On a phone: the name and the next step, with the whole line under them. */
function NarrowTable({
  rows,
  lessons,
  words,
  span,
  lesson,
  onLearner,
}: {
  rows: HomeLearner[]
  lessons: HomeSelected['lessons']
  words: HomeSelected['words']
  /** The lessons on the line: all of them, or the window the shape shows. */
  span: Span
  lesson: number
  onLearner: (id: string) => void
}) {
  return (
    <table className={css.cards}>
      {/* Read out, not drawn: a name beside a next step explains itself, and the height goes to the names. */}
      <thead className={shell.srOnly}>
        <tr>
          <th scope="col">{capital(words.one)}</th>
          <th scope="col">Next step</th>
        </tr>
      </thead>
      {rows.map((learner) => {
        const done = learner.states.split('d').length - 1
        return (
          <tbody key={learner.id}>
            <tr>
              <th scope="row">
                <button type="button" className={css.nameButton} onClick={() => onLearner(learner.id)}>
                  {learner.name}
                </button>
              </th>
              <td className={isRetrying(learner) ? css.again : undefined}>{nextStep(learner)}</td>
            </tr>
            <tr>
              <td colSpan={2}>
                <span className={css.line} role="img" aria-label={`${done} of ${lessons.length} lessons completed`}>
                  {lessons.slice(span.from, span.to).map((item, i) => (
                    <span
                      key={item.id}
                      className={`${css.mark} ${MARK_CLASS[learner.states[span.from + i] as LessonState]} ${span.from + i === lesson ? css.lineHere : ''}`}
                    />
                  ))}
                </span>
              </td>
            </tr>
          </tbody>
        )
      })}
    </table>
  )
}
