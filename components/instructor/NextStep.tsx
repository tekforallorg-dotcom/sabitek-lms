'use client'
import { mainButton } from '@/adaptive/ui/parts'
import { initials, type Lead } from '@/lib/instructor-home/plain'

const FACES = 6

/** The one thing to do next: a sentence and a button, as on the organisation's home. */
export default function NextStep({ lead, onPress, note }: { lead: Lead; onPress: () => void; note: string | null }) {
  const more = lead.people.length - FACES
  return (
    <section
      aria-labelledby="lead"
      className="flex flex-col gap-6 rounded-xl border border-gray-200 bg-white px-5 py-6 sm:px-8 sm:py-8 lg:flex-row lg:items-center lg:justify-between"
    >
      <div className="min-w-0">
        <h2 id="lead" className="text-balance break-words text-2xl font-medium leading-tight tracking-tight text-gray-900 sm:text-4xl">
          {lead.title}
        </h2>
        <p className="mt-3 max-w-3xl text-pretty break-words text-lg text-gray-600">{lead.support}</p>
        <button type="button" onClick={onPress} className={`${mainButton} mt-6`}>
          {lead.button}
        </button>
        <p role="status" className="mt-3 break-words text-base text-gray-600 empty:hidden">
          {note}
        </p>
      </div>
      {lead.people.length > 0 && (
        <div aria-hidden="true" className="flex shrink-0 items-center">
          {lead.people.slice(0, FACES).map((person, i) => (
            <span
              key={person.id}
              className={`flex h-12 w-12 items-center justify-center rounded-full border-2 border-white bg-gray-200 text-sm font-medium text-gray-900 sm:h-14 sm:w-14 sm:text-lg ${i ? '-ml-2 sm:-ml-3' : ''}`}
            >
              {initials(person.name)}
            </span>
          ))}
          {more > 0 && <span className="ml-3 whitespace-nowrap text-base text-gray-600">and {more} more</span>}
        </div>
      )}
    </section>
  )
}
