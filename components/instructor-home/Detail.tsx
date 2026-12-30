'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import FullLayer from '@/components/shell/FullLayer'
import { Icon } from '@/components/shell/icons'
import shell from '@/components/shell/shell.module.css'
import { fetchLearner, fetchLesson } from '@/lib/instructor-home/client'
import { plainDate } from '@/lib/instructor-home/dates'
import { groupName, nextStep, stateInWords, surveyCourse } from '@/lib/instructor-home/states'
import type { HomeLearner, HomeSelected, LearnerDetail, LessonDetail, LessonState } from '@/lib/instructor-home/types'
import css from './home.module.css'

/**
 * One learner's record or one lesson's results. Beside the register on a
 * laptop, over the page on a phone. It opens at once with what the register
 * already knows; attempts and results follow.
 */
export default function Detail({
  selected,
  learnerId,
  lessonId,
  overlay,
  onClose,
}: {
  selected: HomeSelected
  learnerId: string | null
  lessonId: string | null
  overlay: boolean
  onClose: () => void
}) {
  const learner = learnerId ? selected.learners.find((item) => item.id === learnerId) : undefined
  const lesson = lessonId ? selected.lessons.findIndex((item) => item.id === lessonId) : -1
  if (!learner && lesson < 0) return null

  const title = learner ? learner.name : selected.lessons[lesson].title
  const body = learner ? (
    <Learner key={learner.id} learner={learner} selected={selected} />
  ) : (
    <Lesson key={lesson} index={lesson} selected={selected} />
  )

  if (overlay) {
    return (
      <FullLayer label={title} back="Course register" onClose={onClose}>
        {() => (
          <div className={css.detailPage}>
            <h2 className={shell.h1}>{title}</h2>
            {body}
          </div>
        )}
      </FullLayer>
    )
  }
  return <Beside title={title} body={body} onClose={onClose} />
}

function Beside({ title, body, onClose }: { title: string; body: React.ReactNode; onClose: () => void }) {
  const [heading, setHeading] = useState<HTMLHeadingElement | null>(null)

  // The focus goes to the record when it opens, and Escape closes it.
  useEffect(() => {
    heading?.focus({ preventScroll: true })
  }, [heading, title])
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onClose()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [onClose])

  return (
    <aside className={css.beside} aria-label={title}>
      <div className={css.besideTop}>
        <h2 ref={setHeading} tabIndex={-1} className={shell.h2}>
          {title}
        </h2>
        <button type="button" className={shell.iconButton} aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {body}
    </aside>
  )
}

type Loaded<T> = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; data: T }

function useDetail<T>(ask: () => Promise<T>): [Loaded<T>, () => void] {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: 'loading' })
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    let current = true
    ask()
      .then((data) => current && setLoaded({ state: 'ready', data }))
      .catch(() => current && setLoaded({ state: 'failed' }))
    return () => {
      current = false
    }
    // Each record is its own component (see the keys above), so this runs once,
    // and again when "Try again" is pressed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turn])
  return [
    loaded,
    () => {
      setLoaded({ state: 'loading' })
      setTurn(turn + 1)
    },
  ]
}

function Failed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <p className={css.detailNote} role="alert">
      We couldn’t load {what}.{' '}
      <button type="button" className={shell.textButton} onClick={onRetry}>
        Try again
      </button>
    </p>
  )
}

const STEP_CLASS: Record<LessonState, string> = { d: css.markDone, r: css.markRetry, o: css.markOpen, l: css.markAhead }

