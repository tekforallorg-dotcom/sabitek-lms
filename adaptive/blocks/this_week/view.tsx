import type { View } from '@/adaptive/blocks/views'
import { Block } from '@/adaptive/ui/parts'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** The days there were, and never the days there were not. */
export function weekSays(days: boolean[]): string {
  const learned = days.filter(Boolean).length
  return learned === 0 ? 'Your days will show here as you learn.' : `You learned on ${learned} ${learned === 1 ? 'day' : 'days'}.`
}

const ThisWeek: View<'this_week'> = ({ figures: { days }, title }) => (
  <Block id="this_week" title={title}>
    <div className="px-5 py-6 sm:px-8">
      <ol className="flex max-w-md justify-between">
        {DAYS.map((day, i) => (
          <li key={day} className={`flex h-9 w-9 items-center justify-center rounded-full text-base font-medium sm:h-12 sm:w-12 ${days[i] ? 'bg-red-600 text-white' : 'bg-gray-200 text-gray-700'}`}>
            <span aria-hidden="true">{day[0]}</span>
            <span className="sr-only">{day}{days[i] ? ': you learned' : ''}</span>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-base text-gray-600">{weekSays(days)}</p>
    </div>
  </Block>
)
export default ThisWeek
