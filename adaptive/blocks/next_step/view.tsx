import Link from 'next/link'
import type { NextStep } from './data.server'
import LearnerLead from './learner'
import type { View } from '@/adaptive/blocks/views'
import { a, count, say, type Words } from '@/adaptive/packs/words'
import { dayOf, mainButton, Title, when } from '@/adaptive/ui/parts'

interface Lead {
  title: string
  support: string
  button: string
  href: string
  /** What they are to make, at the end of the title: in the brand's italic where the step has the page to itself. */
  makes?: string
}

/** The sentence, in the organisation's own words. */
export function leadOf(step: NextStep, words: Words): Lead {
  const to = (id: string, tab?: string) => `/institution/cohorts/${id}${tab ? `?tab=${tab}` : ''}`
  const lastDays = (learned: number, of: number) => `${learned} of ${count(of, 'learner', words)} finished ${a(words.lesson)} in the last seven days.`
  switch (step.kind) {
    case 'waiting':
      return {
        title: step.people === 1 ? `1 person is waiting to join ${step.name}.` : `${step.people} people are waiting to join ${step.name}.`,
        support: [
          step.since && (step.people === 1 ? `They asked ${when(step.since)}.` : `The first asked ${when(step.since)}.`),
          step.elsewhere > 0 && `${step.elsewhere} more ${step.elsewhere === 1 ? 'is' : 'are'} waiting for your other ${words.cohorts}.`,
        ].filter(Boolean).join(' '),
        button: step.people === 1 ? 'Review the request' : 'Review requests',
        href: to(step.cohort, 'members'),
      }
    case 'facilitator':
      return {
        title: `${step.name} needs a facilitator.`,
        support: step.starts ? `It starts on ${dayOf(step.starts)}, and nobody is looking after it yet.` : 'Nobody is looking after it from day to day yet.',
        button: 'Choose someone',
        href: to(step.cohort),
      }
    case 'programme':
      return {
        title: `Make your first ${words.program}.`,
        support: say('It holds the {courses} your {learners} will take together.', words),
        button: say('Make {program}', { ...words, program: a(words.program) }),
        href: '/institution/programs/create',
        makes: words.program,
      }
    case 'courses':
      return { title: `${step.name} has no ${words.courses} yet.`, support: say('Choose what your {learners} will learn.', words), button: say('Add {courses}', words), href: `/institution/programs/${step.program}` }
    case 'cohort':
      return {
        title: `Make your first ${words.cohort}.`,
        support: say('It is the group of {learners} who learn together.', words),
        button: say('Make {cohort}', { ...words, cohort: a(words.cohort) }),
        href: '/institution/cohorts/create',
        makes: words.cohort,
      }
    case 'learners':
      return { title: `${step.name} has no ${words.learners} yet.`, support: 'Send them a link, or add them yourself.', button: say('Add {learners}', words), href: to(step.cohort, 'invite') }
    case 'quiet':
      return { title: `${step.name} has been quiet.`, support: lastDays(step.learned, step.places), button: 'See who', href: to(step.cohort, 'members') }
    case 'good':
      return { title: 'Nothing needs you right now.', support: step.learners > 0 ? lastDays(step.learned, step.learners) : 'We will tell you here when something does.', button: 'See your reports', href: '/institution/reports' }
  }
}

/** The step when there is nothing else on the page: no box, one sentence with the room to itself. */
export function OnlyStep({ step, words }: { step: NextStep; words: Words }) {
  const { title, support, button, href, makes } = leadOf(step, words)
  const size = 'text-balance break-words text-5xl leading-[1.05] sm:text-7xl xl:text-8xl'
  return (
    <section aria-labelledby="block-next_step">
      {makes ? (
        <Title id="block-next_step" size={size} words={makes.split(' ').length}>{title}</Title>
      ) : (
        <h2 id="block-next_step" className={`font-medium tracking-tight text-gray-900 ${size}`}>{title}</h2>
      )}
      {support && <p className="mt-6 max-w-2xl text-pretty text-xl text-gray-600">{support}</p>}
      <Link href={href} className={`${mainButton} mt-10`}>{button}</Link>
    </section>
  )
}

const NextStepView: View<'next_step'> = ({ figures, words, page }) => {
  if ('for' in figures) return <LearnerLead next={figures} words={words} page={page} />
  const lead = leadOf(figures, words)
  const faces = figures.kind === 'waiting' ? figures.initials : []
  return (
    <section aria-labelledby="block-next_step" className="flex flex-col gap-6 rounded-xl border border-gray-200 bg-white px-5 py-6 sm:px-8 sm:py-8 lg:flex-row lg:items-center lg:justify-between">
      <div className="min-w-0">
        <h2 id="block-next_step" className="text-balance break-words text-2xl font-medium leading-tight tracking-tight text-gray-900 sm:text-4xl">{lead.title}</h2>
        {lead.support && <p className="mt-3 text-pretty text-lg text-gray-600">{lead.support}</p>}
        <Link href={lead.href} className={`${mainButton} mt-6`}>{lead.button}</Link>
      </div>
      {faces.length > 0 && (
        <div aria-hidden="true" className="flex shrink-0 items-center">
          {faces.map((letters, i) => (
            <span key={i} className={`flex h-14 w-14 items-center justify-center rounded-full border-2 border-white bg-gray-200 text-lg font-medium text-gray-900 ${i ? '-ml-3' : ''}`}>{letters}</span>
          ))}
        </div>
      )}
    </section>
  )
}
export default NextStepView
