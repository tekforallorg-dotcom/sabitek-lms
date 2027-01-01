'use client'
import { useState, useEffect, useCallback, useRef } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/hooks/useAuth'
import { toast } from '@/components/ui/toast'
import SabiLoader from '@/components/ui/SabiLoader'
import { plainButton, quietLink } from '@/components/viewer/parts'

interface LessonQuestion {
  id: string
  lesson_id: string
  course_id: string
  user_id: string
  question: string
  answer: string | null
  answered_by: string | null
  answered_at: string | null
  created_at: string
}

interface LessonQuestionsProps {
  lessonId: string
  courseId: string
}

function formatDate(value: string | null) {
  if (!value) return ''
  return new Date(value).toLocaleDateString('en-GB', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
}

export default function LessonQuestions({ lessonId, courseId }: LessonQuestionsProps) {
  const { user } = useAuth()
  const [questions, setQuestions] = useState<LessonQuestion[]>([])
  const [loading, setLoading] = useState(true)
  const [question, setQuestion] = useState('')
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)

  const fetchQuestions = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('lesson_questions')
        .select('*')
        .eq('lesson_id', lessonId)
        .order('created_at', { ascending: false })
        .limit(30)
      if (error) throw error
      setQuestions(data || [])
      setFailed(false)
    } catch {
      // Not read is not the same as none asked.
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [lessonId])

  useEffect(() => {
    fetchQuestions()
  }, [fetchQuestions])

  // The next person on this computer is not told about this one's question.
  const here = useRef(false)
  useEffect(() => {
    here.current = true
    return () => { here.current = false }
  }, [])

  const handleAsk = async () => {
    const trimmed = question.trim()
    if (trimmed.length < 5 || !user) return
    setSending(true)
    try {
      const { error } = await supabase.from('lesson_questions').insert({
        lesson_id: lessonId,
        course_id: courseId,
        user_id: user.id,
        question: trimmed,
      })
      if (error) throw error
      if (!here.current) return
      toast.success('Question sent to your instructor')
      setQuestion('')
      await fetchQuestions()
    } catch {
      if (here.current) toast.error('Could not send. Try again.')
    } finally {
      setSending(false)
    }
  }

  const tooShort = question.trim().length < 5

  return (
    <div>
      <label htmlFor="ask-instructor" className="mb-2 block text-base text-gray-600">Write what is not clear. Your instructor answers here.</label>
      <textarea
        id="ask-instructor"
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        rows={3}
        maxLength={1000}
        className="block w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-base text-gray-900 focus:border-red-600 focus:outline-none focus:ring-1 focus:ring-red-600"
      />
      <button type="button" onClick={handleAsk} disabled={tooShort || sending} className={`${plainButton} mt-4`}>{sending ? 'Sending...' : 'Send question'}</button>

      {loading ? (
        <SabiLoader text="Loading questions..." size="sm" />
      ) : failed ? (
        <p role="alert" className="mt-4 text-base text-gray-600">
          Earlier questions could not be loaded.{' '}
          <button type="button" onClick={() => { setLoading(true); fetchQuestions() }} className={quietLink}>Try again</button>
        </p>
      ) : questions.length > 0 && (
        <ul className="mt-6 divide-y divide-gray-200 border-t border-gray-200">
          {questions.map((q) => (
            <li key={q.id} className="py-5 last:pb-0">
              <p className="break-words text-base font-medium text-gray-900">{q.question}</p>
              <p className="mt-1 text-base text-gray-600">{formatDate(q.created_at)}{q.answer ? '' : ' · No answer yet'}</p>
              {q.answer && (
                <div className="mt-3 border-l border-gray-300 pl-4">
                  <p className="whitespace-pre-wrap break-words text-base text-gray-900">{q.answer}</p>
                  <p className="mt-1 text-base text-gray-600">Answered {formatDate(q.answered_at)}</p>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
