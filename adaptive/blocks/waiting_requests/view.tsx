import Link from 'next/link'
import type { View } from '@/adaptive/blocks/views'
import { Block, Empty, plainLink, when } from '@/adaptive/ui/parts'

const WaitingRequests: View<'waiting_requests'> = ({ figures, title }) => (
  <Block id="waiting_requests" title={title}>
    {figures.length === 0 ? (
      <Empty>Nobody is waiting.</Empty>
    ) : (
      <ul className="divide-y divide-gray-200">
        {figures.slice(0, 5).map(({ id, name, people, since }) => (
          <li key={id} className="flex items-center justify-between gap-6 px-5 py-4 sm:px-8">
            <div className="min-w-0">
              <h3 className="break-words text-lg font-medium text-gray-900">{name}</h3>
              <p className="text-base text-gray-600">{people === 1 ? '1 person' : `${people} people`}{since && `, since ${when(since).replace(/^on /, '')}`}</p>
            </div>
            <Link href={`/institution/cohorts/${id}?tab=members`} className={plainLink}>Review<span className="sr-only"> {name}</span></Link>
          </li>
        ))}
      </ul>
    )}
  </Block>
)
export default WaitingRequests
