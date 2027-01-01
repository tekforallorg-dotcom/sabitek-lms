import { NextRequest } from 'next/server'
import { sendCohortWelcomeEmail } from '@/lib/email'
import { notify } from '@/lib/notifications'
import { extractBearerToken } from '@/lib/validations'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { z } from 'zod'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { CLASS_FULL, isClassFull } from '@/lib/cohorts/full'
import { beginClassCodeCheck, CLASS_CODE_LOOKUP_DEADLINE_MS, type GuessOutcome } from '@/lib/request-identity'


const joinByCodeSchema = z.object({
  access_code: z
    .string()
    // Trim first: spaces alone are not a code.
    .trim()
    .min(1, 'Access code is required')
    .max(32, 'Access code is too long')
    .transform((v) => v.toUpperCase()),
})

/**
 * POST /api/cohorts/join
 * Learner joins a cohort by access code
 */
export async function POST(request: NextRequest) {
  try {
    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      return ApiErrors.unauthorized()
    }

    const body = await request.json()
    const { access_code } = joinByCodeSchema.parse(body)

    // Wrong codes are counted per address across every way of joining by code.
    // The try takes its place before the lookup, so requests sent together
    // cannot all slip under the limit.
    const guess = beginClassCodeCheck(request.headers, access_code)
    if (guess.verdict === 'refused') {
      return ApiErrors.tooManyRequests('Too many wrong tries. Wait a minute and try again.')
    }
    if (guess.verdict === 'wrong') {
      // Found wrong a moment ago from this address: the same answer, without asking the database again.
      return ApiErrors.badRequest('Invalid access code. Please check and try again.')
    }

    // Find cohort by access code
    let outcome: GuessOutcome = 'unknown'
    let cohort
    try {
      const { data, error: cohortError } = await supabaseAdmin
        .from('cohorts')
        .select(`
          id,
          name,
          status,
          enrollment_mode,
          access_code,
          seat_limit,
          program_id,
          program:programs(institution:institutions(status))
        `)
        .eq('access_code', access_code)
        // The lookup is cancelled before the place this try holds can run out.
        .abortSignal(AbortSignal.timeout(CLASS_CODE_LOOKUP_DEADLINE_MS))
        // No `limit(1)`: codes are not unique in the database, and picking one of
        // two classes with the same code could put a pupil in the wrong school.
        .maybeSingle()
      if (cohortError) {
        // The database could not answer, or more than one class has this code.
        // Neither is a wrong code, and neither is counted as one.
        console.error('POST /api/cohorts/join lookup error:', cohortError)
        if (cohortError.code === 'PGRST116') {
          return ApiErrors.conflict('This code is used by more than one class. Ask your teacher for a new code.')
        }
        return ApiErrors.internal('We could not check that code. Please try again.')
      }
      cohort = data
      outcome = cohort ? 'right' : 'wrong'
    } finally {
      guess.settle(outcome)
    }

    if (!cohort) {
      return ApiErrors.badRequest('Invalid access code. Please check and try again.')
    }

    // Validate cohort state
    if (cohort.status !== 'active') {
      const messages: Record<string, string> = {
        draft: 'This cohort is not yet accepting members.',
        closed: 'This cohort is no longer accepting new members.',
        archived: 'This cohort is no longer available.',
      }
      return ApiErrors.badRequest(messages[cohort.status] || 'This cohort is not available.')
    }

    if (cohort.program?.institution?.status !== 'approved') {
      return ApiErrors.badRequest('This cohort is not available.')
    }

    if (cohort.enrollment_mode !== 'access_code') {
      return ApiErrors.badRequest('This cohort does not accept access code enrollment.')
    }

    // Check if already a member
    const { data: existing } = await supabaseAdmin
      .from('cohort_members')
      .select('id, status')
      .eq('cohort_id', cohort.id)
      .eq('user_id', user.id)
      .single()

    if (existing) {
      if (existing.status === 'active') {
        return ApiErrors.badRequest('You are already a member of this cohort.')
      }
      if (existing.status === 'invited' || existing.status === 'pending_approval') {
        return ApiErrors.badRequest('You already have a pending invitation for this cohort.')
      }
      // Previously removed/withdrawn — allow rejoin
      const { data: rejoined, error: rejoinError } = await supabaseAdmin
        .from('cohort_members')
        .update({
          status: 'active',
          joined_at: new Date().toISOString(),
          removed_by: null,
          removed_at: null,
        })
        .eq('id', existing.id)
        .select('id, cohort_id, status')
        .single()

      if (rejoinError) {
        if (isClassFull(rejoinError)) return ApiErrors.badRequest(CLASS_FULL)
        console.error('Rejoin error:', rejoinError)
        return ApiErrors.internal('Failed to join cohort')
      }

      // Get program info for redirect
      const { data: program } = await supabaseAdmin
        .from('programs')
        .select('id, name')
        .eq('id', cohort.program_id)
        .single()

      return apiSuccess({
        member: rejoined,
        cohort: { id: cohort.id, name: cohort.name },
        program: program ? { id: program.id, name: program.name } : null,
        message: 'Welcome back! You have rejoined the cohort.',
      })
    }

    // Check seat limit
    if (cohort.seat_limit) {
      const { count } = await supabaseAdmin
        .from('cohort_members')
        .select('id', { count: 'exact' })
        .eq('cohort_id', cohort.id)
        .in('status', ['active', 'invited', 'pending_approval'])

      if ((count || 0) >= cohort.seat_limit) {
        return ApiErrors.badRequest('This cohort is full. Please contact the administrator.')
      }
    }

    // Create membership
    const { data: member, error: createError } = await supabaseAdmin
      .from('cohort_members')
      .insert({
        cohort_id: cohort.id,
        user_id: user.id,
        status: 'active',
        sponsorship: 'institution_sponsored',
        joined_at: new Date().toISOString(),
      })
      .select('id, cohort_id, status')
      .single()

    if (createError) {
      if (isClassFull(createError)) return ApiErrors.badRequest(CLASS_FULL)
      console.error('Join error:', createError)
      return ApiErrors.internal('Failed to join cohort')
    }

    // Same welcome treatment as the vanity-link join path
    notify(user.id, {
      type: 'cohort',
      title: `Welcome to ${cohort.name}`,
      body: 'Your cohort courses are on your dashboard.',
      href: '/dashboard',
    })
    try {
      const { data: cohortMeta } = await supabaseAdmin
        .from('cohorts')
        .select('send_welcome_email, programs(name, institutions(name))')
        .eq('id', cohort.id)
        .single()
      if (cohortMeta?.send_welcome_email) {
        const { data: joiner } = await supabaseAdmin
          .from('users')
          .select('email, full_name')
          .eq('id', user.id)
          .single()
        if (joiner?.email) {
          const program = (cohortMeta as any).programs
          sendCohortWelcomeEmail({
            to: joiner.email,
            firstName: (joiner.full_name || 'there').split(' ')[0],
            cohortName: cohort.name,
            institutionName: program?.institutions?.name || null,
            programName: program?.name || null,
          }).then(() => {})
        }
      }
    } catch {
      // Courtesy only
    }

    // Get program info for redirect
    const { data: program } = await supabaseAdmin
      .from('programs')
      .select('id, name')
      .eq('id', cohort.program_id)
      .single()

    return apiSuccess({
      member,
      cohort: { id: cohort.id, name: cohort.name },
      program: program ? { id: program.id, name: program.name } : null,
      message: 'You have successfully joined the cohort!',
    })

  } catch (error) {
    if (error instanceof z.ZodError) {
      return ApiErrors.badRequest(error.errors[0]?.message || 'Invalid input')
    }
    console.error('Cohort join error:', error)
    return ApiErrors.internal()
  }
}