function Learner({ learner, selected }: { learner: HomeLearner; selected: HomeSelected }) {
  const { course, lessons, words } = selected
  const [loaded, retry] = useDetail<LearnerDetail>(() => fetchLearner(course.id, learner.id))
  const done = learner.states.split('d').length - 1
  const record = loaded.state === 'ready' ? loaded.data : null

  return (
    <>
      <p className={css.detailLead}>
        {learner.next < 0 ? 'Course complete.' : `Next: ${nextStep(learner)}.`} {done} of {lessons.length}{' '}
        {lessons.length === 1 ? 'lesson' : 'lessons'} completed.
      </p>
      <p className={shell.quiet}>
        {record ? (record.joined ? `Joined ${plainDate(record.joined)}` : 'No joining date recorded') : '\u00a0'}
      </p>
      {record?.behind && (
        <p className={css.detailNote}>
          Their programme keeps this course closed until they finish {record.behind}.
        </p>
      )}
      {loaded.state === 'failed' && <Failed what="quiz attempts and dates" onRetry={retry} />}

      <ol className={css.steps}>
        {lessons.map((lesson, i) => {
          const state = learner.states[i] as LessonState
          const completed = record?.completed.find((item) => item.lesson === lesson.id)
          const attempts = record?.attempts.filter((item) => item.lesson === lesson.id) ?? []
          return (
            <li key={lesson.id}>
              <span className={`${css.mark} ${STEP_CLASS[state]}`} aria-hidden="true" />
              <div>
                <p>
                  <span className={css.stepNumber}>{i + 1}.</span> {lesson.title}
                </p>
                <p className={state === 'r' ? css.stepAgain : shell.quiet}>
                  {state === 'd' && completed
                    ? `Completed ${plainDate(completed.at)}`
                    : stateInWords(learner, i)}
                </p>
                {attempts.length > 0 && (
                  <ul className={css.attempts}>
                    {attempts.map((attempt, n) => (
                      <li key={n}>
                        Quiz {attempt.score}%, {attempt.passed ? 'passed' : 'not passed yet'}
                        <span className={shell.quiet}> {plainDate(attempt.at)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          )
        })}
      </ol>

      <p className={css.detailNote}>
        You can write to every {words.one} on this course at once from{' '}
        <Link className={css.inlineLink} href={`/instructor/courses/${course.slug}/analytics`}>
          course analytics
        </Link>
        .
      </p>
    </>
  )
}

function Lesson({ index, selected }: { index: number; selected: HomeSelected }) {
  const { course, lessons, learners, words } = selected
  const lesson = lessons[index]
  const [loaded, retry] = useDetail<LessonDetail>(() => fetchLesson(course.id, lesson.id))
  const survey = surveyCourse(learners, lessons.length)
  const facts: [string, number][] = [
    [groupName('past', index), survey.past[index]],
    ['Need another try', survey.retry[index]],
    ['Have it next', survey.next[index]],
    ['On earlier lessons', survey.earlier[index]],
  ]
  const results = loaded.state === 'ready' ? loaded.data : null
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

  return (
    <>
      <p className={css.detailLead}>
        Lesson {index + 1} of {lessons.length}
        {lesson.passMark !== null && ` · Pass mark ${lesson.passMark}%`}
      </p>
      <dl className={css.facts}>
        {facts.map(([label, n]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{n}</dd>
          </div>
        ))}
      </dl>

      <h3 className={`${shell.h3} ${css.detailHeading}`}>Quiz results</h3>
      {lesson.passMark === null ? (
        <p className={css.detailNote}>This lesson has no quiz.</p>
      ) : loaded.state === 'loading' ? (
        <p className={css.detailNote} role="status">
          Loading results
        </p>
      ) : loaded.state === 'failed' ? (
        <Failed what="the quiz results" onRetry={retry} />
      ) : results && results.attempts === 0 ? (
        <p className={css.detailNote}>Nobody has tried this quiz yet.</p>
      ) : (
        results && (
          <>
            <p className={css.detailNote}>
              {count(results.attempts, 'attempt', 'attempts')} by {count(results.people, 'person', 'people')}.{' '}
              {results.peoplePassed} of them {results.peoplePassed === 1 ? 'has' : 'have'} passed. Average score{' '}
              {results.averageScore}%.
            </p>
            {results.counted < results.attempts && results.changedAt && (
              <p className={css.detailNote}>
                The quiz was last changed on {plainDate(results.changedAt)}. The questions below count the{' '}
                {count(results.counted, 'attempt', 'attempts')} made since then, because older answers may be to
                different words.
              </p>
            )}
            <ol className={css.questions}>
              {results.questions.map((question, i) => (
                <li key={i}>
                  <p>
                    <span className={css.stepNumber}>{i + 1}.</span> {question.text}
                  </p>
                  <span className={css.meter} aria-hidden="true">
                    <span
                      style={{ transform: `scaleX(${question.answers ? question.correct / question.answers : 0})` }}
                    />
                  </span>
                  <p className={shell.quiet}>
                    {question.answers === 0
                      ? 'No answers counted'
                      : `${question.correct} of ${count(question.answers, 'answer', 'answers')} correct, from ${count(question.people, 'person', 'people')}`}
                  </p>
                </li>
              ))}
            </ol>
            <p className={css.detailNote}>
              Every attempt is counted, so a {words.one} who tried twice has answered twice.
            </p>
          </>
        )
      )}

      <p className={css.detailLinks}>
        {lesson.passMark !== null && (
          <Link className={css.inlineLink} href={`/instructor/lessons/${lesson.id}/quiz`}>
            Edit this quiz
          </Link>
        )}
        <Link className={css.inlineLink} href={`/instructor/courses/${course.slug}/analytics`}>
          Course analytics
        </Link>
      </p>
    </>
  )
}
