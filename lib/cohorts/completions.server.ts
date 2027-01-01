import { isClassEmail } from '@/lib/class-accounts'
import { readCohortProgress } from '@/lib/cohorts/member-progress'
import { memberKey } from '@/lib/cohorts/program-progress'
import { sendProgramCompletionEmail } from '@/lib/email'
import { notify } from '@/lib/notifications'
import { supabaseAdmin } from '@/lib/supabase-admin'

const PLACES_AT_ONCE = 500
/** Sorts before every id the database makes. */
const BEFORE_FIRST = '00000000-0000-0000-0000-000000000000'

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

/** Every place this learner has in the program's cohorts: one program, one certificate, one message. */
async function placesInProgram(userId: string, programId: string) {
  const { data, error } = await supabaseAdmin
    .from('cohort_members')
    .select('id, status, completed_at, cohorts!inner(program_id)')
    .eq('user_id', userId)
    .eq('cohorts.program_id', programId)
  if (error) throw new Error(error.message)
  return data
}

/** True when this call recorded it; false when it was already done, or the learner has left. */
async function recordFinished(place: Place, courses: number): Promise<boolean> {
  const { program_id, programs: program } = place.cohorts
  const certificateId = program.issue_certificate === false ? null : await programCertificate(place.user_id, program_id)
  const before = await placesInProgram(place.user_id, program_id)

  // Only now: a place marked as finished is never looked at again.
  const { data: recorded, error } = await supabaseAdmin
    .from('cohort_members')
    .update({
      completed_at: new Date().toISOString(),
      courses_completed: courses,
      ...(certificateId ? { completion_certificate_id: certificateId } : {}),
    })
    .in('id', before.filter((one) => one.status === 'active').map((one) => one.id))
    .eq('status', 'active')
    .is('completed_at', null)
    .select('id')
  if (error) throw new Error(error.message)
  if (recorded.length === 0) return false
  // They joined a second class of a program they had finished: they know.
  if (before.some((one) => one.completed_at)) return true

  notify(place.user_id, {
    type: 'completion',
    title: 'Program complete!',
    body: `You finished ${program.name}.${certificateId ? ' Your certificate is waiting.' : ''}`,
    href: '/certificates',
  })
  return true
}

/**
 * Finds everybody who has finished their program and is not recorded as having
 * done so, gives them the certificate, then records it.
 *
 * Everybody who is not recorded is looked at, whenever they last studied, so a
 * day that was missed or a certificate that could not be saved is made good on a
 * later run. One learner's failure does not stop the others. Never throws.
 *
 * It stops after `budgetMs`, so that the night's reminders get their turn. Each
 * run begins at a place picked at random and goes round, so that when there are
 * too many for one run, nobody is always among those it does not reach.
 */
export async function recordFinishedPrograms(
  budgetMs = 10_000,
  start: string = crypto.randomUUID()
): Promise<{ completed: number; failed: number; reached_everybody: boolean }> {
  const result = { completed: 0, failed: 0, reached_everybody: false }
  const stopAt = Date.now() + budgetMs
  let after = start
  let wrapped = false
  for (;;) {
    const { data, error } = await placesAfter(after)
    if (error) {
      result.failed++
      console.error('program completions: a page of learners could not be read:', error.message)
      return result
    }
    const places = data.filter((place) => !wrapped || place.id <= start)
    try {
      const cohorts = new Map(places.map((p) => [p.cohort_id, { id: p.cohort_id, program_id: p.cohorts.program_id }]))
      const { members } = await readCohortProgress([...cohorts.values()], places)
      for (const place of places) {
        const { finished, done } = members.get(memberKey(place.cohort_id, place.user_id))!
        if (!finished) continue
        if (Date.now() > stopAt) return result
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

    if (wrapped && places.length < data.length) break
    if (data.length > 0) after = data[data.length - 1].id
    else if (wrapped) break
    else {
      after = BEFORE_FIRST
      wrapped = true
    }
    if (Date.now() > stopAt) return result
  }
  return { ...result, reached_everybody: true }
}

/** Long enough for a bad night or two with the mail service. After that the news is old. */
const KEEP_TRYING_DAYS = 7
const EMAILS_PER_RUN = 100

/**
 * Tells people by email that they finished a program: one email for each person
 * and program. `completion_emailed_at` says who has been told. An email that was
 * refused is tried again on the next runs, for a week. Never throws.
 *
 * The mark is set first and taken back if the email is refused, so two runs at
 * once do not both send it.
 */
export async function emailFinishedPrograms(budgetMs = 20_000): Promise<{ sent: number; failed: number }> {
  const result = { sent: 0, failed: 0 }
  const stopAt = Date.now() + budgetMs
  const mark = async (ids: string[], at: string | null) => {
    const places = supabaseAdmin.from('cohort_members').update({ completion_emailed_at: at }).in('id', ids)
    const { data, error } = await (at ? places.is('completion_emailed_at', null) : places).select('id')
    if (error) throw new Error(error.message)
    return data.map((place) => place.id)
  }

  const { data: waiting, error } = await supabaseAdmin
    .from('cohort_members')
    .select('id, user_id, cohorts!inner(program_id, programs!inner(name, institutions(name)))')
    .in('status', ['active', 'completed'])
    .gt('completed_at', new Date(Date.now() - KEEP_TRYING_DAYS * 24 * 60 * 60 * 1000).toISOString())
    .is('completion_emailed_at', null)
    .order('completed_at')
    .limit(EMAILS_PER_RUN)
  if (error) {
    // 42703: the migration has not been run. They are told once it has been.
    console.error('program completion emails: who is waiting could not be read:', error.message)
    return result
  }

  for (const place of waiting) {
    if (Date.now() > stopAt) break
    const { program_id, programs: program } = place.cohorts
    try {
      const { data: all, error: unread } = await supabaseAdmin
        .from('cohort_members')
        .select('id, completion_emailed_at, cohorts!inner(program_id)')
        .eq('user_id', place.user_id)
        .eq('cohorts.program_id', program_id)
        .not('completed_at', 'is', null)
      if (unread) throw new Error(unread.message)
      const { data: person, error: nobody } = await supabaseAdmin
        .from('users')
        .select('email, full_name')
        .eq('id', place.user_id)
        .maybeSingle()
      if (nobody) throw new Error(nobody.message)

      const claimed = await mark(all.filter((one) => !one.completion_emailed_at).map((one) => one.id), new Date().toISOString())
      const told = all.some((one) => one.completion_emailed_at)
      // A pupil with a school sign-in name has no mailbox: they see it when they sign in.
      if (claimed.length === 0 || told || !person?.email || isClassEmail(person.email)) continue

      const answer = await sendProgramCompletionEmail({
        to: person.email,
        firstName: (person.full_name || 'there').split(' ')[0],
        programName: program.name,
        institutionName: program.institutions?.name || null,
      })
      if (answer.success) result.sent++
      else {
        await mark(claimed, null)
        throw answer.error
      }
    } catch (problem) {
      result.failed++
      console.error(`program completion email not sent to ${place.user_id}:`, problem)
    }
  }
  return result
}
