import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { requireInstitutionAdmin } from '@/lib/api-auth'
import { sendCohortReminderEmail } from '@/lib/email'
import { mayInCohort } from '@/lib/permissions.server'
import { notify } from '@/lib/notifications'
import { isClassEmail } from '@/lib/class-accounts'

/** Manual re-engagement nudge for one cohort member (admin action). */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; memberId: string }> }
) {
  try {
    const { id: cohortId, memberId } = await params

    const { data: cohort } = await supabaseAdmin
      .from('cohorts')
      .select('id, name, program_id, programs(institution_id)')
      .eq('id', cohortId)
      .single()
    if (!cohort) return NextResponse.json({ error: 'Cohort not found' }, { status: 404 })
    const institutionId = (cohort as any).programs?.institution_id
    if (!institutionId) return NextResponse.json({ error: 'Cohort has no institution' }, { status: 400 })

    const auth = await requireInstitutionAdmin(request, institutionId, ['institution_admin', 'program_manager', 'facilitator'])
    if ('error' in auth) return auth.error
    if (!(await mayInCohort(auth.userId, cohortId, 'runCohorts'))) {
      return NextResponse.json({ error: 'You do not run this class' }, { status: 403 })
    }

    const { data: member, error: memberError } = await supabaseAdmin
      .from('cohort_members')
      .select('id, user_id, user:users!cohort_members_user_id_fkey(email, full_name)')
      .eq('id', memberId)
      .eq('cohort_id', cohortId)
      .maybeSingle()
    if (memberError) throw new Error(memberError.message)
    if (!member) return NextResponse.json({ error: 'This learner is not in the class any more' }, { status: 404 })
    const user = member.user

    notify(member.user_id, {
      type: 'cohort',
      title: `${cohort.name} is waiting for you`,
      body: 'Carry on where you stopped.',
      href: '/dashboard',
    })
    // A pupil with a school sign-in name has no mailbox: they see it when they sign in.
    if (!user?.email || isClassEmail(user.email)) return NextResponse.json({ sent: true })

    const result = await sendCohortReminderEmail({
      to: user.email,
      firstName: (user.full_name || 'there').split(' ')[0],
      cohortName: cohort.name,
    })
    if (!result.success) {
      return NextResponse.json({ error: 'Email failed to send' }, { status: 500 })
    }
    return NextResponse.json({ sent: true })
  } catch (error) {
    console.error('nudge error:', error)
    return NextResponse.json({ error: 'Failed to send nudge' }, { status: 500 })
  }
}
