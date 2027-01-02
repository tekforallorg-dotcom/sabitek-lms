'use client'
import { authFetch } from '@/lib/auth-fetch'
import { cleanLessonHtml } from '@/lib/lessons/clean-html'
import { useState } from 'react'
import { plainButton } from '@/components/viewer/parts'
import SabiLoader from '@/components/ui/SabiLoader'

interface LessonSummaryProps {
  lessonId: string
  lessonContent?: string
  contentType: string
}

export default function LessonSummary({ lessonId, lessonContent, contentType }: LessonSummaryProps) {
  const [summary, setSummary] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const generateSummary = async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await authFetch('/api/ai/summary', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          lessonId,
          content: lessonContent,
          contentType
        })
      })

      const data = await response.json().catch(() => ({}))
      if (response.ok && data.summary) {
        setSummary(data.summary)
      } else {
        // The API explains daily limits and provider failures; show that.
        setError(data.error || 'The summary could not be created. Please try again.')
      }
    } catch (error) {
      console.error('Error generating summary:', error)
      setError('The summary could not be created. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div>
      {!summary && !loading && (
        <>
          <p className="mb-4 text-base text-gray-600">AI writes the main points of this lesson in a few lines. It can be wrong, so check it against the lesson.</p>
          <button type="button" onClick={generateSummary} className={plainButton}>{error ? 'Try again' : 'Write a summary'}</button>
        </>
      )}
      {error && !loading && <p role="alert" className="mt-3 text-base text-red-700">{error}</p>}
      {loading && <SabiLoader text="Writing the summary..." size="sm" />}
      {summary && (
        <div className="break-words text-base leading-7 text-gray-900" dangerouslySetInnerHTML={{ __html: cleanLessonHtml(summary.replace(/\n/g, '<br />')) }} />
      )}
    </div>
  )
}
