import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireUser } from '@/lib/api-auth'
import { ApiErrors } from '@/lib/api-response'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { displaySignInName, fullName, isClassEmail, sameName, schoolPart } from '@/lib/class-accounts'
import {
  CLASS_LIST_MANAGERS,
  CLASS_LIST_STAFF,
  SEAT_HOLDING_STATUSES,
  createClassAccount,
  loadClassListContext,
} from '@/lib/class-accounts.server'

// Creating an account takes a moment each (the password is hashed), so the
// page sends the class in small batches and shows progress.
export const maxDuration = 60

/** Pupils per request. The page sends a class as several requests. */
const BATCH = 10

const createSchema = z.object({
  pupils: z
    .array(
      z.object({
        first_name: z.string().trim().min(1, 'A first name is required').max(60),
        last_name: z.string().trim().max(60).default(''),
      })
    )
    .min(1, 'Add at least one pupil')
    .max(BATCH, `Send at most ${BATCH} pupils at a time`),
  /** Create the account even when a pupil with the same name is already in the class. */
  allow_same_name: z.boolean().optional(),
})

type RouteParams = { params: Promise<{ id: string }> }

/** Passwords and sign-in names must never be kept by a cache. */
function privateJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

interface ClassMember {
  user_id: string
  full_name: string
  sign_in_name: string
  status: string
  joined_at: string | null
}

/** Everyone in the cohort who holds a seat, and which of them are class-list accounts. */
async function loadMembers(cohortId: string): Promise<{ seatsUsed: number; classMembers: ClassMember[] } | null> {
  const { data: members, error } = await supabaseAdmin
    .from('cohort_members')
    .select('user_id, status, joined_at')
    .eq('cohort_id', cohortId)
    .in('status', [...SEAT_HOLDING_STATUSES])
  if (error || !members) return null

  const classMembers: ClassMember[] = []
  const ids = members.map((m) => m.user_id)
  for (let i = 0; i < ids.length; i += 200) {
    const { data: users, error: usersError } = await supabaseAdmin
      .from('users')
      .select('id, full_name, email')
      .in('id', ids.slice(i, i + 200))
    if (usersError || !users) return null
    for (const user of users) {
      if (!isClassEmail(user.email)) continue
      const member = members.find((m) => m.user_id === user.id)!
      classMembers.push({
        user_id: user.id,
        full_name: user.full_name ?? '',
        sign_in_name: displaySignInName(user.email),
        status: member.status,
        joined_at: member.joined_at,
      })
    }
  }
  classMembers.sort((a, b) => a.full_name.localeCompare(b.full_name))
  return { seatsUsed: members.length, classMembers }
}

/**
 * GET /api/cohorts/[id]/class-list
 * The pupils in this cohort who sign in with a class-list name. Never returns
 * passwords: they are not kept anywhere readable.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: cohortId } = await params
    const auth = await requireUser(request)
    if ('error' in auth) return auth.error

    const access = await loadClassListContext(auth.user.id, cohortId, CLASS_LIST_STAFF)
    if (!access.ok) {
      return access.reason === 'not_found'
        ? ApiErrors.notFound('Cohort not found')
        : ApiErrors.forbidden('You do not have access to this class list')
    }
    const { cohort, institution } = access.context

    const members = await loadMembers(cohortId)
    if (!members) return ApiErrors.internal('Could not load the class list')

    const manager = await loadClassListContext(auth.user.id, cohortId, CLASS_LIST_MANAGERS)

    return privateJson({
      school: schoolPart(institution.slug),
      school_name: institution.name,
      can_create: manager.ok,
      seat_limit: cohort.seat_limit,
      seats_used: members.seatsUsed,
      pupils: members.classMembers,
    })
  } catch (error) {
    console.error('GET class-list error:', error)
    return ApiErrors.internal()
  }
}

type RowResult =
  | { first_name: string; last_name: string; status: 'created'; user_id: string; sign_in_name: string; password: string }
  | { first_name: string; last_name: string; status: 'already_in_class'; sign_in_name: string | null }
  | { first_name: string; last_name: string; status: 'class_full' | 'failed' }

/**
 * POST /api/cohorts/[id]/class-list
 * Make accounts for pupils who have no email address, and put them in this
 * cohort. Each starting password is returned here once and never again.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { id: cohortId } = await params
    const auth = await requireUser(request)
    if ('error' in auth) return auth.error

    const access = await loadClassListContext(auth.user.id, cohortId, CLASS_LIST_MANAGERS)
    if (!access.ok) {
      return access.reason === 'not_found'
        ? ApiErrors.notFound('Cohort not found')
        : ApiErrors.forbidden('Only an organisation admin or program manager can add pupils')
    }
    const { cohort, institution } = access.context

    // Same rule as invites: only an institution a platform admin has approved can create accounts.
    if (institution.status !== 'approved') {
      return ApiErrors.forbidden('This organisation has not been approved yet')
    }
    if (cohort.status === 'closed' || cohort.status === 'archived') {
      return ApiErrors.badRequest('This cohort is no longer accepting members')
    }

    const parsed = createSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return ApiErrors.badRequest(parsed.error.issues[0]?.message || 'The class list could not be read')
    }
    const { pupils, allow_same_name: allowSameName } = parsed.data

    const members = await loadMembers(cohortId)
    if (!members) return ApiErrors.internal('Could not load the class list')

    const school = schoolPart(institution.slug)
    let seatsUsed = members.seatsUsed
    const namesInClass = members.classMembers.map((m) => ({ name: m.full_name, signInName: m.sign_in_name }))
    const results: RowResult[] = []
    const createdIds: string[] = []

    for (const pupil of pupils) {
      const row = { first_name: pupil.first_name, last_name: pupil.last_name }
      const name = fullName({ firstName: pupil.first_name, lastName: pupil.last_name })

      const existing = namesInClass.find((entry) => sameName(entry.name, name))
      if (existing && !allowSameName) {
        results.push({ ...row, status: 'already_in_class', sign_in_name: existing.signInName })
        continue
      }
      if (cohort.seat_limit !== null && seatsUsed >= cohort.seat_limit) {
        results.push({ ...row, status: 'class_full' })
        continue
      }

      const created = await createClassAccount({
        firstName: pupil.first_name,
        lastName: pupil.last_name,
        displayName: name,
        school,
        institutionId: institution.id,
        cohortId,
        actorId: auth.user.id,
        sponsorship: cohort.default_sponsorship,
      })
      if (!created.ok) {
        results.push({ ...row, status: 'failed' })
        continue
      }

      seatsUsed++
      createdIds.push(created.userId)
      const signInName = displaySignInName(created.email)
      namesInClass.push({ name, signInName })
      results.push({ ...row, status: 'created', user_id: created.userId, sign_in_name: signInName, password: created.password })
    }

    if (createdIds.length > 0) {
      await supabaseAdmin.from('audit_logs').insert({
        actor_user_id: auth.user.id,
        action: 'class_list.accounts_created',
        entity_type: 'cohort',
        entity_id: cohortId,
        after: { institution_id: institution.id, count: createdIds.length, user_ids: createdIds },
      })
    }

    return privateJson({ results, created: createdIds.length }, createdIds.length > 0 ? 201 : 200)
  } catch (error) {
    console.error('POST class-list error:', error)
    return ApiErrors.internal()
  }
}
