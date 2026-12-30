import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { requireActiveUser } from '@/lib/api-auth'
import { ALREADY_ANSWERED, COURSE_REFUSED } from '@/lib/api-refusals'
import { notify } from '@/lib/notifications'

// The dashboard counts on this: see SETTLED_AFTER in lib/instructor-home/client.ts.
export const maxDuration = 15

/**
 * Instructor answers a lesson question; the asker gets notified.
 *
 * Whose question it is follows from the lesson it was asked in. Until that has
 * been checked, nothing about the person who asked is read. The first answer
 * stands: a second one, from another tab or another person, is told so and
 * changes nothing.
 *
 * Who may read an answered question is decided in the database by the course
 * written on it, which the asker's browser supplied. So the lesson's own course
 * is written along with the answer.
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await requireActiveUser(request)
    if ('error' in auth) return auth.error
    const { userId, isSuperAdmin } = auth

    const { questionId, answer } = (await request.json()) as { questionId?: string; answer?: string }
    if (!questionId || !answer?.trim()) {
      return NextResponse.json({ error: 'questionId and answer are required' }, { status: 400 })
    }
    if (answer.length > 3000) {
      return NextResponse.json({ error: 'Keep answers under 3000 characters' }, { status: 400 })
    }

    const { data: question, error: readError } = await supabaseAdmin
      .from('lesson_questions')
      .select('id, lessons(title, slug, course_id, courses(instructor_id, slug))')
      .eq('id', questionId)
      .maybeSingle()
    if (readError) throw new Error(readError.message)
    if (!question) return NextResponse.json({ error: 'Question not found' }, { status: 404 })
    const { lessons: lesson } = question
    if (lesson?.courses?.instructor_id !== userId && !isSuperAdmin) {
      return NextResponse.json({ error: 'Not your course', code: COURSE_REFUSED }, { status: 403 })
    }
    if (!lesson?.course_id) return NextResponse.json({ error: 'Question not found' }, { status: 404 })

    // In one step, so that of two answers sent together only one is written.
    const { data: written, error: writeError } = await supabaseAdmin
      .from('lesson_questions')
      .update({
        answer: answer.trim(),
        answered_by: userId,
        answered_at: new Date().toISOString(),
        course_id: lesson.course_id,
      })
      .eq('id', questionId)
      .is('answer', null)
      .select('user_id, answered_at')
    if (writeError) throw new Error(writeError.message)

    if (!written || written.length === 0) {
      const { data: standing, error } = await supabaseAdmin
        .from('lesson_questions')
        .select('answer, answered_at')
        .eq('id', questionId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      if (!standing?.answer) return NextResponse.json({ error: 'Question not found' }, { status: 404 })
      return NextResponse.json(
        {
          error: 'Already answered',
          code: ALREADY_ANSWERED,
          answer: standing.answer,
          answeredAt: standing.answered_at,
        },
        { status: 409 }
      )
    }

    notify(written[0].user_id, {
      type: 'system',
      title: 'Your instructor answered your question',
      body: `On "${lesson.title || 'a lesson'}"`,
      href: `/courses/${lesson.courses?.slug}/lessons/${lesson.slug}`,
    })

    return NextResponse.json({ answered: true, answeredAt: written[0].answered_at })
  } catch (error) {
    console.error('answer question error:', error)
    return NextResponse.json({ error: 'Failed to answer' }, { status: 500 })
  }
}
