'use client'
import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Block, Empty, mainButton, plainLink, Title } from '@/adaptive/ui/parts'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { useAuth } from '@/hooks/useAuth'
import { asksFirst, goesTo, LONGEST_MESSAGE, tells, type Reach } from '@/lib/instructor-home/announce'
import { fetchReach, fetchResults, homeStore, keepFresh, RequestError, sendMessage, useHome, type HomeSnapshot } from '@/lib/instructor-home/client'
import { onDate, plainDate } from '@/lib/instructor-home/dates'
import { chancesFinding, ENOUGH, finishers, joining, lessonFinding, questionFinding, quizToOpen, standing } from '@/lib/instructor-home/results'
import { sortByName } from '@/lib/instructor-home/states'
import type { CourseResults, HomeLearner, QuizResult } from '@/lib/instructor-home/types'
import Fold from './Fold'
import { Register, strip, type Show } from './Pupils'

/** How one course is going. */
export default function Results({ slug }: { slug: string }) {
  const { user } = useAuth()
  // Another person, or another course, starts from nothing.
  return <ResultsOf key={`${user?.id} ${slug}`} slug={slug} />
}

type Courses = HomeSnapshot['courses']
type State =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'none' }
  /** With what the store knew when they were read: see `outdated`. */
  | { kind: 'ready'; results: CourseResults; refusals: number; courses: Courses }

/**
 * The names here are a copy. Once the store has heard a "no" since they were
 * read, or has a newer list of their courses without this one, the copy is not
 * shown any more, and the server is asked again whether it may be.
 */
const outdated = (state: State, refusals: number, courses: Courses) =>
  state.kind === 'ready' &&
  (state.refusals !== refusals ||
    (courses !== state.courses && !!courses && !courses.some((course) => course.id === state.results.course.id)))

function ResultsOf({ slug }: { slug: string }) {
  const { listStatus, refusals, courses } = useHome()
  const [state, setState] = useState<State>({ kind: 'loading' })
  // Goes up with every request, and when the page is left: only the last one's answer is used.
  const turn = useRef(0)
  const load = useCallback(async () => {
    const mine = ++turn.current
    let next: State
    // As it was when this was asked for: a "no" that comes before the answer counts against it.
    const { refusals, courses } = homeStore.getSnapshot()
    try {
      next = { kind: 'ready', results: await fetchResults(slug), refusals, courses }
    } catch (error) {
      // "Not yours" and "not there" are the server's own words. Anything else is a fault.
      const said = error instanceof RequestError && (error.refusal === 'course' || error.status === 404)
      next = { kind: said ? 'none' : 'failed' }
    }
    if (mine === turn.current) setState(next)
  }, [slug])
  useEffect(() => {
    const turns = turn
    load()
    return () => {
      turns.current++
    }
  }, [load])

  // Their courses are looked at again every few minutes, and on coming back, as on Home.
  useEffect(() => {
    if (!homeStore.getSnapshot().courses) homeStore.reload('list')
    return keepFresh()
  }, [])
  const old = outdated(state, refusals, courses)
  useEffect(() => {
    if (old) load()
  }, [old, refusals, courses, load])

  const retry = () => {
    setState({ kind: 'loading' })
    load()
  }

  if (listStatus === 'denied' || state.kind === 'none') {
    return (
      <Page>
        <h1 className="text-3xl font-medium tracking-tight text-gray-900 sm:text-5xl">We could not open this course.</h1>
        <p className="mb-6 mt-3 text-lg text-gray-600">
          {listStatus === 'denied' ? 'This account cannot see it. Sign in again, or ask your organisation for help.' : 'It is not one of your courses.'}
        </p>
        <Link href={listStatus === 'denied' ? '/auth/login' : '/instructor'} className={`${mainButton} hover:text-white`}>
          {listStatus === 'denied' ? 'Sign in' : 'See your courses'}
        </Link>
      </Page>
    )
  }
  if (state.kind === 'loading' || old) return <SabiPageLoader text="Opening the results..." />
  if (state.kind === 'failed') return <ConnectionProblem title="We could not open the results." onRetry={retry} />
  return <Ready results={state.results} />
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-7xl px-4 pb-24 pt-8 sm:px-6 sm:pt-10 lg:px-8">{children}</div>
    </div>
  )
}

