import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireUser } from '@/lib/api-auth'
import { ApiErrors } from '@/lib/api-response'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { displaySignInName, fullName, nameKey, schoolPart } from '@/lib/class-accounts'
import {
  CLASS_LIST_MANAGERS,
  CLASS_LIST_STAFF,
  createClassAccount,
  findClassAccountByKey,
  loadClassListContext,
  loadRoster,
  sameNameCount,
  type ClassAccountRecord,
  type ClassListAccess,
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
        /**
         * Chosen by the page for this pupil in this upload, and sent again
         * unchanged if the request has to be repeated. The same key never
         * makes a second account.
         */
        key: z.string().uuid('Each pupil needs a key'),
        /**
         * With `allow_same_name`: how many pupils of this name the teacher was
         * shown in the class when saying "they are different pupils".
         */
        same_name_seen: z.number().int().min(0).max(1000).optional(),
      })
    )
    .min(1, 'Add at least one pupil')
    .max(BATCH, `Send at most ${BATCH} pupils at a time`)
    .refine((pupils) => new Set(pupils.map((pupil) => pupil.key)).size === pupils.length, 'Each pupil needs their own key'),
  /**
   * Create the account even when a pupil with the same name is already in the
   * class. Each pupil then says how many of that name the teacher was shown
   * (`same_name_seen`): the confirmation covers the class as it was shown.
   */
  allow_same_name: z.boolean().optional(),
}).refine(
  (body) => !body.allow_same_name || body.pupils.every((pupil) => typeof pupil.same_name_seen === 'number'),
  'Say how many pupils of the same name were shown'
)

type RouteParams = { params: Promise<{ id: string }> }

/** Passwords and sign-in names must never be kept by a cache. */
function privateJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

function refusal(access: Extract<ClassListAccess, { ok: false }>, forbidden: string) {
  // Access could not be checked. A server error, not "no access": the page keeps the person's slips.
  if (access.reason === 'unavailable') return ApiErrors.internal('We could not check your access just now. Please try again.')
  if (access.reason === 'not_found') return ApiErrors.notFound('Cohort not found')
  if (access.reason === 'not_approved') return ApiErrors.forbidden('This organisation has not been approved yet')
  return ApiErrors.forbidden(forbidden)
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
    if (!access.ok) return refusal(access, 'You do not have access to this class list')
    const { cohort, institution } = access.context

    const roster = await loadRoster(cohortId, institution.id)
    if (!roster) return ApiErrors.internal('Could not load the class list')

    const manager = await loadClassListContext(auth.user.id, cohortId, CLASS_LIST_MANAGERS)

    return privateJson({
      school: schoolPart(institution.slug),
      school_name: institution.name,
      can_create: manager.ok && institution.status === 'approved',
      seat_limit: cohort.seat_limit,
      seats_used: roster.length,
      pupils: roster
        .filter((member) => member.class_account)
        .map((member) => ({
          user_id: member.user_id,
          full_name: member.full_name,
          sign_in_name: displaySignInName(member.email),
          status: member.status,
          joined_at: member.joined_at,
          // Which attempt's password the account is known to have. A slip on the page is good only
          // while it carries this. It is an id, not a secret: it gives no password without the server.
          current_attempt: member.current_attempt,
        }))
        .sort((a, b) => a.full_name.localeCompare(b.full_name)),
    })
  } catch (error) {
    console.error('GET class-list error:', error)
    return ApiErrors.internal()
  }
}

type Row = { key: string; first_name: string; last_name: string }
type RowResult =
  | (Row & { status: 'created'; user_id: string; sign_in_name: string; password: string; attempt: string | null })
  /**
   * This key already made this pupil, in this cohort, for this person. No
   * password is shown or changed: it was shown once, to the request that made
   * the account. If that answer never arrived, the page offers "New password".
   */
  | (Row & { status: 'already_created'; user_id: string; sign_in_name: string })
  /** `same_name_count`: how many pupils of this name the class has; sent back with "they are different pupils". */
  | (Row & { status: 'already_in_class'; sign_in_name: string | null; same_name_count: number })
  | (Row & { status: 'class_full' | 'failed' })

/**
 * The answer for a pupil whose key already has an account. A key is only
 * honoured for exactly what it made: the same person sending the same pupil to
 * the same cohort. Anything else is refused, so a key cannot be used to learn
 * about, or reach, an account it did not make. The password is never touched
 * here: replacing one goes through the password route and its checks.
 */
