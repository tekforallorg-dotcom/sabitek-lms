import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { resumeFor } from '@/lib/learner/resume.server'

/** "Continue where you left off": the lesson a learner goes on with, or null. */
export async function GET(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization') || ''
    const token = authHeader.replace(/^Bearer\s+/i, '')
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { data: userData, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !userData?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    return NextResponse.json({ resume: await resumeFor(userData.user.id) })
  } catch (error) {
    console.error('resume error:', error)
    return NextResponse.json({ resume: null })
  }
}
