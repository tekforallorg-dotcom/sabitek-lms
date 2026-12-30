'use client'
import Image from 'next/image'
import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import SabiLoader from '@/components/ui/SabiLoader'
import { useAuth } from '@/hooks/useAuth'
import {
  RequestError,
  fetchInbox,
  homeStore,
  sendAnswer,
  useHome,
  type AnswerResult,
} from '@/lib/instructor-home/client'
import {
  addAnswer,
  addPage,
  answersOnTheWay,
  draftIsSpent,
  readAgain,
  recounted,
  type HeldInbox,
  type HeldQuestion,
} from '@/lib/instructor-home/inbox'
import { shortDate } from '@/lib/instructor-home/dates'
import type { HomeCourse } from '@/lib/instructor-home/types'
import { initials } from '@/lib/instructor-home/plain'
import { redButton } from './Welcome'

const LONGEST_ANSWER = 3000
const textButton =
  'min-h-12 text-base font-medium text-red-600 underline underline-offset-4 hover:text-red-700 disabled:opacity-50 cursor-pointer'

/**
 * The questions inbox: the unanswered ones first, first asked first, answered
 * where they stand. Which course and which list are in the address, so Home
 * can open it on the course its sentence was about.
 */
export default function Questions() {
  const { user } = useAuth()
  const { courses, listStatus, refusals } = useHome()
  const params = useSearchParams()
  const pathname = usePathname()
  const asked = params.get('course')
  // A course that is not on their list is not asked about: an old bookmark, or
  // one that has gone to somebody else.
  const courseId = asked && (!courses || courses.some((course) => course.id === asked)) ? asked : null
  const answered = params.get('show') === 'answered'

  useEffect(() => {
    homeStore.reload('list')
  }, [])

  const show = useCallback(
    (next: { course: string | null; answered: boolean }) => {
      const query = new URLSearchParams()
      if (next.course) query.set('course', next.course)
      if (next.answered) query.set('show', 'answered')
      window.history.replaceState(null, '', query.size ? `${pathname}?${query}` : pathname)
    },
    [pathname]
  )

  // Kept here and not in the list below, which a refusal takes off the page.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  // Answers that came in after the list they were sent from had gone (another tab
  // or course was chosen): the list there now was read before them, and is read again.
  const [lateAnswers, setLateAnswers] = useState(0)
  const answeredLate = (visit: number) => {
    if (here.current && homeStore.visit() === visit) setLateAnswers((n) => n + 1)
  }
  const leaveCourse = (refused: string) => {
    if (here.current && new URLSearchParams(window.location.search).get('course') === refused) {
      show({ course: null, answered })
    }
  }

  if (listStatus === 'denied') {
    return (
      <Page>
        <h1 className="text-3xl font-medium tracking-tight">We could not open your questions.</h1>
        <p className="mt-3 text-lg text-gray-600">This account cannot see them. Sign in again, or ask your school for help.</p>
      </Page>
    )
  }

  const options = [
    { value: '', text: 'All courses' },
    ...(courses ?? []).map((course) => ({ value: course.id, text: course.title })),
  ]

  return (
    <Page>
      {options.length > 2 && (
        <label className="mb-6 flex w-full max-w-md items-center gap-2 text-base text-gray-600">
          Course
          <select
            value={courseId ?? ''}
            onChange={(event) => show({ course: event.target.value || null, answered })}
            className="min-h-12 min-w-0 flex-1 truncate rounded-xl border border-gray-300 bg-white px-3 text-base text-gray-900"
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.text}
              </option>
            ))}
          </select>
        </label>
      )}
      {listStatus === 'failed' && (
        <p role="alert" className="mb-6 text-base text-gray-700">
          We could not load your list of courses.{' '}
          <button type="button" className={textButton} onClick={() => homeStore.reload('list')}>
            Try again
          </button>
        </p>
      )}
      {/* Another person, course or list is another inbox, and so is the same one
          after a refusal of any kind, or once a course is no longer theirs:
          nothing carries over. It waits for the courses, so that a course that
          goes away while it is read is noticed. */}
      {!courses && listStatus === 'loading' ? (
        <Opening />
      ) : (
        <List
          key={`${user?.id} ${courseId} ${answered} ${refusals} ${courses !== null}`}
          courseId={courseId}
          answered={answered}
          onAnswered={(next) => show({ course: courseId, answered: next })}
          courses={courses}
          listIsNew={listStatus === 'ready'}
          lateAnswers={lateAnswers}
          onAnsweredLate={answeredLate}
          onRefused={leaveCourse}
        />
      )}
    </Page>
  )
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-4xl px-4 pb-24 pt-8 sm:px-6 sm:pt-10 lg:px-8">{children}</div>
    </div>
  )
}

