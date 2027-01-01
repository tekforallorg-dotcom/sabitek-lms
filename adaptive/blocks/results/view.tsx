import type { View } from '@/adaptive/blocks/views'
import { a, count, say } from '@/adaptive/packs/words'
import { Block, Empty, Squares } from '@/adaptive/ui/parts'

const Results: View<'results'> = ({ figures: { learners, learned }, title, words }) => {
  const said = `${learned} of ${count(learners, 'learner', words)} finished ${a(words.lesson)} in the last seven days.`
  return (
    <Block id="results" title={title} link={{ href: '/institution/reports', label: 'See reports' }}>
      {learners === 0 ? (
        <Empty>{say('There is nothing to count until your first {learners} join.', words)}</Empty>
      ) : (
        <div className="px-5 py-6 sm:px-8">
          <p className="text-5xl font-medium tracking-tight text-gray-900 tabular-nums">{Math.round((learned / learners) * 100)}%</p>
          <p className="mb-5 mt-2 text-base text-gray-600">{said}</p>
          <Squares of={learners} done={learned} says={said} />
        </div>
      )}
    </Block>
  )
}
export default Results
