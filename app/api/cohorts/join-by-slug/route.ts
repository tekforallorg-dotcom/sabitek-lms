import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { CLASS_FULL, isClassFull } from '@/lib/cohorts/full'
import { sendCohortWelcomeEmail } from '@/lib/email'
import { notify } from '@/lib/notifications'
import { beginClassCodeCheck, normalizeClassCode } from '@/lib/request-identity'

/**
 * Join a cohort from its vanity landing page.
 * Modes: 'open' joins directly; 'access_code' requires the matching code;
 * 'invite_only' is rejected (those come through invitation tokens).
 */
export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization') || ''
    const token = authHeader.replace(/^Bearer\s+/i, '')
    if (!token) return NextResponse.json({ error: 'Sign in to join' }, { status: 401 })
    const { data: userData, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !userData?.user) {
      return NextResponse.json({ error: 'Sign in to join' }, { status: 401 })
    }
    const userId = userData.user.id

    const body = await request.json()
    const { slug, access_code } = body as { slug?: string; access_code?: string }
    if (!slug) return NextResponse.json({ error: 'Cohort link is invalid' }, { status: 400 })

    const { data: cohort } = await supabaseAdmin
      .from('cohorts')
      .select(
        'id, name, status, enrollment_mode, access_code, access_code_expires_at, seat_limit, enrollment_start_date, enrollment_end_date, allow_late_enrollment, start_date, default_sponsorship, send_welcome_email, program_id, programs(name, institutions(name, status))'
      )
      .eq('slug', slug)
      .maybeSingle()

    if (!cohort || cohort.status === 'archived' || cohort.programs?.institutions?.status !== 'approved') {
      return NextResponse.json({ error: 'This cohort no longer exists' }, { status: 404 })
    }

    if (cohort.status !== 'active') {
      return NextResponse.json(
        { error: cohort.status === 'draft' ? 'This class is not open yet. Ask your teacher to open it.' : 'This class has closed. Ask your teacher for a new link.' },
        { status: 400 }
      )
    }

    // Enrollment window
    const now = new Date()
    if (cohort.enrollment_start_date && now < new Date(cohort.enrollment_start_date)) {
      return NextResponse.json({ error: 'Enrollment has not opened yet' }, { status: 400 })
    }
    if (
      cohort.enrollment_end_date &&
      now > new Date(cohort.enrollment_end_date) &&
      !cohort.allow_late_enrollment
    ) {
      return NextResponse.json({ error: 'Enrollment has closed for this cohort' }, { status: 400 })
    }

    // Mode rules
    if (cohort.enrollment_mode === 'invite_only') {
      return NextResponse.json(
        { error: 'This cohort is invite-only. Ask your organization for an invitation.' },
        { status: 403 }
      )
    }
    if (cohort.enrollment_mode === 'access_code') {
      // Wrong codes are counted per address across every way of joining by code.
      // Both sides must be real text before anything is compared. A class whose
      // code was never saved must not be opened by sending a blank.
      const configured = typeof cohort.access_code === 'string' ? cohort.access_code.trim() : ''
      const typed = typeof access_code === 'string' ? access_code.trim() : ''
      if (!configured) {
        return NextResponse.json({ error: 'This class has no access code yet. Ask your teacher.' }, { status: 400 })
      }
      if (!typed) {
        return NextResponse.json({ error: 'That access code is not correct' }, { status: 400 })
      }
      const guess = beginClassCodeCheck(request.headers, typed, { scope: cohort.id })
      if (guess.verdict === 'refused') {
        return NextResponse.json({ error: 'Too many wrong tries. Wait a minute and try again.' }, { status: 429 })
      }
      const rightCode = guess.verdict === 'check' && normalizeClassCode(typed) === normalizeClassCode(configured)
      if (guess.verdict === 'check') guess.settle(rightCode ? 'right' : 'wrong')
      if (!rightCode) {
        return NextResponse.json({ error: 'That access code is not correct' }, { status: 400 })
      }
      if (cohort.access_code_expires_at && now > new Date(cohort.access_code_expires_at)) {
        return NextResponse.json({ error: 'This access code has expired' }, { status: 400 })
      }
    }

    // Already a member?
    const { data: existing } = await supabaseAdmin
      .from('cohort_members')
      .select('id, status')
      .eq('cohort_id', cohort.id)
      .eq('user_id', userId)
      .maybeSingle()
    // A cohort that reviews applications: this link applies, it does not admit.
    const needsApproval = cohort.enrollment_mode === 'approval_required'
    const applied = {
      joined: false,
      pending: true,
      message: 'Application sent. You will be notified once it is reviewed.',
    }

    // People invited or waiting hold a seat too. The database counts again as
    // the place is taken, so the last seat cannot go to two people.
    const cohortIsFull = async () => {
      if (!cohort.seat_limit) return false
      const { count } = await supabaseAdmin
        .from('cohort_members')
        .select('id', { count: 'exact', head: true })
        .eq('cohort_id', cohort.id)
        .in('status', ['active', 'invited', 'pending_approval'])
      return (count ?? 0) >= cohort.seat_limit
    }
    const full = NextResponse.json({ error: CLASS_FULL }, { status: 400 })

    if (existing) {
      // A finished member stays finished; rejoining must not reset them.
      if (existing.status === 'active' || existing.status === 'completed') {
        return NextResponse.json({ joined: true, already_member: true })
      }
      // Still waiting, in a cohort that still reviews applications. If staff
      // have since opened the cohort, the link admits them like anyone else.
      if (existing.status === 'pending_approval' && needsApproval) {
        return NextResponse.json(applied)
      }
      if (needsApproval) {
        // Someone who left or was removed applies again for a new seat. An
        // invited member already holds theirs.
        if (existing.status !== 'invited' && (await cohortIsFull())) return full
        const { error: againError } = await supabaseAdmin
          .from('cohort_members')
          .update({ status: 'pending_approval', applied_at: new Date().toISOString() })
          .eq('id', existing.id)
        if (isClassFull(againError)) return full
        if (againError) throw new Error(againError.message)
        return NextResponse.json(applied)
      }
      // Re-activate invited/withdrawn members joining via the public link
      const { error: backError } = await supabaseAdmin
        .from('cohort_members')
        .update({ status: 'active', joined_at: new Date().toISOString() })
        .eq('id', existing.id)
      if (isClassFull(backError)) return full
      if (backError) throw new Error(backError.message)
      return NextResponse.json({ joined: true })
    }

    // Seat limit
    if (await cohortIsFull()) return full

    if (needsApproval) {
      const { error: applyError } = await supabaseAdmin.from('cohort_members').insert({
        cohort_id: cohort.id,
        user_id: userId,
        status: 'pending_approval',
        applied_at: new Date().toISOString(),
        sponsorship: cohort.default_sponsorship ?? undefined,
      })
      if (applyError) {
        if (isClassFull(applyError)) return full
        console.error('cohort application insert failed:', applyError)
        return NextResponse.json({ error: 'Could not apply. Please try again.' }, { status: 500 })
      }
      return NextResponse.json(applied)
    }

    const { error: insertError } = await supabaseAdmin.from('cohort_members').insert({
      cohort_id: cohort.id,
      user_id: userId,
      status: 'active',
      joined_at: new Date().toISOString(),
      sponsorship: cohort.default_sponsorship ?? undefined,
    })
    if (insertError) {
      if (isClassFull(insertError)) return full
      console.error('cohort join insert failed:', insertError)
      return NextResponse.json({ error: 'Could not join. Please try again.' }, { status: 500 })
    }

    notify(userId, {
      type: 'cohort',
      title: `Welcome to ${cohort.name}`,
      body: 'Your cohort courses are on your dashboard.',
      href: '/dashboard',
    })

    // Honor the cohort's welcome-email setting (a dormant column, now live)
    if (cohort.send_welcome_email) {
      try {
        const { data: joiner } = await supabaseAdmin
          .from('users')
          .select('email, full_name')
          .eq('id', userId)
          .single()
        if (joiner?.email) {
          const program = (cohort as any).programs
          sendCohortWelcomeEmail({
            to: joiner.email,
            firstName: (joiner.full_name || 'there').split(' ')[0],
            cohortName: cohort.name,
            institutionName: program?.institutions?.name || null,
            programName: program?.name || null,
          }).then((r) => {
            if (!r.success) console.log('welcome email failed:', r.error)
          })
        }
      } catch {
        // Email is a courtesy, never a blocker
      }
    }

    return NextResponse.json({ joined: true, cohort_name: cohort.name })
  } catch (error) {
    console.error('join-by-slug error:', error)
    return NextResponse.json({ error: 'Could not join. Please try again.' }, { status: 500 })
  }
}