function Ready({ results }: { results: CourseResults }) {
  const { course, words, lessons, learners, quizzes } = results
  const [show, setShow] = useState<Show>('all')
  const last = new Map(learners.map((learner) => [learner.id, learner.lastFinished]))
  return (
    <Page>
      <Link href={`/instructor/courses/${course.slug}`} className={`${plainLink} min-h-12 gap-2`}>
        <ArrowLeft aria-hidden="true" className="h-5 w-5" />
        Back to the course
      </Link>
      <div className="mt-2 max-w-5xl text-balance break-words">
        <Title as="h1" size="text-3xl sm:text-5xl">{course.title}</Title>
      </div>
      <div className="mt-3 text-pretty text-lg text-gray-600">
        {standing(results).map((line) => <p key={line}>{line}</p>)}
      </div>

      <div className="mt-8 space-y-10">
        {lessons.length > 0 && learners.length > 0 && <Lessons {...results} />}
        {learners.length > 0 && quizzes.length > 0 && <Quizzes quizzes={quizzes} learners={learners} words={words} />}
        {learners.length > 0 && (
          <section aria-labelledby="learners">
            <div className="mb-2">
              <Title id="learners">{`Your ${words.many}`}</Title>
            </div>
            <Register
              selected={results}
              show={show}
              onShow={setShow}
              more={(id) => {
                const at = last.get(id)
                return at ? `Last finished a lesson ${onDate(at)}` : null
              }}
            />
            <Joining {...results} />
          </section>
        )}
        {learners.length > 0 && <Message courseId={course.id} words={words} />}
      </div>
    </Page>
  )
}

interface Row {
  key: string
  label: string
  /** More about it, under the label. */
  detail?: string
  n: number
  of: number
  tone: string
}

/** Bars with their words and figures beside them. Somebody who cannot see the bars reads the same list. */
function Bars({ rows, drawn = true, ordered = false }: { rows: Row[]; drawn?: boolean; ordered?: boolean }) {
  const List = ordered ? 'ol' : 'ul'
  return (
    <List className="space-y-4">
      {rows.map(({ key, label, detail, n, of, tone }) => (
        <li key={key}>
          <div className="flex items-baseline justify-between gap-4 text-base">
            <span className="min-w-0 break-words text-gray-900">
              {label}
              {detail && <span className="block text-gray-600">{detail}</span>}
            </span>
            <span className="shrink-0 whitespace-nowrap text-gray-600">
              <span className="font-medium text-gray-900">{n}</span> of {of}
            </span>
          </div>
          {drawn && (
            <div aria-hidden="true" className="mt-2 h-3 overflow-hidden rounded-full bg-gray-100">
              <div className={`h-full rounded-full ${tone}`} style={{ width: `${of > 0 ? (100 * n) / of : 0}%` }} />
            </div>
          )}
        </li>
      ))}
    </List>
  )
}

const Says = ({ children }: { children: string }) => (
  <p className="text-balance break-words text-xl font-medium leading-snug tracking-tight text-gray-900 sm:text-2xl">{children}</p>
)

const NAMES = 20

/** When people joined: a sentence, and a small bar for each of twelve weeks. */
function Joining({ learners, words }: CourseResults) {
  const found = joining({ learners, words })
  if (!found) return null
  const most = Math.max(1, ...found.weeks.map((week) => week.n))
  return (
    <Fold quiet title="When they joined" className="mt-6 rounded-xl border border-gray-200 bg-white">
      <div className="border-t border-gray-200 px-5 py-6 sm:px-8">
        <Says>{found.says}</Says>
        <p className="mb-6 mt-2 text-base text-gray-600">New {words.many} in each week, by the day it began.</p>
        <ul className="space-y-1">
          {found.weeks.map(({ from, n }) => (
            <li key={from} className="grid grid-cols-[6rem_minmax(0,1fr)_2rem] items-center gap-3 text-base text-gray-600">
              <span>{plainDate(from)}</span>
              <span aria-hidden="true" className="h-2 rounded-full bg-gray-100">
                <span className="block h-full rounded-full bg-gray-400" style={{ width: `${(100 * n) / most}%` }} />
              </span>
              <span className="text-right font-medium text-gray-900">{n}</span>
            </li>
          ))}
        </ul>
      </div>
    </Fold>
  )
}

/** A fold with the names a figure is made of. */
function Who({ title, people, children }: { title: (n: number) => string; people: HomeLearner[]; children?: React.ReactNode }) {
  const [all, setAll] = useState(false)
  const inOrder = sortByName(people)
  if (people.length === 0) return null
  return (
    <Fold className="border-t border-gray-200" title={title(people.length)}>
      <div className="px-5 pb-5 sm:px-8">
        <ul className="grid gap-x-6 gap-y-2 text-base text-gray-900 sm:grid-cols-2">
          {(all ? inOrder : inOrder.slice(0, NAMES)).map((person) => <li key={person.id} className="min-w-0 break-words">{person.name}</li>)}
        </ul>
        <div className="mt-2 flex flex-wrap gap-x-6">
          {people.length > NAMES && (
            <button type="button" className={`${plainLink} min-h-12`} aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show fewer' : `Show all ${people.length}`}
            </button>
          )}
          {children}
        </div>
      </div>
    </Fold>
  )
}

