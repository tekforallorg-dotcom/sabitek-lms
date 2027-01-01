import Link from 'next/link'
import { plainLink } from '@/adaptive/ui/parts'
import type { SetupStep } from '@/lib/instructor-home/types'
import Fold from './Fold'

/** For somebody with no learners yet: what there is to do, and what is done. Folded, for whoever wants it. */
export default function Steps({ steps }: { steps: SetupStep[] }) {
  const needed = steps.filter((step) => !step.optional)
  const next = steps.find((step) => !step.done && !step.optional)
  if (!next) return null
  return (
    <Fold
      quiet
      className="mt-6 rounded-xl border border-gray-200 bg-white"
      title={
        <>
          Getting started
          <span className="ml-3 font-normal text-gray-600">
            {needed.filter((step) => step.done).length} of {needed.length} steps done
          </span>
        </>
      }
    >
      <ol className="divide-y divide-gray-200 border-t border-gray-200">
        {steps.map((step) => (
          <li key={step.key} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-5 py-4 sm:px-8">
            <span className="min-w-0">
              <span className={`block text-base font-medium ${step.done ? 'text-gray-500' : 'text-gray-900'}`}>
                {step.label}
                {step.optional && !step.done && ' (optional)'}
              </span>
              {!step.done && <span className="block text-base text-gray-600">{step.description}</span>}
            </span>
            {step.done ? (
              <span className="text-base text-green-700">Done</span>
            ) : (
              step === next && step.key === 'create_course' && <Link href={step.href} className={plainLink}>Start</Link>
            )}
          </li>
        ))}
      </ol>
    </Fold>
  )
}
