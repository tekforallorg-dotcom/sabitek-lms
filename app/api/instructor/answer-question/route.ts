import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { requireActiveUser } from '@/lib/api-auth'
import { notify } from '@/lib/notifications'

/** Instructor answers a lesson question; the asker gets notified. */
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

    const { data: q, error: readError } = await supabaseAdmin
      .from('lesson_questions')
      .select('id, user_id, lesson_id, course_id, courses(instructor_id, title, slug), lessons(title, slug)')
      .eq('id', questionId)
      .maybeSingle()
    if (readError) throw new Error(readError.message)
    if (!q) return NextResponse.json({ error: 'Question not found' }, { status: 404 })
    if (q.courses?.instructor_id !== userId && !isSuperAdmin) {
      return NextResponse.json({ error: 'Not your course' }, { status: 403 })
    }

    const { error: updateError } = await supabaseAdmin
      .from('lesson_questions')
      .update({ answer: answer.trim(), answered_by: userId, answered_at: new Date().toISOString() })
      .eq('id', questionId)
    if (updateError) {
      return NextResponse.json({ error: 'Failed to save answer' }, { status: 500 })
    }

    notify(q.user_id, {
      type: 'system',
      title: 'Your instructor answered your question',
      body: `On "${q.lessons?.title || 'a lesson'}"`,
      href: `/courses/${q.courses?.slug}/lessons/${q.lessons?.slug}`,
    })

    return NextResponse.json({ answered: true })
  } catch (error) {
    console.error('answer question error:', error)
    return NextResponse.json({ error: 'Failed to answer' }, { status: 500 })
  }
}
