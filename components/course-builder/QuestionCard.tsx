'use client'
import { card, Field, manyLines, quietLink } from './parts'
import type { Question, QuizFault } from './quiz'

/** One question, as it is written: the question, its answers with the right one chosen, and why. */
export default function QuestionCard({ question, n, fault, change, onDelete }: {
  question: Question
  n: number
  fault: QuizFault | null
  change: (part: Partial<Question>) => void
  onDelete: () => void
}) {
  const wrong = fault?.question === n ? fault : null
  const options = question.options ?? []
  return (
    <section aria-label={`Question ${n + 1}`} className={`${card} px-4 pb-2 pt-5 sm:px-8 sm:pt-6`}>
      <div className="space-y-5">
        <Field label={`Question ${n + 1}`} problem={wrong?.where === `q${n}` ? wrong.message : null}>
          {(control) => (
            <textarea {...control} data-field={`q${n}`} rows={2} value={question.question ?? ''} onChange={(e) => change({ question: e.target.value })} placeholder="Write the question" className={`${manyLines} !text-lg`} />
          )}
        </Field>

        <fieldset className="min-w-0">
          <legend className="mb-2 text-base text-gray-600">Write the answers, then choose the right one.</legend>
          <div className="space-y-2">
            {options.map((option, o) => {
              const right = question.correct_answer === o
              const missing = wrong?.where === `q${n}-o${o}`
              return (
                <div key={o} className={`flex items-center rounded-xl border ${right ? 'border-green-600 bg-green-50' : missing ? 'border-red-600 bg-white' : 'border-gray-300 bg-white'}`}>
                  <label className="flex min-h-12 min-w-12 shrink-0 cursor-pointer items-center justify-center self-stretch">
                    <input type="radio" name={`right-${question.id}`} data-field={`q${n}-r${o}`} checked={right} onChange={() => change({ correct_answer: o })} className="h-5 w-5 cursor-pointer accent-green-700" />
                    <span className="sr-only">Answer {o + 1} is the right one</span>
                  </label>
                  <textarea
                    rows={1} data-field={`q${n}-o${o}`} aria-label={`Answer ${o + 1}`} aria-invalid={missing || undefined} value={option ?? ''} placeholder={`Answer ${o + 1}`}
                    onChange={(e) => change({ options: options.map((other, i) => (i === o ? e.target.value : other)) })}
                    // One answer is one line of text, however many lines it takes to show it.
                    onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }}
                    className="min-h-12 min-w-0 flex-1 resize-none rounded-r-xl border-0 bg-transparent py-3 pr-4 text-base leading-6 [field-sizing:content] text-gray-900 placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-red-600"
                  />
                  {right && <span className="shrink-0 pr-4 text-base text-green-700">Right<span className="max-sm:sr-only"> answer</span></span>}
                </div>
              )
            })}
          </div>
          {wrong && wrong.where !== `q${n}` && <p role="alert" className="mt-2 text-base text-red-700">{wrong.message}</p>}
        </fieldset>

        <Field label="Why is it right?" hint="You can leave this empty">
          {(control) => <textarea {...control} rows={1} value={question.explanation || ''} onChange={(e) => change({ explanation: e.target.value })} placeholder="Learners see this with the result" className={`${manyLines} [field-sizing:content]`} />}
        </Field>
      </div>
      <button type="button" className={`${quietLink} mt-2`} onClick={onDelete} aria-label={`Delete question ${n + 1}`}>Delete this question</button>
    </section>
  )
}
