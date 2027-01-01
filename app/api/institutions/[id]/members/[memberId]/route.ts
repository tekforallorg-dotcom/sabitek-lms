import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireInstitutionAdmin } from '@/lib/api-auth'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { COURSES_NEED_SOMEBODY } from '@/lib/api-refusals'
import { institutionRoleSchema } from '@/lib/validations/institution'
import { supabaseAdmin } from '@/lib/supabase-admin'

type Params = { params: Promise<{ id: string; memberId: string }> }

/**
 * The team member to change, once we know that the caller runs this school and
 * that it is somebody else.
 */
async function toChange(request: NextRequest, { params }: Params) {
  const { id: institutionId, memberId } = await params
  const auth = await requireInstitutionAdmin(request, institutionId, ['institution_admin'])
  if ('error' in auth) return auth
  const { data: member, error } = await supabaseAdmin
    .from('institution_members')
    .select('id, user_id, role, status')
    .eq('id', memberId)
    .eq('institution_id', institutionId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!member) return { error: ApiErrors.notFound('This person is not on your team any more') }
  if (member.user_id === auth.userId) return { error: ApiErrors.badRequest('Ask another admin to change your own place on the team') }
  return { member, institutionId, by: auth.userId }
}

/**
 * Only its instructor can change a course. Before one of them leaves, the
 * school's courses go to another, or the school could never change them again.
 * Learners notice nothing. Answers with who could take them when nobody was
 * named, and with null when all is well.
 */
async function handOver(institutionId: string, leaving: string, to: string | undefined): Promise<NextResponse | null> {
  const [courses, team] = await Promise.all([
    supabaseAdmin.from('courses').select('id, title').eq('institution_id', institutionId).eq('instructor_id', leaving).order('title'),
    supabaseAdmin
      .from('institution_members')
      .select('user_id, user:users!institution_members_user_id_fkey!inner(full_name, status)')
      .eq('institution_id', institutionId)
      .eq('role', 'instructor')
      .eq('status', 'active')
      .neq('user_id', leaving),
  ])
  if (courses.error || team.error) throw new Error((courses.error ?? team.error)!.message)
  if (courses.data.length === 0) return null
  const instructors = team.data.filter(({ user }) => user.status === 'active').map(({ user_id, user }) => ({ id: user_id, name: user.full_name }))

  if (!instructors.some(({ id }) => id === to)) {
    return NextResponse.json(
      {
        error: instructors.length
          ? 'Choose who looks after their courses now.'
          : 'They look after courses at your school. Invite another instructor first, to take the courses over.',
        code: COURSES_NEED_SOMEBODY,
        courses: courses.data.map(({ title }) => title),
        instructors,
      },
      { status: 409 }
    )
  }
  const { error } = await supabaseAdmin.from('courses').update({ instructor_id: to }).eq('institution_id', institutionId).eq('instructor_id', leaving)
  if (error?.message.includes('not_an_instructor_here')) return ApiErrors.badRequest('That instructor has just left your school. Choose somebody else.')
  if (error) throw new Error(error.message)
  return null
}

/**
 * The database keeps an admin at every school, lets no instructor leave with the
 * school's courses in their name, and opens and closes the
 * instructor's area with the place that gave it, each in the same step as the
 * change (supabase/migrations/20270101_role_access.sql). Two changes to one
 * person at the same moment can block each other: one is then given up, and is
 * simply made again.
 */
async function change(make: () => PromiseLike<{ error: { message: string; code?: string } | null }>): Promise<NextResponse | null> {
  let { error } = await make()
  if (error?.code === '40P01') ({ error } = await make())
  if (!error) return null
  if (error.message.includes('last_admin')) return ApiErrors.badRequest('Your school needs at least one admin. Nothing was changed.')
  // They made, or were given, another course a moment ago.
  if (error.message.includes('has_courses')) return ApiErrors.badRequest('They look after a course at your school. Try again to hand it over.')
  throw new Error(error.message)
}

const record = (by: string, action: string, id: string, before: object, after: object) =>
  supabaseAdmin.from('audit_logs').insert({
    actor_user_id: by,
    action,
    entity_type: 'institution_member',
    entity_id: id,
    before: { ...before },
    after: { ...after },
  })

const bodySchema = z.object({
  role: institutionRoleSchema.optional(),
  /** The instructor who takes over their courses. */
  courses_to: z.string().uuid().optional(),
})
const bodyOf = async (request: NextRequest) => bodySchema.safeParse(await request.json().catch(() => ({})))

/** Change what somebody does at the school: `{ role, courses_to? }`. */
export async function PATCH(request: NextRequest, context: Params) {
  try {
    const body = await bodyOf(request)
    if (!body.success || !body.data.role) return ApiErrors.badRequest('Choose a role')
    const { role, courses_to } = body.data
    const found = await toChange(request, context)
    if ('error' in found) return found.error
    const { member, institutionId, by } = found

    if (member.role === 'instructor' && role !== 'instructor') {
      const answer = await handOver(institutionId, member.user_id, courses_to)
      if (answer) return answer
    }
    const refused = await change(() => supabaseAdmin.from('institution_members').update({ role }).eq('id', member.id))
    if (refused) return refused
    await record(by, 'institution_member.role_changed', member.id, { role: member.role }, { role, courses_to })
    return apiSuccess({ id: member.id, role })
  } catch (error) {
    console.error('Member PATCH error:', error)
    return ApiErrors.internal('The role was not changed. Try again.')
  }
}

/** Take somebody off the team: `{ courses_to? }`. Their account stays. */
export async function DELETE(request: NextRequest, context: Params) {
  try {
    const body = await bodyOf(request)
    if (!body.success) return ApiErrors.badRequest('Choose who looks after their courses now.')
    const found = await toChange(request, context)
    if ('error' in found) return found.error
    const { member, institutionId, by } = found

    const answer = await handOver(institutionId, member.user_id, body.data.courses_to)
    if (answer) return answer
    const refused = await change(() => supabaseAdmin.from('institution_members').delete().eq('id', member.id))
    if (refused) return refused
    await record(by, 'institution_member.removed', member.id, { ...member, institution_id: institutionId }, { courses_to: body.data.courses_to })
    return apiSuccess({ removed: true })
  } catch (error) {
    console.error('Member DELETE error:', error)
    return ApiErrors.internal('They were not removed. Try again.')
  }
}
