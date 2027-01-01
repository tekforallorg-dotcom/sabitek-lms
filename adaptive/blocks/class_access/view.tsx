import Link from 'next/link'
import type { View } from '@/adaptive/blocks/views'
import { say } from '@/adaptive/packs/words'
import { Block, Empty, plainLink } from '@/adaptive/ui/parts'

const ClassAccess: View<'class_access'> = ({ figures: { rows, more, mayMake }, title, words }) => (
  <Block id="class_access" title={title} link={more > 0 ? { href: '/institution/cohorts', label: `See ${more} more` } : undefined}>
    {rows.length === 0 ? (
      <Empty>{say(mayMake ? 'Make your first {cohort}, then make sign-in names for {learners} who have no email.' : 'None of your {cohorts} has sign-in names yet.', words)}</Empty>
    ) : (
      <ul className="divide-y divide-gray-200">
        {rows.map(({ id, name, logins }) => (
          <li key={id} className="flex items-center justify-between gap-6 px-5 py-4 sm:px-8">
            <div className="min-w-0">
              <h3 className="break-words text-lg font-medium text-gray-900">{name}</h3>
              <p className="text-base text-gray-600">{logins === 0 ? 'No sign-in names yet' : `${logins} ${logins === 1 ? 'person signs' : 'people sign'} in without an email`}</p>
            </div>
            <Link href={`/institution/cohorts/${id}?tab=invite&with=class`} className={plainLink}>
              {logins === 0 ? 'Make them' : 'New password or slip'}<span className="sr-only"> for {name}</span>
            </Link>
          </li>
        ))}
      </ul>
    )}
  </Block>
)
export default ClassAccess
