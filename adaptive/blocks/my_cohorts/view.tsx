import Link from 'next/link'
import type { CohortRow } from './data.server'
import type { View } from '@/adaptive/blocks/views'
import { a, say, type Words } from '@/adaptive/packs/words'
import { Block, dayOf, Empty, plainLink, Squares } from '@/adaptive/ui/parts'

function sentence({ places, learned, starts, noFacilitator }: CohortRow, words: Words): string {
  const needs = noFacilitator ? ' It needs a facilitator.' : ''
  if (starts) return `Starts ${dayOf(starts)}.${needs}`
  if (places === 0) return `No ${words.learners} yet.`
  return `${learned} of ${places} finished ${a(words.lesson)} in the last seven days.${needs}`
}

const MyCohorts: View<'my_cohorts'> = ({ figures: { rows, more }, title, words }) => (
  <Block id="my_cohorts" title={title} link={more > 0 ? { href: '/institution/cohorts', label: `See ${more} more` } : undefined}>
    {rows.length === 0 ? (
      <Empty>{say('You have no {cohorts} yet.', words)}</Empty>
    ) : (
      <ul className="divide-y divide-gray-200">
        {rows.map((row) => {
          const said = sentence(row, words)
          const assign = row.noFacilitator && row.places > 0
          return (
            <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-3 px-5 py-5 sm:px-8 lg:grid-cols-[minmax(0,1fr)_24rem_9rem]">
              <div className="min-w-0">
                <h3 className="break-words text-lg font-medium text-gray-900 sm:text-xl">{row.program ? `${row.name} · ${row.program}` : row.name}</h3>
                <p className="mt-1 text-base text-gray-600">
                  {row.noFacilitator && <span aria-hidden="true" className="mr-2 inline-block h-3 w-3 rounded-full bg-amber-400" />}
                  {said}
                </p>
              </div>
              <div className="order-last col-span-2 lg:order-none lg:col-span-1">
                <Squares of={row.places} done={row.learned} says={said} later={!!row.starts} />
              </div>
              <Link href={`/institution/cohorts/${row.id}`} className={plainLink}>
                {assign ? 'Choose someone' : 'Open'}
                <span className="sr-only"> for {row.name}</span>
              </Link>
            </li>
          )
        })}
      </ul>
    )}
  </Block>
)
export default MyCohorts
