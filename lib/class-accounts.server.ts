import { randomInt } from 'node:crypto'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { classEmail, isClassEmail, signInNameBase, startingPassword } from '@/lib/class-accounts'

/** Roles that may create class-list accounts. */
export const CLASS_LIST_MANAGERS: readonly string[] = ['institution_admin', 'program_manager']
/** Roles that may see the class list and give a pupil a new password. Teachers are instructors or facilitators. */
export const CLASS_LIST_STAFF: readonly string[] = ['institution_admin', 'program_manager', 'facilitator', 'instructor']

/** Member statuses that hold a seat. */
export const SEAT_HOLDING_STATUSES = ['active', 'pending_approval', 'invited'] as const

/** How many pupils with exactly the same name one school can have before we give up numbering. */
const MAX_SAME_NAME = 50

export interface ClassListContext {
  cohort: { id: string; name: string; status: string; seat_limit: number | null; default_sponsorship: string | null }
  institution: { id: string; name: string; slug: string; status: string }
}

export type ClassListAccess =
  | { ok: true; context: ClassListContext }
  | { ok: false; reason: 'not_found' | 'forbidden' }

/**
 * The cohort, the institution that owns it, and whether this person may work
 * on its class list. Platform admins may; otherwise the person must be an
 * active member of that institution holding one of `roles`.
 */
export async function loadClassListContext(
  userId: string,
  cohortId: string,
  roles: readonly string[]
): Promise<ClassListAccess> {
  const { data: cohort } = await supabaseAdmin
    .from('cohorts')
    .select('id, name, status, seat_limit, default_sponsorship, program_id')
    .eq('id', cohortId)
    .maybeSingle()
  if (!cohort) return { ok: false, reason: 'not_found' }

  const { data: program } = await supabaseAdmin
    .from('programs')
    .select('institution_id')
    .eq('id', cohort.program_id)
    .maybeSingle()
  if (!program?.institution_id) return { ok: false, reason: 'not_found' }

  const [institutionRes, profileRes, membershipRes] = await Promise.all([
    supabaseAdmin.from('institutions').select('id, name, slug, status').eq('id', program.institution_id).maybeSingle(),
    supabaseAdmin.from('users').select('is_super_admin').eq('id', userId).maybeSingle(),
    supabaseAdmin
      .from('institution_members')
      .select('role')
      .eq('institution_id', program.institution_id)
      .eq('user_id', userId)
      .eq('status', 'active')
      .maybeSingle(),
  ])
  const institution = institutionRes.data
  if (!institution) return { ok: false, reason: 'not_found' }

  const allowed = !!profileRes.data?.is_super_admin || (!!membershipRes.data && roles.includes(membershipRes.data.role))
  if (!allowed) return { ok: false, reason: 'forbidden' }

  return {
    ok: true,
    context: {
      cohort: {
        id: cohort.id,
        name: cohort.name,
        status: cohort.status,
        seat_limit: cohort.seat_limit,
        default_sponsorship: cohort.default_sponsorship,
      },
      institution: {
        id: institution.id,
        name: institution.name,
        slug: institution.slug,
        status: institution.status,
      },
    },
  }
}

export function newStartingPassword(): string {
  return startingPassword((n) => randomInt(n))
}

function isEmailTaken(error: { code?: string; status?: number; message?: string } | null): boolean {
  if (!error) return false
  return error.code === 'email_exists' || /already (been )?registered|already exists/i.test(error.message ?? '')
}

export type CreatedClassAccount =
  | { ok: true; userId: string; email: string; password: string }
  | { ok: false; reason: 'name_exhausted' | 'failed' }

/**
 * Make one pupil's account and put them in the cohort. The account is marked
 * in its app metadata, which only the server can write: that mark, not the
 * email, is what later allows staff of this institution to reset its password.
 */
export async function createClassAccount(input: {
  firstName: string
  lastName: string
  displayName: string
  school: string
  institutionId: string
  cohortId: string
  actorId: string
  sponsorship: string | null
}): Promise<CreatedClassAccount> {
  const base = signInNameBase(input.firstName, input.lastName)
  const password = newStartingPassword()

  for (let number = 1; number <= MAX_SAME_NAME; number++) {
    const email = classEmail(base, number, input.school)
    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      // No mailbox exists, so there is nothing to confirm and nothing is sent.
      email_confirm: true,
      user_metadata: { full_name: input.displayName },
      app_metadata: {
        provisioned_by: 'server',
        class_account: true,
        institution_id: input.institutionId,
        cohort_id: input.cohortId,
      },
    })

    if (isEmailTaken(error)) continue
    if (error || !data?.user) {
      console.error('Class account create failed:', error?.message)
      return { ok: false, reason: 'failed' }
    }

    const now = new Date().toISOString()
    const { error: memberError } = await supabaseAdmin.from('cohort_members').insert({
      cohort_id: input.cohortId,
      user_id: data.user.id,
      status: 'active',
      sponsorship: (input.sponsorship ?? 'institution_sponsored') as 'institution_sponsored',
      invited_by: input.actorId,
      joined_at: now,
    })
    if (memberError) {
      console.error('Class account could not join the cohort:', memberError.message)
      // Do not leave an account nobody can find: remove it again.
      await supabaseAdmin.auth.admin.deleteUser(data.user.id)
      return { ok: false, reason: 'failed' }
    }

    return { ok: true, userId: data.user.id, email, password }
  }

  return { ok: false, reason: 'name_exhausted' }
}

/**
 * True when this account was made from a class list of this institution.
 * Reads the app metadata the server wrote at creation; nothing the account's
 * owner can change.
 */
export async function isClassAccountOf(userId: string, institutionId: string): Promise<{ email: string } | null> {
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId)
  const user = data?.user
  if (error || !user?.email) return null
  const meta = (user.app_metadata ?? {}) as { class_account?: unknown; institution_id?: unknown }
  if (meta.class_account !== true || meta.institution_id !== institutionId || !isClassEmail(user.email)) return null
  return { email: user.email }
}
