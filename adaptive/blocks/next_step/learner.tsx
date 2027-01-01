'use client'
import Image from 'next/image'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import type { PageTools } from '@/adaptive/blocks/views'
import { say, type Words } from '@/adaptive/packs/words'
import { mainButton, plainLink, Steps } from '@/adaptive/ui/parts'
import { slowLine } from '@/adaptive/slow-line'
import type { PupilToday } from '@/lib/cohorts/today'
import { isAllowedImage } from '@/lib/image-loader'
import type { Go, LearnerNext, LearnerStep } from './learner.server'

/** A page left open hears of a new lesson this often, and when the learner comes back to it. */
const EVERY_MS = 120_000

/** Beside what the server can begin: looking again, and the list of courses further down. */
type Does = Go | 'again' | 'review'
export interface LearnerLeadWords {
  title: string
  support: string
  button: string
  does: Does
}

/** Who adds the courses. The organisation's word for who teaches, where it has one of its own. */
const guide = (words: Words) => (words.instructor === 'instructor' ? 'facilitator' : words.instructor)
const about = (minutes: number | null) => (minutes ? ` About ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.` : '')

/** The sentence, in the organisation's own words. */
export function leadOfLearner(step: LearnerStep, words: Words): LearnerLeadWords {
  const told = (title: string, support: string, button: string, does: Does): LearnerLeadWords => ({ title, support, button: say(button, words), does })
  switch (step.kind) {
    case 'today':
      return step.over
        ? told(step.lesson, say(`You’ve finished today’s {lesson} in ${step.cohort}.`, words), 'Review {lesson}', step.go)
        : told(step.lesson, `Today in ${step.cohort}, you’re learning ${step.course}.${about(step.minutes)}`, 'Start {lesson}', step.go)
    case 'before_today':
      return told(
        step.quiz ? `Pass the quiz in “${step.lesson}” first` : `Finish “${step.lesson}” first`,
        `${step.last ? 'This opens' : 'It comes before'} today’s ${words.lesson}, “${step.today}”.`,
        'Continue learning',
        step.go
      )
    case 'today_waits':
      return told(
        step.lesson,
        `This is today’s ${words.lesson}. ${step.behind ? `“${step.behind}” comes before it, and is not ready yet.` : 'It is not open to you yet.'}`,
        step.go ? 'Continue learning' : 'Check again',
        step.go ?? 'again'
      )
    case 'continue': {
      const far = step.done > 0 ? `You’ve finished ${step.done} of ${step.lessons} ${words.lessons} in ${step.course}.` : `This is in ${step.course}.`
      return told(step.lesson, step.quiz ? `Its quiz is still to be passed. ${far}` : `${far}${about(step.minutes)}`, 'Continue learning', step.go)
    }
    case 'start':
      return told(`Start ${step.course}`, `Your first ${words.lesson} is “${step.lesson}”.${about(step.minutes)}`, 'Start first {lesson}', step.go)
    case 'finished':
      return told(`You’ve finished all your ${words.courses}`, `You can go back and review any ${words.lesson}.`, step.one ? 'Review {course}' : 'Review {courses}', step.one ? { to: step.one } : 'review')
    case 'up_to_date':
      return told('You’ve finished everything that is open', `“${step.waits}” comes next. It will open here when it is ready.`, step.one ? 'Review {course}' : 'Review {courses}', step.one ? { to: step.one } : 'review')
    case 'no_courses':
      return told(`You’re in ${step.cohort}`, `Your ${words.courses} will appear here when your ${guide(words)} adds them.`, 'Check for {courses}', 'again')
    case 'no_lessons':
      return step.cohort
        ? told(`You’re in ${step.name}`, `Your ${words.lessons} will appear here when your ${guide(words)} adds them.`, 'Check for {lessons}', 'again')
        : told(`${step.name} has no ${words.lessons} yet`, 'They will appear here when they are ready.', 'Check for {lessons}', 'again')
    case 'not_running':
      return step.soon
        ? told(`${step.cohort} has not started yet`, `Your ${words.courses} will open here when it does.`, 'Check again', 'again')
        : told(`You have finished with ${step.cohort}`, `There is nothing new to start here. To go on learning, join another ${words.cohort}.`, 'Join a {cohort}', { to: '/cohorts/join' })
    case 'browse':
      return told('Find your first course', 'Choose something you’d like to learn from our course library.', 'Browse courses', { to: '/courses' })
    case 'asked':
      return told(`You asked to join ${step.cohort}`, 'Your courses will appear here when you are let in.', 'Check again', 'again')
    case 'join':
      return told('Join your cohort', 'Open the link you were sent, or type your code. Your courses will appear here.', 'Join a cohort', { to: '/cohorts/join' })
  }
}

const signOf = (lessons: PupilToday[]) => lessons.map((one) => `${one.cohort_id} ${one.lesson_id} ${one.state}`).sort().join('\n')

