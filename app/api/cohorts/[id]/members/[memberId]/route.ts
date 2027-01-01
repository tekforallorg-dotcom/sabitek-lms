import { NextRequest } from 'next/server'
import { extractBearerToken } from '@/lib/validations'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { z } from 'zod'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { mayInCohort } from '@/lib/permissions.server'
import { notify } from '@/lib/notifications'
import { toJson } from '@/lib/db-json'
import type { TablesUpdate } from '@/types/supabase'


/* ── Zod schemas ── */

const approveSchema = z.object({
  action: z.literal('approve'),
  sponsorship: z.enum(['institution_sponsored', 'self_paid', 'donor_sponsored', 'scholarship']).optional(),
})

const rejectSchema = z.object({
  action: z.literal('reject'),
  reason: z.string().max(500).optional(),
})

const removeSchema = z.object({
  action: z.literal('remove'),
  reason: z.string().max(500).optional(),
})

const memberActionSchema = z.discriminatedUnion('action', [
  approveSchema,
  rejectSchema,
  removeSchema,
])

interface RouteParams {
  params: Promise<{ id: string; memberId: string }>
}

/**
 * GET /api/cohorts/[id]/members/[memberId]
 * Get a single cohort member's details.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: cohortId, memberId } = await params

    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      return ApiErrors.unauthorized()
    }

    // Verify access via institution membership
    const hasAccess = await mayRun(cohortId, user.id)
    if (!hasAccess) {
      return ApiErrors.forbidden('Not authorized to view cohort members')
    }

    const { data: member, error } = await supabaseAdmin
      .from('cohort_members')
      .select(`
        *,
        user:users!cohort_members_user_id_fkey(id, full_name, email, avatar_url)
      `)
      .eq('id', memberId)
      .eq('cohort_id', cohortId)
      .single()

    if (error || !member) {
      return ApiErrors.notFound('Member not found')
    }

    return apiSuccess(member)
  } catch (err: unknown) {
    console.error('Cohort member GET error:', err)
    return ApiErrors.internal()
  }
}

/**
 * PATCH /api/cohorts/[id]/members/[memberId]
 * Approve, reject, or remove a cohort member.
 *
 * Body:
 *   { action: 'approve', sponsorship?: SponsorshipType }
 *   { action: 'reject', reason?: string }
 *   { action: 'remove', reason?: string }
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: cohortId, memberId } = await params

    /* ── Auth ── */
    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      return ApiErrors.unauthorized()
    }

    /* ── Authorization: must be institution staff ── */
    if (!(await mayRun(cohortId, user.id))) {
      return ApiErrors.forbidden('Not authorized to manage cohort members')
    }

    /* ── Parse body ── */
    const body = await request.json()
    const parsed = memberActionSchema.safeParse(body)
    if (!parsed.success) {
      return ApiErrors.badRequest(parsed.error.errors[0]?.message || 'Invalid input')
    }
    const input = parsed.data

    /* ── Fetch member ── */
    const { data: member, error: memberError } = await supabaseAdmin
      .from('cohort_members')
      .select('id, user_id, status, cohort_id, cohorts(name)')
      .eq('id', memberId)
      .eq('cohort_id', cohortId)
      .single()

    if (memberError || !member) {
      return ApiErrors.notFound('Member not found in this cohort')
    }

    /* ── Prevent self-action ── */
    if (member.user_id === user.id) {
      return ApiErrors.badRequest('You cannot perform this action on yourself')
    }

    const now = new Date().toISOString()
    const className = member.cohorts?.name || 'your class'

    switch (input.action) {
      /* ─── APPROVE ─── */
      case 'approve': {
        // Already done: the answer to the first try was lost, or a colleague was quicker.
        if (member.status === 'active') return apiSuccess({ message: 'Member approved successfully' })
        if (member.status !== 'pending_approval') {
          return ApiErrors.badRequest(
            `Cannot approve a member with status "${member.status}". Only pending members can be approved.`
          )
        }

        const updateData: Record<string, unknown> = {
          status: 'active',
          approved_by: user.id,
          approved_at: now,
          joined_at: now,
          updated_at: now,
        }

        // Optionally set sponsorship on approval
        if (input.sponsorship) {
          updateData.sponsorship = input.sponsorship
        }

        const { data: updated, error: updateError } = await supabaseAdmin
          .from('cohort_members')
          .update(updateData as TablesUpdate<'cohort_members'>)
          .eq('id', memberId)
          // Two people deciding at once: the first one counts.
          .eq('status', 'pending_approval')
          .select(`
            *,
            user:users!cohort_members_user_id_fkey(id, full_name, email, avatar_url)
          `)
          .single()

        if (updateError) {
          console.error('Error approving member:', updateError)
          return ApiErrors.internal('Failed to approve member')
        }

        await writeAuditLog(user.id, 'cohort.member_approved', 'cohort_member', memberId, {
          cohort_id: cohortId,
          target_user_id: member.user_id,
          sponsorship: input.sponsorship || null,
        })

        notify(member.user_id, {
          type: 'cohort',
          title: `You are in ${className}`,
          body: 'Your courses are on your dashboard.',
          href: '/dashboard',
        })

        return apiSuccess({
          message: 'Member approved successfully',
          member: updated,
        })
      }

      /* ─── REJECT ─── */
      case 'reject': {
        if (member.status === 'removed') return apiSuccess({ message: 'Application rejected' })
        if (member.status !== 'pending_approval') {
          return ApiErrors.badRequest(
            `Cannot reject a member with status "${member.status}". Only pending members can be rejected.`
          )
        }

        const { data: updated, error: updateError } = await supabaseAdmin
          .from('cohort_members')
          .update({
            status: 'removed',
            removed_by: user.id,
            removed_at: now,
            removal_reason: input.reason || 'Application rejected',
            updated_at: now,
          })
          .eq('id', memberId)
          // Two people deciding at once: the first one counts.
          .eq('status', 'pending_approval')
          .select(`
            *,
            user:users!cohort_members_user_id_fkey(id, full_name, email, avatar_url)
          `)
          .single()

        if (updateError) {
          console.error('Error rejecting member:', updateError)
          return ApiErrors.internal('Failed to reject member')
        }

        await writeAuditLog(user.id, 'cohort.member_rejected', 'cohort_member', memberId, {
          cohort_id: cohortId,
          target_user_id: member.user_id,
          reason: input.reason || null,
        })

        notify(member.user_id, {
          type: 'cohort',
          title: `Your request to join ${className} was not approved`,
          body: 'Ask your teacher if you think this is a mistake.',
          href: '/dashboard',
        })

        return apiSuccess({
          message: 'Application rejected',
          member: updated,
        })
      }

      /* ─── REMOVE ─── */
      case 'remove': {
        if (member.status === 'removed') return apiSuccess({ message: 'Member removed from cohort' })
        if (!['active', 'invited', 'pending_approval'].includes(member.status)) {
          return ApiErrors.badRequest(
            `Cannot remove a member with status "${member.status}".`
          )
        }

        const { data: updated, error: updateError } = await supabaseAdmin
          .from('cohort_members')
          .update({
            status: 'removed',
            removed_by: user.id,
            removed_at: now,
            removal_reason: input.reason || 'Removed by administrator',
            updated_at: now,
          })
          .eq('id', memberId)
          .select(`
            *,
            user:users!cohort_members_user_id_fkey(id, full_name, email, avatar_url)
          `)
          .single()

        if (updateError) {
          console.error('Error removing member:', updateError)
          return ApiErrors.internal('Failed to remove member')
        }

        await writeAuditLog(user.id, 'cohort.member_removed', 'cohort_member', memberId, {
          cohort_id: cohortId,
          target_user_id: member.user_id,
          reason: input.reason || null,
        })

        return apiSuccess({
          message: 'Member removed from cohort',
          member: updated,
        })
      }

      default:
        return ApiErrors.badRequest('Unsupported action')
    }
  } catch (error: unknown) {
    if (error instanceof z.ZodError) {
      return ApiErrors.badRequest(error.errors[0]?.message || 'Invalid input')
    }
    console.error('Cohort member PATCH error:', error)
    return ApiErrors.internal()
  }
}

/* ── Helpers ── */

const mayRun = (cohortId: string, userId: string) => mayInCohort(userId, cohortId, 'runCohorts')

async function writeAuditLog(
  actorUserId: string,
  action: string,
  entityType: string,
  entityId: string,
  newState: Record<string, unknown>
) {
  try {
    await supabaseAdmin.from('audit_logs').insert({
      actor_user_id: actorUserId,
      action,
      entity_type: entityType,
      entity_id: entityId,
      after: toJson(newState),
    })
  } catch (err: unknown) {
    console.error('Failed to write audit log:', err)
  }
}