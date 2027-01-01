import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireInstitutionAdmin } from '@/lib/api-auth'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { institutionRoleSchema } from '@/lib/validations/institution'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { matchTeachingRole } from '@/lib/teaching-role.server'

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
    .select('*')
    .eq('id', memberId)
    .eq('institution_id', institutionId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!member) return { error: ApiErrors.notFound('This person is not on your team any more') }
  if (member.user_id === auth.userId) return { error: ApiErrors.badRequest('Ask another admin to change your own place on the team') }
  return { member, institutionId, by: auth.userId }
}

/**
 * Two admins who remove each other at the same moment would leave nobody. Each
 * looks after their own change: whoever looks last sees both, and undoes theirs.
 */
async function leftWithoutAdmin(institutionId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('institution_members')
    .select('id')
    .eq('institution_id', institutionId)
    .eq('role', 'institution_admin')
    .eq('status', 'active')
    .limit(1)
  if (error) throw new Error(error.message)
  return data.length === 0
}
const LAST_ADMIN = 'Your school needs at least one admin. Nothing was changed.'

const record = (by: string, action: string, id: string, before: object, after: object) =>
  supabaseAdmin.from('audit_logs').insert({
    actor_user_id: by,
    action,
    entity_type: 'institution_member',
    entity_id: id,
    before: { ...before },
    after: { ...after },
  })

/** Change what somebody does at the school: `{ role }`. */
export async function PATCH(request: NextRequest, context: Params) {
  try {
    const body = z.object({ role: institutionRoleSchema }).safeParse(await request.json().catch(() => null))
    if (!body.success) return ApiErrors.badRequest('Choose a role')
    const found = await toChange(request, context)
    if ('error' in found) return found.error
    const { member, institutionId, by } = found
    const { role } = body.data

    const { error } = await supabaseAdmin.from('institution_members').update({ role }).eq('id', member.id)
    if (error) throw new Error(error.message)
    if (member.role === 'institution_admin' && (await leftWithoutAdmin(institutionId))) {
      await supabaseAdmin.from('institution_members').update({ role: member.role }).eq('id', member.id)
      return ApiErrors.badRequest(LAST_ADMIN)
    }
    await matchTeachingRole(member.user_id, { was: member.role, is: role })
    await record(by, 'institution_member.role_changed', member.id, { role: member.role }, { role })
    return apiSuccess({ id: member.id, role })
  } catch (error) {
    console.error('Member PATCH error:', error)
    return ApiErrors.internal('The role was not changed. Try again.')
  }
}

/** Take somebody off the team. Their account, and courses they wrote, stay. */
export async function DELETE(request: NextRequest, context: Params) {
  try {
    const found = await toChange(request, context)
    if ('error' in found) return found.error
    const { member, institutionId, by } = found

    const { error } = await supabaseAdmin.from('institution_members').delete().eq('id', member.id)
    if (error) throw new Error(error.message)
    if (member.role === 'institution_admin' && (await leftWithoutAdmin(institutionId))) {
      const { error: putBack } = await supabaseAdmin.from('institution_members').insert(member)
      if (putBack) throw new Error(putBack.message)
      return ApiErrors.badRequest(LAST_ADMIN)
    }
    await matchTeachingRole(member.user_id, { was: member.role, is: null })
    await record(by, 'institution_member.removed', member.id, { ...member, institution_id: institutionId }, {})
    return apiSuccess({ removed: true })
  } catch (error) {
    console.error('Member DELETE error:', error)
    return ApiErrors.internal('They were not removed. Try again.')
  }
}
