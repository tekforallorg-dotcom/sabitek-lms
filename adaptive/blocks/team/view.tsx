import type { View } from '@/adaptive/blocks/views'
import { Block, Empty } from '@/adaptive/ui/parts'
import { roleName } from '@/lib/permissions'

const Team: View<'team'> = ({ figures: { people, more, invited }, title }) => (
  <Block id="team" title={title} link={{ href: '/institution/team', label: 'Open' }}>
    {people.length === 0 ? (
      <Empty>Nobody is on your team yet.</Empty>
    ) : (
      <ul className="divide-y divide-gray-200">
        {people.map(({ name, role }, i) => (
          <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-6 px-5 py-4 text-base sm:px-8">
            <span className="break-words font-medium text-gray-900">{name || 'No name yet'}</span>
            <span className="text-gray-600">{roleName(role)}</span>
          </li>
        ))}
        {(more > 0 || invited > 0) && (
          <li className="px-5 py-4 text-base text-gray-600 sm:px-8">
            {[more > 0 && `${more} more on the team.`, invited > 0 && `${invited} ${invited === 1 ? 'has' : 'have'} not accepted yet.`].filter(Boolean).join(' ')}
          </li>
        )}
      </ul>
    )}
  </Block>
)
export default Team