function Opening() {
  return (
    <>
      <h1 className="text-balance text-3xl font-medium tracking-tight sm:text-4xl">Questions</h1>
      <SabiLoader text="Opening questions..." className="py-16" />
    </>
  )
}

function List({
  courseId,
  answered,
  courses,
  listIsNew,
  lateAnswers,
  onAnswered,
  onAnsweredLate,
  onRefused,
}: {
  courseId: string | null
  courses: HomeCourse[] | null
  /** False when `courses` could not be read again: some may be missing from it. */
  listIsNew: boolean
  /** Goes up when an answer sent from an earlier list has come in. */
  lateAnswers: number
  onAnsweredLate: (visit: number) => void
  answered: boolean
  onAnswered: (answered: boolean) => void
  onRefused: (courseId: string) => void
}) {
  const { user } = useAuth()
  const [inbox, setInbox] = useState<HeldInbox | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  // Undefined until somebody chooses: then the first unanswered one is open.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined)
  const [onTheWay] = useState(answersOnTheWay)
  const refused = useRef(onRefused)
  useEffect(() => {
    refused.current = onRefused
  }, [onRefused])

  // An answer that comes after this inbox has gone (another person, course or
  // page) changes nothing and asks for nothing.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])

  // Only the newest reading of the inbox is used.
  const reading = useRef(0)
  const load = useCallback(
    async (after: string | null) => {
      const mine = ++reading.current
      const visit = homeStore.visit()
      const countsHold = onTheWay.mark()
      try {
        const page = await fetchInbox(courseId, answered, after)
        if (!here.current || mine !== reading.current) return
        const counts = countsHold()
        setInbox((held) => addPage(after ? held : null, page, counts))
        setState('ready')
      } catch (error) {
        const problem = error instanceof RequestError ? error : null
        // This course is not theirs, or not there: the page shows what is. By
        // now the refusal has usually taken this list away already.
        if (courseId && problem && (problem.refusal === 'course' || [400, 404].includes(problem.status))) {
          if (homeStore.visit() === visit) refused.current(courseId)
        } else if (here.current && mine === reading.current) {
          setState('failed')
        }
      }
    },
    [courseId, answered, onTheWay]
  )
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- set when the answer arrives
    load(null)
  }, [load, lateAnswers])

  // A question of a course that is not on the newest list is not shown. The
  // list may be the older of the two, so it is asked for again; if the course is
  // still not on it, the inbox is.
  // Once left out it stays out until a list has it, whatever fails meanwhile.
  const [leftOut, setLeftOut] = useState<string[]>([])
  const unlisted = (question: HeldQuestion) =>
    !courseId &&
    !!courses &&
    !courses.some((course) => course.id === question.course.id) &&
    (listIsNew || leftOut.includes(question.course.id))
  const stranger = inbox?.questions.find(unlisted)?.course.id ?? null
  const checked = useRef(new Map<string, number>())
  useEffect(() => {
    if (!stranger) return
    const times = checked.current.get(stranger) ?? 0
    checked.current.set(stranger, times + 1)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- remembered from the newest list
    setLeftOut((ids) => (ids.includes(stranger) ? ids : [...ids, stranger]))
    if (times === 0) homeStore.reload('list')
    else if (times === 1) load(null)
  }, [stranger, courses, load])

  const again = (after: string | null) => {
    setState('loading')
    load(after)
  }

  if (!inbox) {
    if (state === 'failed') {
      return (
        <div role="alert">
          <h1 className="text-balance text-3xl font-medium tracking-tight sm:text-4xl">We couldn’t open the questions.</h1>
          <p className="mt-3 text-pretty text-lg text-gray-600">Check your connection and try again.</p>
          <button type="button" className={`${redButton} mt-6`} onClick={() => again(null)}>
            Try again
          </button>
        </div>
      )
    }
    return <Opening />
  }

  const listed = inbox.questions.filter((question) => !unlisted(question))
  const waiting = listed.filter((question) => !question.answer && !question.gone)
  const open = chosen === undefined ? waiting[0]?.id : chosen
  const { support, title } = heading(inbox, answered ? null : (waiting[0]?.askedAt ?? null))

  const recount = async () => {
    const countsHold = onTheWay.mark()
    const mine = reading.current
    const asOf = new Set(inbox.questions.map((question) => question.id))
    const writing = (id: string) => !!drafts.get(`${user?.id} ${id}`)?.trim()
    try {
      const page = await readAgain(inbox, async (after) => {
        if (!here.current) throw new Error('This list has gone')
        return fetchInbox(courseId, answered, after)
      })
      if (!here.current || mine !== reading.current) return
      // Another answer has gone out since: its own recount follows.
      if (countsHold()) setInbox((held) => recounted(held, page, asOf, writing))
    } catch {
      // The counts stay as they are; a refusal has been acted on already.
    }
  }

  const send = async ({ id, course }: HeldQuestion, text: string): Promise<AnswerResult> => {
    const visit = homeStore.visit()
    onTheWay.sending()
    const result = await sendAnswer(id, course.id, text)
    onTheWay.settled()
    if (!here.current) {
      onAnsweredLate(visit)
      return result
    }
    // Refused: this list is on its way out (see the key above).
    if (result.kind === 'refused') return result
    if (result.kind !== 'failed') {
      const { kind: outcome, at } = result
      setInbox((held) => addAnswer(held, id, { text: outcome === 'sent' ? text : result.answer, at, outcome }))
      // The next one waiting opens by itself, unless another was opened meanwhile.
      setChosen((now) => (now === id ? undefined : now))
    }
    recount()
    return result
  }

  return (
    <>
      <h1 className="text-balance text-3xl font-medium tracking-tight sm:text-4xl">{title}</h1>
      <p className="mt-3 text-pretty text-lg text-gray-600">{support}</p>

      {inbox.waiting + inbox.answered === 0 && (
        <div className="relative mt-8 h-56 overflow-hidden rounded-xl border border-gray-200 bg-white sm:h-96">
          <Image src="/illustrations/cover-general.webp" alt="" fill unoptimized className="object-cover object-[50%_20%]" />
        </div>
      )}

      {inbox.waiting + inbox.answered > 0 && (
        <div className="mt-6 flex flex-wrap gap-x-6 border-b border-gray-200" role="group" aria-label="Show">
          <button type="button" aria-pressed={!answered} className={`-mb-px min-h-12 border-b-2 text-base font-medium cursor-pointer ${!answered ? 'border-red-600 text-red-600' : 'border-transparent text-gray-600 hover:text-gray-900'}`} onClick={() => onAnswered(false)}>
            To answer ({inbox.waiting})
          </button>
          <button type="button" aria-pressed={answered} className={`-mb-px min-h-12 border-b-2 text-base font-medium cursor-pointer ${answered ? 'border-red-600 text-red-600' : 'border-transparent text-gray-600 hover:text-gray-900'}`} onClick={() => onAnswered(true)}>
            Answered ({inbox.answered})
          </button>
        </div>
      )}

      {listed.length > 0 && (
        <ul className="mt-6 space-y-4">
          {listed.map((question) => (
            <li key={question.id}>
              <Question
                question={question}
                showCourse={!courseId}
                open={question.id === open}
                onOpen={(value) => setChosen(value ? question.id : null)}
                onSend={(text) => send(question, text)}
                onDiscard={() =>
                  setInbox((held) => held && { ...held, questions: held.questions.filter(({ id }) => id !== question.id) })
                }
              />
            </li>
          ))}
        </ul>
      )}

      {inbox.after && (
        <div className="mt-6">
          {state === 'failed' && <p role="alert">We couldn’t load more questions.</p>}
          <button
            type="button"
            className={textButton}
            disabled={state === 'loading'}
            onClick={() => again(inbox.after)}
          >
            {state === 'loading' ? 'Loading more' : state === 'failed' ? 'Try again' : 'Show more questions'}
          </button>
        </div>
      )}
    </>
  )
}

