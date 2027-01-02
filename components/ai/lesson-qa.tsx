'use client'
import { authFetch } from '@/lib/auth-fetch'
import { useState } from 'react'
import { plainButton, quietLink } from '@/components/viewer/parts'

interface LessonQAProps {
  lessonId: string
  lessonContent?: string
  contentType: string
}

interface QAPair {
  question: string
  answer: string
}

const IDEAS = ['Explain the main ideas in this lesson', 'What should I remember from this lesson?', 'Give me an example from everyday life']

export default function LessonQA({ lessonId, lessonContent, contentType }: LessonQAProps) {
  const [question, setQuestion] = useState('')
  const [loading, setLoading] = useState(false)
  const [qaHistory, setQaHistory] = useState<QAPair[]>([])
  const [error, setError] = useState<string | null>(null)

  const askQuestion = async () => {
    if (!question.trim()) return

    setLoading(true)
    setError(null)
    try {
      const response = await authFetch('/api/ai/qa', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          lessonId,
          question,
          lessonContent,
          contentType
        })
      })

      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.answer) {
        // The API explains daily limits and provider failures; show that.
        setError(data.error || 'No answer came back. Please try again.')
      } else {
        setQaHistory([
          ...qaHistory,
          {
            question: question,
            answer: data.answer
          }
        ])
        setQuestion('')
      }
    } catch (error) {
      console.error('Error getting answer:', error)
      setError('No answer came back. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-4">
      {qaHistory.length > 0 && (
        <ol className="divide-y divide-gray-200">
          {qaHistory.map((qa, index) => (
            <li key={index} className="py-4 first:pt-0">
              <p className="break-words text-base font-medium text-gray-900">{qa.question}</p>
              <p className="mt-2 whitespace-pre-line break-words text-base text-gray-900">{qa.answer}</p>
            </li>
          ))}
        </ol>
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!loading) askQuestion()
        }}
        className="flex flex-col gap-3 sm:flex-row"
      >
        <input
          aria-label="Your question about this lesson"
          placeholder="What would you like to know?"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          disabled={loading}
          className="min-h-12 w-full rounded-xl border border-gray-300 bg-white px-4 text-base text-gray-900 placeholder:text-gray-500 focus:border-red-600 focus:outline-none focus:ring-1 focus:ring-red-600 disabled:opacity-50"
        />
        <button type="submit" disabled={loading || !question.trim()} className={`${plainButton} shrink-0`}>{loading ? 'Thinking...' : 'Ask'}</button>
      </form>

      {error && !loading && <p role="alert" className="text-base text-red-700">{error}</p>}

      {qaHistory.length === 0 && (
        <div>
          <p className="text-base text-gray-600">Or begin with one of these. AI can be wrong, so check what it says against the lesson.</p>
          <ul>
            {IDEAS.map((idea) => (
              <li key={idea}><button type="button" onClick={() => setQuestion(idea)} className={`${quietLink} text-left`}>{idea}</button></li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