async function answerForExisting(
  row: Row,
  existing: ClassAccountRecord,
  expected: { cohortId: string; nameKey: string; actorId: string }
): Promise<RowResult> {
  if (existing.cohortId !== expected.cohortId || existing.nameKey !== expected.nameKey || existing.createdBy !== expected.actorId) {
    return { ...row, status: 'failed' }
  }
  const { data } = await supabaseAdmin.from('users').select('email').eq('id', existing.userId).maybeSingle()
  if (!data?.email) return { ...row, status: 'failed' }
  return { ...row, status: 'already_created', user_id: existing.userId, sign_in_name: displaySignInName(data.email) }
}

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
    if (!access.ok) return refusal(access, 'Only an organisation admin or program manager can add pupils')
    const { cohort, institution } = access.context

    // Same rule as invites: only an institution a platform admin has approved
    // can create accounts. This holds for a platform admin acting for it too.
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
    const { pupils, allow_same_name: allowSameName = false } = parsed.data

    const roster = await loadRoster(cohortId, institution.id)
    if (!roster) return ApiErrors.internal('Could not load the class list')

    const school = schoolPart(institution.slug)
    // These two checks save making an account that would only be removed again.
    // The ones that count are made by the database when the pupil is enrolled.
    let seatsUsed = roster.length
    const namesInClass = roster.map((member) => ({
      key: nameKey(member.full_name),
      signInName: member.class_account ? displaySignInName(member.email) : null,
    }))

    const results: RowResult[] = []
    const createdIds: string[] = []
    /** Accounts an earlier attempt made and this request enrolled. */
    const finishedIds: string[] = []

    /**
     * An account that exists but is not known to be enrolled, or could not be removed. Written
     * down the moment it happens, so a failure further down the list cannot lose it. Never a password.
     */
    const recordLeftBehind = async (userId: string) => {
      const { error: logError } = await supabaseAdmin.from('audit_logs').insert({
        actor_user_id: auth.user.id,
        action: 'class_list.cleanup_failed',
        entity_type: 'cohort',
        entity_id: cohortId,
        after: { institution_id: institution.id, user_ids: [userId] },
      })
      if (logError) console.error('Class list clean-up entry not written:', logError.message, userId)
    }

    for (const pupil of pupils) {
      const row: Row = { key: pupil.key, first_name: pupil.first_name, last_name: pupil.last_name }
      const name = fullName({ firstName: pupil.first_name, lastName: pupil.last_name })
      const key = nameKey(name)

      const expected = { cohortId, nameKey: key, actorId: auth.user.id }
      const earlier = await findClassAccountByKey(institution.id, pupil.key)
      if (earlier) {
        results.push(await answerForExisting(row, earlier, expected))
        continue
      }

      const sameName = namesInClass.find((entry) => entry.key === key)
      if (sameName && !allowSameName) {
        const count = await sameNameCount(cohortId, key)
        if (count === null) {
          results.push({ ...row, status: 'failed' })
          continue
        }
        results.push({ ...row, status: 'already_in_class', sign_in_name: sameName.signInName, same_name_count: count })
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
        nameKey: key,
        importKey: pupil.key,
        sameNameSeen: allowSameName ? (pupil.same_name_seen ?? 0) : null,
        school,
        institutionId: institution.id,
        cohortId,
        actorId: auth.user.id,
        sponsorship: cohort.default_sponsorship,
      })

      if (created.ok) {
        seatsUsed++
        const signInName = displaySignInName(created.email)
        namesInClass.push({ key, signInName })
        if (created.password === null) {
          // Made by an earlier attempt that did not finish, and enrolled now. Nobody holds its
          // password, and none was set: the teacher gives the pupil one through the password route.
          finishedIds.push(created.userId)
          results.push({ ...row, status: 'already_created', user_id: created.userId, sign_in_name: signInName })
          continue
        }
        createdIds.push(created.userId)
        results.push({
          ...row,
          status: 'created',
          user_id: created.userId,
          sign_in_name: signInName,
          password: created.password,
          attempt: created.attempt,
        })
        continue
      }

      if (created.leftBehind) await recordLeftBehind(created.leftBehind)
      if (created.reason === 'same_key' || created.reason === 'failed') {
        // The same pupil may have been created by another request at the same moment (the
        // database said so, or this request simply lost a race for the name). If the key
        // now has an account, answer with that account.
        const winner = await findClassAccountByKey(institution.id, pupil.key)
        results.push(winner ? await answerForExisting(row, winner, expected) : { ...row, status: 'failed' })
      } else if (created.reason === 'same_name') {
        // The database's word: the class has pupils of this name, and not the number the teacher
        // confirmed (or none was confirmed). The teacher is shown the class as it is now.
        const count = await sameNameCount(cohortId, key)
        results.push(count === null ? { ...row, status: 'failed' } : { ...row, status: 'already_in_class', sign_in_name: null, same_name_count: count })
      } else if (created.reason === 'class_full') {
        results.push({ ...row, status: 'class_full' })
      } else {
        results.push({ ...row, status: 'failed' })
      }
    }

    // Who made which accounts. Never a password.
    const entries = []
    if (createdIds.length > 0) {
      entries.push({
        actor_user_id: auth.user.id,
        action: 'class_list.accounts_created',
        entity_type: 'cohort',
        entity_id: cohortId,
        after: {
          institution_id: institution.id,
          count: createdIds.length,
          user_ids: createdIds,
        },
      })
    }
    if (finishedIds.length > 0) {
      entries.push({
        actor_user_id: auth.user.id,
        action: 'class_list.accounts_finished',
        entity_type: 'cohort',
        entity_id: cohortId,
        after: {
          institution_id: institution.id,
          count: finishedIds.length,
          user_ids: finishedIds,
        },
      })
    }
    if (entries.length > 0) {
      const { error: logError } = await supabaseAdmin.from('audit_logs').insert(entries)
      // The accounts exist either way. What could not be written down is at least in the server log.
      if (logError) console.error('Class list audit entry not written:', logError.message, JSON.stringify(entries))
    }

    return privateJson({ results, created: createdIds.length }, createdIds.length > 0 ? 201 : 200)
  } catch (error) {
    console.error('POST class-list error:', error)
    return ApiErrors.internal()
  }
}