function heading(inbox: HeldInbox, oldest: string | null): { title: string; support: string } {
  if (inbox.waiting === 0) {
    return {
      title: 'No questions to answer.',
      support:
        inbox.answered === 0
          ? 'When a learner asks something inside a lesson, it comes here.'
          : 'Everything your learners have asked has an answer.',
    }
  }
  return {
    title: inbox.waiting === 1 ? '1 question to answer.' : `${inbox.waiting} questions to answer.`,
    support: oldest ? `The first was asked ${onDate(oldest)}.` : 'Choose “To answer” to see them.',
  }
}

/** "today", "yesterday" or "on 17 Oct", for the middle of a sentence. */
function onDate(iso: string): string {
  const date = shortDate(iso)
  return date === 'Today' || date === 'Yesterday' ? date.toLowerCase() : `on ${date}`
}

/**
 * What was being written, by question, until it is sent. Kept while moving
 * about the instructor's pages, and for the person who wrote it only.
 */
const drafts = new Map<string, string>()

function Question({
  question,
  showCourse,
  open,
  onOpen,
  onSend,
  onDiscard,
}: {
  question: HeldQuestion
  showCourse: boolean
  open: boolean
  onOpen: (open: boolean) => void
  onSend: (text: string) => Promise<AnswerResult>
  onDiscard: () => void
}) {
  const { user } = useAuth()
  const { id, name, answer, answeredAt, outcome } = question
  const draftKey = `${user?.id} ${id}`
  const [text, setText] = useState(() => drafts.get(draftKey) ?? '')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const pressed = useRef(false)

  // Opened by hand, the cursor goes into the field. Opened by the page, the
  // focus stays where the person left it.
  useEffect(() => {
    if (open && pressed.current) field.current?.focus()
    pressed.current = false
  }, [open])

  const discard = () => {
    drafts.delete(draftKey)
    setText('')
  }

  const send = async (event: React.FormEvent) => {
    event.preventDefault()
    if (sending) return
    const clean = text.trim()
    if (!clean) {
      setProblem('Write an answer first.')
      field.current?.focus()
      return
    }
    setSending(true)
    setProblem(null)
    const result = await onSend(clean)
    setSending(false)
    if (result.kind === 'failed') return setProblem(result.reason)
    // Unless something newer has been written meanwhile, on another list.
    if (draftIsSpent(result.kind) && drafts.get(draftKey)?.trim() === clean) drafts.delete(draftKey)
  }

  return (
    <article className="rounded-xl border border-gray-200 bg-white p-5 sm:p-6" aria-labelledby={`asked-${id}`}>
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gray-100 text-sm font-medium text-gray-700"
        >
          {initials(name)}
        </span>
        <h2 id={`asked-${id}`} className="min-w-0 flex-1 text-base font-medium">
          {name}
        </h2>
        <p className="text-base text-gray-600">
          <time dateTime={question.askedAt}>{shortDate(question.askedAt)}</time>
        </p>
      </div>
      <div className="mt-4">
        <p className="mb-2 whitespace-pre-wrap text-pretty text-xl text-gray-900">{question.question}</p>
        <p className="text-base text-gray-600">
          {question.lesson}
          {showCourse && ` · ${question.course.title}`}
        </p>

        {answer ? (
          <div className="mt-4 space-y-2 whitespace-pre-wrap rounded-xl bg-gray-50 p-4 text-base text-gray-900">
            <p>{answer}</p>
            {outcome ? (
              <Outcome outcome={outcome} />
            ) : (
              <p className="text-base text-gray-600">Answered{answeredAt ? ` ${onDate(answeredAt)}` : ''}</p>
            )}
            {text.trim() && text.trim() !== answer && <Kept text={text} onDiscard={discard} />}
          </div>
        ) : question.gone ? (
          <div className="mt-4 space-y-2 rounded-xl bg-gray-50 p-4 text-base text-gray-900">
            <p className="font-medium text-amber-700">
              This question has been answered or removed somewhere else.
            </p>
            <Kept
              text={text}
              onDiscard={() => {
                discard()
                onDiscard()
              }}
            />
          </div>
        ) : open ? (
          <form className="mt-4" onSubmit={send}>
            <label htmlFor={`reply-${id}`} className="mb-2 block text-base font-medium text-gray-900">Your answer to {name}</label>
            <textarea
              id={`reply-${id}`}
              ref={field}
              rows={4}
              className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-base text-gray-900 focus:border-red-600 focus:outline-none focus:ring-2 focus:ring-red-100"
              maxLength={LONGEST_ANSWER}
              value={text}
              // What was sent is what is saved: no changes while it is on its way.
              readOnly={sending}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? `problem-${id}` : undefined}
              onChange={(event) => {
                setText(event.target.value)
                drafts.set(draftKey, event.target.value)
              }}
            />
            {problem && (
              <p id={`problem-${id}`} className="mt-2 text-base text-red-700" role="alert">
                {problem}
              </p>
            )}
            <div className="mt-3 flex items-center gap-6">
              <button type="submit" className={redButton} aria-disabled={sending}>
                {sending ? 'Sending...' : 'Send answer'}
              </button>
              <button type="button" className={textButton} onClick={() => onOpen(false)}>
                Not now
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className={textButton}
            aria-label={`${text.trim() ? 'Finish your answer' : 'Answer'}: ${name}`}
            onClick={() => {
              pressed.current = true
              onOpen(true)
            }}
          >
            {text.trim() ? 'Finish your answer' : 'Answer'}
          </button>
        )}
      </div>
    </article>
  )
}

/** What somebody wrote that is not the answer that stands: theirs to copy, and to let go. */
function Kept({ text, onDiscard }: { text: string; onDiscard: () => void }) {
  return (
    <div className="border-t border-gray-200 pt-2">
      <p className="text-gray-600">Here is what you wrote. You can copy it:</p>
      <p className="whitespace-pre-wrap">{text}</p>
      <button type="button" className={textButton} onClick={onDiscard}>
        Delete what I wrote
      </button>
    </div>
  )
}

/** Said where the answer was written, and given the focus the field had, if it still had it. */
function Outcome({ outcome }: { outcome: 'sent' | 'too-late' }) {
  const note = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    // The field has gone. Somebody writing another answer by now stays there.
    if (!document.activeElement || document.activeElement === document.body) note.current?.focus()
  }, [])
  return (
    <p ref={note} tabIndex={-1} className={`text-base font-medium outline-none ${outcome === 'sent' ? 'text-green-700' : 'text-amber-700'}`} role="status">
      {outcome === 'sent'
        ? 'Your answer is saved.'
        : 'This question had already been answered, with the answer above. Yours was not sent.'}
    </p>
  )
}
