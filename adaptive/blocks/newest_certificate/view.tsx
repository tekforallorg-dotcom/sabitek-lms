import Link from 'next/link'
import type { View } from '@/adaptive/blocks/views'
import { say } from '@/adaptive/packs/words'
import { Block, dayOf, Empty, plainLink } from '@/adaptive/ui/parts'

const NewestCertificate: View<'newest_certificate'> = ({ figures: { newest }, title, words }) => (
  <Block id="newest_certificate" title={title}>
    {newest ? (
      <div className="flex items-center justify-between gap-6 px-5 py-6 sm:px-8">
        <div className="min-w-0">
          <h3 className="break-words text-lg font-medium text-gray-900 sm:text-xl">{newest.title ?? say('Your {program}', words)}</h3>
          <p className="mt-1 text-base text-gray-600">{dayOf(newest.issued)}</p>
        </div>
        <Link href={`/certificates/${newest.id}`} className={`${plainLink} min-h-12`}>Open<span className="sr-only"> your certificate</span></Link>
      </div>
    ) : (
      <Empty>{say('You get one when you finish a {course}.', words)}</Empty>
    )}
  </Block>
)
export default NewestCertificate
