'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import PageFailed from '@/components/shell/PageFailed'
import { Wait } from '@/components/shell/PageWait'
import shell from '@/components/shell/shell.module.css'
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
  recounted,
  type HeldInbox,
  type HeldQuestion,
} from '@/lib/instructor-home/inbox'
import { shortDate } from '@/lib/instructor-home/dates'
import { courseName } from '@/lib/instructor-home/search'
import Picker from './Picker'
import css from './home.module.css'

const LONGEST_ANSWER = 3000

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
  const courseId = params.get('course')
  const answered = params.get('show') === 'answered'

  useEffect(() => {
    homeStore.need('list')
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

  if (listStatus === 'denied') return <PageFailed denied onRetry={() => homeStore.reload('list')} />

  const options = [
    { value: '', text: 'All courses' },
    ...(courses ?? []).map((course) => ({ value: course.id, text: courseName(course, courses ?? []) })),
  ]
  // A super admin can come here from a course that is not in their own list.
  if (courseId && !options.some((option) => option.value === courseId)) {
    options.push({ value: courseId, text: 'This course' })
  }

  return (
    <div className={shell.page}>
      {options.length > 2 && (
        <Picker
          className={css.course}
          label="Course"
          value={courseId ?? ''}
          options={options}
          onChange={(value) => show({ course: value || null, answered })}
        />
      )}
      {/* Another person, course or list is another inbox, and so is the same one
          after a refusal of any kind: nothing carries over. */}
      <List
        key={`${user?.id} ${courseId} ${answered} ${refusals}`}
        courseId={courseId}
        severalCourses={options.length > 2}
        answered={answered}
        onAnswered={(next) => show({ course: courseId, answered: next })}
        onRefused={() => show({ course: null, answered })}
      />
    </div>
  )
}

function List({
  courseId,
  severalCourses,
  answered,
  onAnswered,
  onRefused,
}: {
  courseId: string | null
  severalCourses: boolean
  answered: boolean
  onAnswered: (answered: boolean) => void
  onRefused: () => void
}) {
  const [inbox, setInbox] = useState<HeldInbox | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  // Undefined until somebody chooses: then the first unanswered one is open.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined)
  const [onTheWay] = useState(answersOnTheWay)
  const refused = useRef(onRefused)
  useEffect(() => {
    refused.current = onRefused
  }, [onRefused])

  const load = useCallback(
    async (after: string | null) => {
      const countsHold = onTheWay.mark()
      try {
        const page = await fetchInbox(courseId, answered, after)
        const counts = countsHold()
        setInbox((held) => addPage(after ? held : null, page, counts))
        setState('ready')
      } catch (error) {
        const problem = error instanceof RequestError ? error : null
        // This course is not theirs, or not there: the page shows what is.
        if (courseId && problem && (problem.refusal === 'course' || [400, 404].includes(problem.status))) {
          refused.current()
        } else {
          setState('failed')
        }
      }
    },
    [courseId, answered, onTheWay]
  )
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- set when the answer arrives
    load(null)
  }, [load])

  const again = (after: string | null) => {
    setState('loading')
    load(after)
  }

  if (!inbox) {
    if (state === 'failed') {
      return (
        <div role="alert">
          <h1 className={shell.h1}>We couldn’t open the questions.</h1>
          <p className={shell.support}>Check your connection and try again.</p>
          <button type="button" className={`${shell.primary} ${css.firstAction}`} onClick={() => again(null)}>
            Try again
          </button>
        </div>
      )
    }
    return (
      <>
        <h1 className={shell.h1}>Questions</h1>
        <Wait text="Opening questions" />
      </>
    )
  }

  const waiting = inbox.questions.filter((question) => !question.answer)
  const open = chosen === undefined ? waiting[0]?.id : chosen
  const { support, title } = heading(inbox, answered ? null : (waiting[0]?.askedAt ?? null))

  const recount = async () => {
    const countsHold = onTheWay.mark()
    try {
      const page = await fetchInbox(courseId, answered, null)
      // Another answer has gone out since: its own recount follows.
      if (countsHold()) setInbox((held) => recounted(held, page))
    } catch {
      // The counts stay as they are; a refusal has been acted on already.
    }
  }

  const send = async ({ id, course }: HeldQuestion, text: string): Promise<AnswerResult> => {
    onTheWay.sending()
    const result = await sendAnswer(id, course.id, text)
    onTheWay.settled()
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
      <h1 className={shell.h1}>{title}</h1>
      <p className={shell.support}>{support}</p>

      {inbox.waiting + inbox.answered > 0 && (
        <div className={`${css.filters} ${css.inboxFilters}`} role="group" aria-label="Show">
          <button type="button" aria-pressed={!answered} onClick={() => onAnswered(false)}>
            <span>To answer: {inbox.waiting}</span>
          </button>
          <button type="button" aria-pressed={answered} onClick={() => onAnswered(true)}>
            <span>Answered: {inbox.answered}</span>
          </button>
        </div>
      )}

      {inbox.questions.length > 0 && (
        <ul className={css.inbox}>
          {inbox.questions.map((question) => (
            <li key={question.id}>
              <Question
                question={question}
                showCourse={!courseId && severalCourses}
                open={question.id === open}
                onOpen={(value) => setChosen(value ? question.id : null)}
                onSend={(text) => send(question, text)}
              />
            </li>
          ))}
        </ul>
      )}

      {inbox.after && (
        <div className={css.more}>
          {state === 'failed' && <p role="alert">We couldn’t load more questions.</p>}
          <button
            type="button"
            className={shell.textButton}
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
  const shared = 'Your answer is shown to everyone in the lesson.'
  return {
    title: inbox.waiting === 1 ? '1 question to answer.' : `${inbox.waiting} questions to answer.`,
    support: oldest ? `The first was asked ${onDate(oldest)}. ${shared}` : shared,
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
}: {
  question: HeldQuestion
  showCourse: boolean
  open: boolean
  onOpen: (open: boolean) => void
  onSend: (text: string) => Promise<AnswerResult>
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

  const send = async (event: React.FormEvent) => {
    event.preventDefault()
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
    if (draftIsSpent(result.kind)) drafts.delete(draftKey)
  }

  return (
    <article className={css.question} aria-labelledby={`asked-${id}`}>
      <div className={css.asker}>
        <h2 id={`asked-${id}`} className={shell.h3}>
          {name}
        </h2>
        <p className={shell.quiet}>
          <time dateTime={question.askedAt}>{shortDate(question.askedAt)}</time>
        </p>
      </div>
      <div className={css.exchange}>
        <p className={css.asked}>{question.question}</p>
        <p className={shell.quiet}>
          {question.lesson}
          {showCourse && ` · ${question.course.title}`}
        </p>

        {answer ? (
          <div className={css.answer}>
            <p>{answer}</p>
            {outcome ? (
              <Outcome outcome={outcome} />
            ) : (
              <p className={shell.quiet}>Answered{answeredAt ? ` ${onDate(answeredAt)}` : ''}</p>
            )}
          </div>
        ) : open ? (
          <form className={css.reply} onSubmit={send}>
            <label htmlFor={`reply-${id}`}>Your answer to {name}</label>
            <textarea
              id={`reply-${id}`}
              ref={field}
              rows={4}
              maxLength={LONGEST_ANSWER}
              value={text}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? `problem-${id}` : undefined}
              onChange={(event) => {
                setText(event.target.value)
                drafts.set(draftKey, event.target.value)
              }}
            />
            {problem && (
              <p id={`problem-${id}`} className={css.problem} role="alert">
                {problem}
              </p>
            )}
            <div className={css.replyActions}>
              <button type="submit" className={shell.primary} disabled={sending}>
                {sending ? 'Sending' : 'Send answer'}
              </button>
              <button type="button" className={shell.textButton} onClick={() => onOpen(false)}>
                Not now
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className={shell.textButton}
            aria-label={`Answer ${name}`}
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

/** Said where the answer was written, and given the focus the field had. */
function Outcome({ outcome }: { outcome: 'sent' | 'too-late' }) {
  const note = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    note.current?.focus()
  }, [])
  return (
    <p ref={note} tabIndex={-1} className={outcome === 'sent' ? css.sent : css.tooLate} role="status">
      {outcome === 'sent'
        ? 'Sent. It is in the lesson now, under the question.'
        : 'This question had already been answered, with the answer above. Yours was not sent.'}
    </p>
  )
}