const LESSONS = 10

function Lessons({ lessons, learners, words }: CourseResults) {
  const [all, setAll] = useState(false)
  const { says, lesson: at } = lessonFinding({ lessons, learners, words })
  const rows = finishers(lessons.length, learners).map((n, i) => ({
    key: lessons[i].id,
    label: `Lesson ${i + 1}`,
    detail: lessons[i].title,
    n,
    of: learners.length,
    tone: i === at ? 'bg-red-600' : 'bg-gray-400',
  }))
  // Ten together, with the one the sentence is about among them.
  const from = Math.max(0, Math.min((at ?? 0) - LESSONS / 2, rows.length - LESSONS))
  return (
    <Block id="lessons" title="Lesson by lesson">
      <div className="px-5 py-6 sm:px-8">
        <Says>{says}</Says>
        <p className="mb-6 mt-2 text-base text-gray-600">How many {words.many} have finished each lesson.</p>
        <Bars ordered rows={all ? rows : rows.slice(from, from + LESSONS)} drawn={learners.length >= ENOUGH} />
      </div>
      {rows.length > LESSONS && (
        <div className={strip}>
          <button type="button" className={`${plainLink} min-h-12`} aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${rows.length} lessons`}
          </button>
        </div>
      )}
      {at !== null && <Who title={(n) => `See the ${n} who ${n === 1 ? 'has' : 'have'} not finished lesson ${at + 1}`} people={learners.filter((learner) => learner.states[at] !== 'd')} />}
    </Block>
  )
}

function Quizzes({ quizzes, learners, words }: Pick<CourseResults, 'quizzes' | 'learners' | 'words'>) {
  const [chosen, setChosen] = useState<string | null>(null)
  const quiz = quizzes.find((one) => one.lesson.id === chosen) ?? quizToOpen(quizzes)!
  const nobody = quizzes.every((one) => one.tried === 0)
  const nameOf = ({ lesson }: QuizResult) => `Lesson ${lesson.number}: ${lesson.title}`
  return (
    <section aria-labelledby="quizzes">
      <div className="mb-2 flex min-h-12 flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <Title id="quizzes">The quizzes</Title>
        {!nobody && quizzes.length > 1 && (
          <label className="flex w-full min-w-0 items-center gap-3 text-base text-gray-600 sm:w-auto sm:max-w-full">
            Quiz in
            <select
              value={quiz.lesson.id}
              onChange={(event) => setChosen(event.target.value)}
              className="min-h-12 min-w-0 flex-1 truncate rounded-xl border border-gray-300 bg-white px-3 text-base text-gray-900 sm:max-w-96 sm:flex-none"
            >
              {quizzes.map((one) => <option key={one.lesson.id} value={one.lesson.id}>{nameOf(one)}</option>)}
            </select>
          </label>
        )}
        {!nobody && quizzes.length === 1 && <p className="min-w-0 break-words text-base text-gray-600">{nameOf(quiz)}</p>}
      </div>
      {nobody ? (
        <div className="rounded-xl border border-gray-200 bg-white"><Empty>Nobody has tried a quiz yet.</Empty></div>
      ) : (
        <div key={quiz.lesson.id} className="grid items-start gap-6 lg:grid-cols-2">
          <Chances quiz={quiz} words={words} />
          {quiz.tried > 0 && <Questions quiz={quiz} learners={learners} words={words} />}
        </div>
      )}
    </section>
  )
}

const card = 'min-w-0 rounded-xl border border-gray-200 bg-white'

function Chances({ quiz, words }: { quiz: QuizResult; words: CourseResults['words'] }) {
  const { says, support } = chancesFinding(quiz, words)
  return (
    <div className={`${card} px-5 py-6 sm:px-8`}>
      <h3 className="mb-2 text-base text-gray-600">Second chances</h3>
      <Says>{says}</Says>
      {quiz.tried > 0 && (
        <>
          <p className="mb-6 mt-2 text-base text-gray-600">{support}</p>
          <Bars
            drawn={quiz.tried >= ENOUGH}
            rows={[
              { key: 'first', label: 'Passed the first time', n: quiz.passedFirst, of: quiz.tried, tone: 'bg-gray-400' },
              { key: 'ever', label: 'Passed by now', n: quiz.passed, of: quiz.tried, tone: 'bg-green-600' },
            ]}
          />
        </>
      )}
    </div>
  )
}

const MISSED = 5

function Questions({ quiz, learners, words }: { quiz: QuizResult; learners: HomeLearner[]; words: CourseResults['words'] }) {
  const { says, support, rows } = questionFinding(quiz, words)
  const hardest = rows[0]
  const missed = new Set(hardest?.missed)
  return (
    <div className={card}>
      <div className="px-5 py-6 sm:px-8">
        <h3 className="mb-2 text-base text-gray-600">Question check</h3>
        <Says>{says}</Says>
        <p className="mt-2 text-base text-gray-600">{support}</p>
        {rows.length > 0 && (
          <div className="mt-6">
            <Bars
              rows={rows.slice(0, MISSED).map((one) => ({
                key: String(one.number),
                label: `Question ${one.number}`,
                detail: one.text,
                n: one.missed.length,
                of: one.answered,
                tone: 'bg-amber-500',
              }))}
            />
          </div>
        )}
      </div>
      {hardest && (
        <Who title={(n) => `See the ${n} who missed question ${hardest.number}`} people={learners.filter((learner) => missed.has(learner.id))}>
          <Link href={`/instructor/lessons/${quiz.lesson.id}/quiz`} className={`${plainLink} min-h-12`}>
            Open this quiz
          </Link>
        </Who>
      )}
    </div>
  )
}

/** One message to everybody on the course, by email and in Sabitek. Asked once more, with the true number, before it goes. */
function Message({ courseId, words }: { courseId: string; words: CourseResults['words'] }) {
  const [text, setText] = useState('')
  const [step, setStep] = useState<'writing' | 'counting' | 'sure' | 'sending'>('writing')
  const [reach, setReach] = useState<Reach | null>(null)
  const [told, setTold] = useState<{ good: boolean; says: string } | null>(null)
  // The day this very message was first tried: sent again with it, it goes to nobody twice.
  const day = useRef<string | null>(null)
  const ask = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    if (step === 'sure') ask.current?.focus()
  }, [step])

  // For the line above the field. Without it the line promises less, and the number is asked for again before sending.
  useEffect(() => {
    let gone = false
    fetchReach(courseId).then((answer) => !gone && setReach(answer), () => {})
    return () => {
      gone = true
    }
  }, [courseId])

  const count = async () => {
    setTold(null)
    setStep('counting')
    try {
      setReach(await fetchReach(courseId))
      setStep('sure')
    } catch {
      setStep('writing')
      setTold({ good: false, says: 'We could not count who would get it, so nothing was sent. Check your internet connection, then try again.' })
    }
  }

  const send = async () => {
    if (step === 'sending') return
    setStep('sending')
    day.current ??= new Date().toISOString().slice(0, 10)
    const result = await sendMessage(courseId, text.trim(), day.current)
    setStep('writing')
    if (result.kind === 'sent') {
      const { says, good, again } = tells(result.delivery, words)
      setTold({ says, good })
      if (again) return
      setText('')
      day.current = null
    } else if (result.kind === 'not-sent') {
      setTold({ good: false, says: result.reason })
    } else {
      setTold({ good: false, says: 'We lost the connection while it was being sent. Send it again to be sure. Nobody gets it twice.' })
    }
  }

  return (
    <Block id="message" title={`Write to your ${words.many}`}>
      <div className="px-5 py-6 sm:px-8">
        <label htmlFor="message-text" className="mb-3 block text-base text-gray-600">
          {goesTo(reach)}
        </label>
        <textarea
          id="message-text"
          rows={4}
          maxLength={LONGEST_MESSAGE}
          value={text}
          readOnly={step !== 'writing'}
          onChange={(event) => {
            setText(event.target.value)
            setTold(null)
            day.current = null
          }}
          className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-base text-gray-900 focus:border-red-600 focus:outline-none focus:ring-2 focus:ring-red-100"
        />
        {step === 'writing' || step === 'counting' ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <button type="button" className={mainButton} disabled={!text.trim() || step === 'counting'} onClick={count}>
              {step === 'counting' ? 'One moment...' : 'Send message'}
            </button>
            {text.length > LONGEST_MESSAGE - 200 && <span className="text-base text-gray-600">{LONGEST_MESSAGE - text.length} letters left</span>}
          </div>
        ) : (
          <div className="mt-3">
            <p ref={ask} tabIndex={-1} className="text-base font-medium text-gray-900 outline-none">
              {asksFirst(reach!, words)}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
              <button type="button" className={mainButton} aria-disabled={step === 'sending'} onClick={send}>
                {step === 'sending' ? 'Sending...' : 'Yes, send it'}
              </button>
              {step === 'sure' && (
                <button type="button" className={`${plainLink} min-h-12`} onClick={() => setStep('writing')}>
                  Not yet
                </button>
              )}
            </div>
          </div>
        )}
        <p role="status" className={`mt-3 text-base empty:hidden ${told?.good ? 'text-green-700' : 'text-amber-700'}`}>
          {told?.says}
        </p>
      </div>
    </Block>
  )
}