export default function LearnerLead({ next, words, page }: { next: LearnerNext; words: Words; page: PageTools }) {
  const { step, also, today, unsure } = next
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ text: string; wrong: boolean; about?: string } | null>(null)
  const lead = leadOfLearner(step, words)
  // "Nothing new" is about what was there when they looked.
  const said = note && (!note.about || note.about === lead.title) ? note : null
  const cover = 'cover' in step && step.cover && isAllowedImage(step.cover) && !slowLine() ? step.cover : null

  // What is on the page, for a look that began before it changed.
  const shown = useRef({ today, page, waits: false })
  useEffect(() => {
    shown.current = { today, page, waits: lead.does === 'again' }
  })
  const inCohort = today !== null
  useEffect(() => {
    let gone = false
    const look = async (back: boolean) => {
      if (document.visibilityState !== 'visible') return
      const { today, page, waits } = shown.current
      if (waits && back) return void page.reload()
      if (!inCohort) return
      const answer = await page.get<{ lessons: PupilToday[] }>('/api/learner/today')
      // What is on the page stays when this look failed, and when nothing changed.
      if (!gone && answer.kind === 'ok' && signOf(answer.data.lessons ?? []) !== signOf(today ?? [])) page.reload()
    }
    const timer = setInterval(() => look(false), EVERY_MS)
    const back = () => void look(true)
    document.addEventListener('visibilitychange', back)
    return () => {
      gone = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', back)
    }
  }, [inCohort])

  const begin = async (name: string, go: Exclude<Go, { to: string }>) => {
    if (busy) return
    setBusy(name)
    setNote(null)
    const answer = 'today' in go
      ? await page.post<{ href: string }>('/api/learner/today', { cohort_id: go.today })
      : await page.post<{ href: string }>('/api/learner/start', { course_id: go.start })
    if (answer.kind === 'ok') return router.push(answer.data.href)
    setBusy(null)
    setNote({ text: answer.refusal ?? `The ${words.lesson} did not open. Check your internet connection, then press it again.`, wrong: true })
    if (answer.refusal) page.reload()
  }
  const again = async () => {
    if (busy) return
    setBusy('again')
    setNote(null)
    const answered = await page.reload()
    setBusy(null)
    setNote(answered ? { text: 'Nothing new yet.', wrong: false, about: lead.title } : { text: 'We could not look just now. Check your internet connection, then try again.', wrong: true })
  }

  const button = (name: string, label: string, does: Does, look: string) => {
    if (does === 'again') return <button type="button" disabled={!!busy} className={look} onClick={again}>{busy ? 'Looking...' : label}</button>
    if (does === 'review') {
      return (
        <Link
          href="/courses"
          className={look}
          onClick={(event) => {
            // The list is on this page, unless they hid it. It is outlined, so the button is seen to do something.
            const list = document.getElementById('my-courses')
            if (!list) return
            event.preventDefault()
            list.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
            list.focus({ preventScroll: true })
          }}
        >
          {label}
        </Link>
      )
    }
    if ('to' in does) return <Link href={does.to} className={look}>{label}</Link>
    return <button type="button" disabled={!!busy} className={look} onClick={() => begin(name, does)}>{busy === name ? 'Opening...' : label}</button>
  }

  return (
    <section aria-labelledby="block-next_step" className="flex flex-col gap-6 rounded-xl border border-gray-200 bg-white px-5 py-6 sm:px-8 sm:py-8 md:flex-row md:items-center md:justify-between md:gap-10">
      <div className="min-w-0 flex-1">
        <h2 id="block-next_step" className="break-words text-2xl font-medium leading-tight tracking-tight text-gray-900 sm:text-4xl">{lead.title}</h2>
        <p className="mt-3 text-pretty text-lg text-gray-600">{lead.support}</p>
        {step.kind === 'continue' && step.done > 0 && <div className="mt-5"><Steps of={step.lessons} done={step.done} /></div>}
        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
          {button('lead', lead.button, lead.does, mainButton)}
          {step.kind === 'today' && step.then && button('then', `Go on with ${step.then.lesson}`, step.then.go, `${plainLink} min-h-12 text-left`)}
        </div>
        <p role={said?.wrong ? 'alert' : 'status'} className={`mt-4 text-base empty:hidden ${said?.wrong ? 'text-red-700' : 'text-gray-600'}`}>{said?.text}</p>
        {unsure && (
          <p role="alert" className="mt-4 text-base text-gray-600">
            We could not check for today’s {words.lesson}.{' '}
            <button type="button" className={`${plainLink} min-h-12`} onClick={() => page.reload()}>Try again</button>
          </p>
        )}
        {also.length > 0 && (
          <ul className="mt-6 divide-y divide-gray-200 border-t border-gray-200">
            {also.map((one) => (
              <li key={one.cohort_id} className="flex items-center justify-between gap-6 py-3">
                <p className="min-w-0 text-base text-gray-600">Also today in {one.cohort_name}: <span className="text-gray-900">{one.lesson_title}</span></p>
                {button(one.cohort_id, one.state === 'done' ? 'Review' : 'Open', { today: one.cohort_id }, `${plainLink} min-h-12 shrink-0`)}
              </li>
            ))}
          </ul>
        )}
      </div>
      {cover && (
        // Its own shape, lettering and all. Left out on a phone, where the browser then does not load it either.
        <div className="hidden w-1/3 shrink-0 md:block">
          <Image src={cover} alt="" width={960} height={540} sizes="(min-width: 1280px) 400px, 33vw" className="h-auto max-h-72 w-full rounded-xl object-contain" />
        </div>
      )}
    </section>
  )
}
