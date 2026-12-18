import { NextRequest, NextResponse } from 'next/server'
import { checkAIQuota, generateText, quotaMessage } from '@/lib/ai'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { requireUser } from '@/lib/api-auth'
import { canAccessCourseContent } from '@/lib/access/course-tenancy'
import { canDoCourseWork } from '@/lib/access/course-entitlement'
import { isLessonLocked, LESSON_LOCKED_MESSAGE } from '@/lib/access/lesson-open'

// Bound the prompt so one request cannot run up an arbitrary bill.
const MAX_QUESTION_CHARS = 1000
const MAX_LESSON_CHARS = 12000

export async function POST(req: NextRequest) {
  try {
    const auth = await requireUser(req)
    if ('error' in auth) return auth.error

    const body = await req.json()
    const lessonId: string | undefined = body.lessonId
    const contentType: string | undefined = body.contentType
    const question = typeof body.question === 'string' ? body.question.slice(0, MAX_QUESTION_CHARS) : ''
    const lessonContent =
      typeof body.lessonContent === 'string' ? body.lessonContent.slice(0, MAX_LESSON_CHARS) : ''

    if (!question || !lessonId) {
      return NextResponse.json(
        { error: 'Question and lesson ID are required' },
        { status: 400 }
      )
    }

    // Get lesson details
    const { data: lesson, error: lessonError } = await supabaseAdmin
      .from('lessons')
      .select('title, course_id')
      .eq('id', lessonId)
      .single()

    if (lessonError || !lesson) {
      return NextResponse.json(
        { error: 'Lesson not found' },
        { status: 404 }
      )
    }

    if (!lesson.course_id || !(await canAccessCourseContent(auth.user.id, lesson.course_id))) {
      return NextResponse.json({ error: 'You do not have access to this lesson' }, { status: 403 })
    }
    // The same people the lesson page shows the lesson to: enrolled (or the
    // instructor), and not while the lesson is still locked.
    if (!(await canDoCourseWork(auth.user.id, lesson.course_id))) {
      return NextResponse.json({ error: 'Enrol in this course to use this' }, { status: 403 })
    }
    if (await isLessonLocked(auth.user.id, lessonId, lesson.course_id)) {
      return NextResponse.json({ error: LESSON_LOCKED_MESSAGE }, { status: 403 })
    }

    const quota = await checkAIQuota(auth.user.id, 'lesson_qa')
    if (!quota.ok) {
      return NextResponse.json({ error: quotaMessage(quota) }, { status: 429 })
    }

    // Generate context-aware response
    const systemPrompt = `You are an educational AI assistant helping a student understand a lesson titled "${lesson.title}".
    Be helpful, clear, and encouraging. Keep answers concise but comprehensive.
    Focus on educational value and helping the student learn.
    Respond in plain text. Never use em dashes or en dashes; use commas, periods, or the word "and" instead.`

    let userPrompt = ''

    if (contentType === 'text' && lessonContent) {
      userPrompt = `Based on this lesson content: "${lessonContent}"
      
      Student's question: ${question}
      
      Please provide a helpful answer that references the lesson material when relevant.`
    } else if (contentType === 'youtube') {
      userPrompt = `This is a video lesson. The student is asking: ${question}
      
      Since we don't have the video transcript, provide a general educational response about the topic "${lesson.title}" 
      and suggest how they might find the answer in the video (e.g., what to look for, typical video structure for this topic).`
    } else {
      userPrompt = `The student is studying a ${contentType} lesson titled "${lesson.title}" and asks: ${question}
      
      Provide a helpful educational response based on common knowledge about this topic.`
    }

    const { text: answer } = await generateText({
      feature: 'lesson_qa',
      userId: auth.user.id,
      system: systemPrompt,
      prompt: userPrompt,
      maxTokens: 500,
      temperature: 0.7,
    })

    return NextResponse.json({ answer })
  } catch (error) {
    console.error('Error generating answer:', error)
    return NextResponse.json(
      { error: 'Failed to generate answer' },
      { status: 500 }
    )
  }
}