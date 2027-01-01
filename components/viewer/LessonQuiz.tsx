'use client'
import { Check, X } from 'lucide-react'
import { actionRow, inside, quietLink, wideButton } from './parts'
import { Quiet, sentenceClass } from './NextStep'
import { missingAnswer, quizFacts, resultSentence } from './steps'

export interface ShownQuiz {
  title?: string | null
  description?: string | null
  questions: { id: string; question: string; options?: string[] }[]
  pass_percentage: number
  time_limit?: number | null
}

export interface QuizResults {
  score: number
  passed: boolean
  correctAnswers: number
  totalQuestions: number
  results?: {
    question_id: string
    selected_answer: number
    is_correct: boolean
    // Only once the quiz is passed.
    correct_answer?: number
    explanation?: string | null
  }[]
}

const idOf = (question: { id: string }, index: number) => question.id || `q-${index}`
const ROW = 'flex min-h-12 items-start gap-3 rounded-lg border px-4 py-3 text-base text-gray-900'

/**
 * The questions with their choices. The whole row of a choice can be pressed.
 * Nothing is green or red here: those say how an answer was marked.
 */
export function QuizQuestions({ questions, chosen, onChoose, disabled, missing }: {
  questions: ShownQuiz['questions']
  chosen: Record<string, number>
  onChoose: (questionId: string, option: number) => void
  disabled?: boolean
  /** The question somebody was taken back to, because it has no answer yet. */
  missing?: number
}) {
  return (
    <div className="space-y-10">
      {questions.map((question, index) => {
        const id = idOf(question, index)
        return (
          <fieldset key={id} data-question={index} disabled={disabled} className="min-w-0 scroll-mt-24">
            <legend className="mb-4 break-words text-lg font-medium text-gray-900">{index + 1}. {question.question}</legend>
            {missing === index && <p className="mb-3 text-base font-medium text-gray-900">This question still needs an answer.</p>}
            <div className="space-y-2">
              {(question.options ?? []).map((option, at) => (
                <label key={at} className={`${ROW} cursor-pointer transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-gray-900 ${chosen[id] === at ? 'border-gray-700 bg-gray-100 ring-1 ring-gray-700' : 'border-gray-300 hover:bg-gray-50'}`}>
                  <input
                    type="radio"
                    name={`question-${id}`}
                    checked={chosen[id] === at}
                    onChange={() => onChoose(id, at)}
                    className="mt-1 h-4 w-4 shrink-0 accent-gray-700 focus:outline-none"
                  />
                  <span className="min-w-0 break-words">{option}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )
      })}
    </div>
  )
}

export function QuizForm({ quiz, attempts, chosen, onChoose, message, sending, onSubmit, onCancel }: {
  quiz: ShownQuiz
  attempts: number
  chosen: Record<string, number>
  onChoose: (questionId: string, option: number) => void
  message: { text: string; retry: boolean } | null
  sending: boolean
  onSubmit: () => void
  onCancel: () => void
}) {
  const missing = quiz.questions.findIndex((_, index) => message?.text === missingAnswer(index))
  const answered = quiz.questions.filter((question, index) => chosen[idOf(question, index)] !== undefined).length
  return (
    <div className={inside}>
      <h2 tabIndex={-1} className={`${sentenceClass} scroll-mt-24`}>{quiz.title || 'Quiz'}</h2>
      {quiz.description && <p className="mt-3 break-words text-lg text-gray-600">{quiz.description}</p>}
      <p className="mt-3 text-pretty text-lg text-gray-600">{quizFacts(quiz, attempts)}</p>
      <div className="mt-8"><QuizQuestions questions={quiz.questions} chosen={chosen} onChoose={onChoose} disabled={sending} missing={missing} /></div>
      <div className="mt-8 border-t border-gray-200 pt-6">
        {message && <p role="alert" className="mb-4 text-pretty break-words text-base font-medium text-gray-900">{message.text}</p>}
        <p role="status" className="sr-only">{sending ? 'Saving your answers…' : ''}</p>
        <div className={actionRow}>
          <button type="button" onClick={onSubmit} disabled={sending} className={wideButton}>
            {sending ? 'Saving your answers…' : message?.retry ? 'Try again' : 'Submit answers'}
          </button>
          <p className="text-base text-gray-600">{answered} of {quiz.questions.length} answered</p>
          <button type="button" onClick={onCancel} disabled={sending} className={`${quietLink} disabled:opacity-50 sm:ml-auto`}>Clear answers and close</button>
        </div>
      </div>
    </div>
  )
}

/** Marked: how it went, what to do about it, and each question with what was answered. */
export function QuizResult({ quiz, results, chosen, passedBefore, next, onRetry, onExplain, onClose }: {
  quiz: ShownQuiz
  results: QuizResults
  chosen: Record<string, number>
  /** They failed this time, and had passed it already. */
  passedBefore: boolean
  /** After a pass: on with the course. */
  next: React.ReactNode
  onRetry: () => void
  onExplain: () => void
  onClose: () => void
}) {
  return (
    <div className={inside}>
      <h2 tabIndex={-1} className={`${sentenceClass} scroll-mt-24`}>{resultSentence(results, quiz.pass_percentage)}</h2>
      {results.passed ? next : (
        <>
          <p className="mt-3 text-pretty text-lg text-gray-600">
            {passedBefore ? 'You passed this quiz before, and that still counts.' : 'Look at the questions marked “Not right” below. You will see the right answers once you pass.'}
          </p>
          <div className={`${actionRow} mt-6`}>
            <button type="button" onClick={onRetry} className={wideButton}>Try again</button>
            <Quiet onClick={onExplain}>Ask SabiBot what I missed</Quiet>
            <Quiet onClick={onClose}>Close</Quiet>
          </div>
        </>
      )}
      <ol aria-label="Your answers" className="mt-8 divide-y divide-gray-200 border-t border-gray-200">
        {quiz.questions.map((question, index) => {
          const id = idOf(question, index)
          const graded = results.results?.find((one) => one.question_id === id)
          const right = graded?.is_correct ?? false
          const correct = graded?.correct_answer
          return (
            <li key={id} className="py-6 last:pb-0">
              <p className="break-words text-lg font-medium text-gray-900">{index + 1}. {question.question}</p>
              <p className="mt-2 break-words text-base text-gray-900">Your answer: {question.options?.[graded?.selected_answer ?? chosen[id]]}</p>
              <p className={`mt-1 flex items-center gap-2 text-base font-medium ${right ? 'text-green-700' : 'text-red-700'}`}>
                {right ? <Check className="h-5 w-5 shrink-0" aria-hidden="true" /> : <X className="h-5 w-5 shrink-0" aria-hidden="true" />}
                {right ? 'Right' : 'Not right'}
              </p>
              {!right && typeof correct === 'number' && <p className="mt-2 break-words text-base text-gray-900">Right answer: {question.options?.[correct]}</p>}
              {graded?.explanation && <p className="mt-2 text-pretty break-words text-base text-gray-600">{graded.explanation}</p>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
