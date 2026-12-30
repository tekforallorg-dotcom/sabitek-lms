'use client'
import Image from 'next/image'
import { initials, type Lead } from '@/lib/instructor-home/plain'

const FACES = 6

export const redButton =
  'inline-flex min-h-12 items-center justify-center rounded-full bg-red-600 px-6 text-base font-medium text-white transition-colors hover:bg-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50 cursor-pointer'

/** The one thing to do next: a sentence, a button and a picture. */
export default function Welcome({ lead, onPress, note }: { lead: Lead; onPress: () => void; note: string | null }) {
  const more = lead.people.length - FACES
  return (
    <section
      aria-labelledby="lead"
      className="relative overflow-hidden rounded-xl border border-gray-200 bg-white lg:flex lg:min-h-80 lg:items-center"
    >
      <div className="relative h-52 sm:h-72 lg:absolute lg:inset-y-0 lg:right-0 lg:h-auto lg:w-1/2">
        <Image
          src={`/illustrations/${lead.picture}.webp`}
          alt=""
          fill
          unoptimized
          priority
          sizes="(max-width: 1024px) 100vw, 640px"
          className="object-cover object-[50%_12%] lg:object-[50%_0%]"
        />
      </div>
      <div className="relative p-6 sm:p-8 lg:w-1/2 lg:p-10">
        {lead.course && <p className="mb-2 text-base text-gray-600">{lead.course}</p>}
        <h2 id="lead" className="text-balance text-2xl font-medium leading-tight tracking-tight sm:text-3xl">
          {lead.title}
        </h2>
        <p className="mt-3 text-pretty text-base text-gray-600 sm:text-lg">{lead.support}</p>
        <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-4">
          <button type="button" onClick={onPress} className={redButton}>
            {lead.button}
          </button>
          {lead.people.length > 0 && (
            <div className="flex items-center" aria-hidden="true">
              {lead.people.slice(0, FACES).map((person, i) => (
                <span
                  key={person.id}
                  className={`flex h-10 w-10 items-center justify-center rounded-full border-2 border-white text-sm font-medium text-gray-800 ${i ? '-ml-2' : ''} ${i % 2 ? 'bg-red-100' : 'bg-gray-200'}`}
                >
                  {initials(person.name)}
                </span>
              ))}
              {more > 0 && <span className="ml-2 text-sm text-gray-600">and {more} more</span>}
            </div>
          )}
        </div>
        <p role="status" className="mt-3 text-sm text-gray-600 empty:hidden">
          {note}
        </p>
      </div>
    </section>
  )
}
