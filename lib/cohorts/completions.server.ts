import { isClassEmail } from '@/lib/class-accounts'
import { readCohortProgress } from '@/lib/cohorts/member-progress'
import { memberKey } from '@/lib/cohorts/program-progress'
import { sendProgramCompletionEmail } from '@/lib/email'
import { notify } from '@/lib/notifications'
import { supabaseAdmin } from '@/lib/supabase-admin'

const PLACES_AT_ONCE = 500

/** Learners in a cohort who are not recorded as finished yet, in order of id. */
const placesAfter = (id: string) =>
  supabaseAdmin
    .from('cohort_members')
    .select('id, user_id, cohort_id, cohorts!inner(program_id, programs!inner(name, issue_certificate, institutions(name)))')
    .eq('status', 'active')
    .is('completed_at', null)
    .gt('id', id)
    .order('id')
    .limit(PLACES_AT_ONCE)

type Place = NonNullable<Awaited<ReturnType<typeof placesAfter>>['data']>[number]

/**
 * The learner's certificate for this program: the one they have, or a new one.
 * Somebody in two cohorts of one program gets one certificate. Throws when there
 * is none at the end.
 */
async function programCertificate(userId: string, programId: string): Promise<string> {
  const existing = async () => {
    const { data, error } = await supabaseAdmin
      .from('certificates')
      .select('id')
      .eq('kind', 'program')
      .eq('user_id', userId)
      .eq('program_id', programId)
      .order('issued_at')
      .limit(1)
    if (error) throw new Error(error.message)
    return data[0]?.id
  }
  const already = await existing()
  if (already) return already

  const { data, error } = await supabaseAdmin
    .from('certificates')
    .insert({
      user_id: userId,
      kind: 'program',
      program_id: programId,
      certificate_number: `CERT-${new Date().getFullYear()}-P${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      completion_date: new Date().toISOString(),
    })
    .select('id')
    .single()
  if (data) return data.id
  // Another run saved it a moment ago (certificates_one_per_program).
  const theirs = error?.code === '23505' ? await existing() : undefined
  if (!theirs) throw new Error(error?.message ?? 'The certificate was not saved')
  return theirs
}

/** True when this call recorded it; false when it was already done, or the learner has left. */
async function recordFinished(place: Place, courses: number): Promise<boolean> {
  const { program_id, programs: program } = place.cohorts
  const certificateId = program.issue_certificate === false ? null : await programCertificate(place.user_id, program_id)

  // Only now: a place marked as finished is never looked at again.
  const { data: recorded, error } = await supabaseAdmin
    .from('cohort_members')
    .update({
      completed_at: new Date().toISOString(),
      courses_completed: courses,
      ...(certificateId ? { completion_certificate_id: certificateId } : {}),
    })
    .eq('id', place.id)
    .eq('status', 'active')
    .is('completed_at', null)
    .select('id')
  if (error) throw new Error(error.message)
  if (recorded.length === 0) return false

  notify(place.user_id, {
    type: 'completion',
    title: 'Program complete!',
    body: `You finished ${program.name}.${certificateId ? ' Your certificate is waiting.' : ''}`,
    href: '/certificates',
  })
  const { data: person } = await supabaseAdmin.from('users').select('email, full_name').eq('id', place.user_id).maybeSingle()
  if (person?.email && !isClassEmail(person.email)) {
    const sent = await sendProgramCompletionEmail({
      to: person.email,
      firstName: (person.full_name || 'there').split(' ')[0],
      programName: program.name,
      institutionName: program.institutions?.name || null,
    })
    if (!sent.success) console.error(`program completion email not sent to ${place.user_id}:`, sent.error)
  }
  return true
}

/**
 * Finds everybody who has finished their program and is not recorded as having
 * done so, gives them the certificate, then records it.
 *
 * Everybody who is not recorded is looked at on every run, whenever they last
 * studied, so a day that was missed or a certificate that could not be saved is
 * made good on the next run. One learner's failure does not stop the others.
 * Never throws.
 */
export async function recordFinishedPrograms(): Promise<{ completed: number; failed: number }> {
  const result = { completed: 0, failed: 0 }
  let after = '00000000-0000-0000-0000-000000000000'
  for (;;) {
    const { data: places, error } = await placesAfter(after)
    if (error) {
      result.failed++
      console.error('program completions: a page of learners could not be read:', error.message)
    }
    if (!places?.length) return result
    after = places[places.length - 1].id

    try {
      const cohorts = new Map(places.map((p) => [p.cohort_id, { id: p.cohort_id, program_id: p.cohorts.program_id }]))
      const { members } = await readCohortProgress([...cohorts.values()], places)
      for (const place of places) {
        const { finished, done } = members.get(memberKey(place.cohort_id, place.user_id))!
        if (!finished) continue
        try {
          if (await recordFinished(place, done)) result.completed++
        } catch (problem) {
          result.failed++
          console.error(`program completion not recorded for place ${place.id}:`, problem)
        }
      }
    } catch (problem) {
      result.failed += places.length
      console.error('program completions: progress could not be read for a page of learners:', problem)
    }
  }
}
