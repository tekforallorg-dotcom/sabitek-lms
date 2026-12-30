import Link from 'next/link'
import { Check } from 'lucide-react'
import type { SetupStep } from '@/lib/instructor-home/types'

/** For a teacher with no learners yet: what there is to do, and what is done. */
export default function Steps({ steps }: { steps: SetupStep[] }) {
  const next = steps.findIndex((step) => !step.done && !step.optional)
  if (next < 0) return null
  return (
    <section aria-labelledby="steps" className="mt-10 sm:mt-12">
      <h2 id="steps" className="mb-4 text-2xl font-medium tracking-tight">
        Getting <span className="font-serif text-3xl italic text-red-600">started</span>
      </h2>
      <ol className="divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white">
        {steps.map((step, i) => (
          <li key={step.key} className="flex items-center gap-4 px-5 py-4 sm:px-6">
            <span
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base font-medium ${
                step.done ? 'bg-green-100 text-green-700' : i === next ? 'bg-red-600 text-white' : 'bg-gray-100 text-gray-600'
              }`}
            >
              {step.done ? <Check className="h-5 w-5" aria-label="Done" /> : i + 1}
            </span>
            <span className="min-w-0 flex-1">
              <span className={`block text-base font-medium ${step.done ? 'text-gray-500' : 'text-gray-900'}`}>
                {step.label}
                {step.optional && !step.done && ' (optional)'}
              </span>
              {!step.done && <span className="block text-base text-gray-600">{step.description}</span>}
            </span>
            {i === next && step.key === 'create_course' && (
              <Link href={step.href} className="shrink-0 py-2 text-base font-medium underline underline-offset-4">
                Start
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
