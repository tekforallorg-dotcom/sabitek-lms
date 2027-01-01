import Link from 'next/link'
import type { ProgrammeRow } from './data.server'
import type { View } from '@/adaptive/blocks/views'
import { a, say, type Words } from '@/adaptive/packs/words'
import { Block, dayOf, Empty, plainLink } from '@/adaptive/ui/parts'

function datesOf({ start, end }: ProgrammeRow): string {
  if (start && end) return `${dayOf(start)} to ${dayOf(end)}`
  return start ? `From ${dayOf(start)}` : end ? `Until ${dayOf(end)}` : 'No dates set'
}
const missingOf = ({ missing }: ProgrammeRow, words: Words) =>
  missing.length === 2 ? `It needs ${words.courses} and ${a(words.cohort)}.` : missing[0] === 'courses' ? `It needs ${words.courses}.` : `It needs ${a(words.cohort)}.`

const ProgrammeDates: View<'programme_dates'> = ({ figures: { rows, more }, title, words }) => (
  <Block id="programme_dates" title={title} link={more > 0 ? { href: '/institution/programs', label: `See ${more} more` } : undefined}>
    {rows.length === 0 ? (
      <Empty>{say('You have no {programs} yet.', words)}</Empty>
    ) : (
      <ul className="divide-y divide-gray-200">
        {rows.map((row) => (
          <li key={row.id} className="flex items-center justify-between gap-6 px-5 py-4 sm:px-8">
            <div className="min-w-0">
              <h3 className="break-words text-lg font-medium text-gray-900">{row.name}</h3>
              <p className="text-base text-gray-600">
                {datesOf(row)}
                {row.missing.length > 0 && (
                  <span className="block">
                    <span aria-hidden="true" className="mr-2 inline-block h-3 w-3 rounded-full bg-amber-400" />
                    {missingOf(row, words)}
                  </span>
                )}
              </p>
            </div>
            <Link href={`/institution/programs/${row.id}`} className={plainLink}>Open<span className="sr-only"> {row.name}</span></Link>
          </li>
        ))}
      </ul>
    )}
  </Block>
)
export default ProgrammeDates
