import { createHmac, randomInt } from 'node:crypto'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { CLASS_EMAIL_DOMAIN, classEmail, isClassEmail, signInNameBase, startingPassword } from '@/lib/class-accounts'
import { issueSignupPass, withdrawSignupPass } from '@/lib/signup-pass.server'

/** Roles that may create class-list accounts. */
export const CLASS_LIST_MANAGERS: readonly string[] = ['institution_admin', 'program_manager']
/** Roles that may see the class list and give a pupil a new password. Teachers are instructors or facilitators. */
export const CLASS_LIST_STAFF: readonly string[] = ['institution_admin', 'program_manager', 'facilitator', 'instructor']

/** Member statuses that hold a seat. The database function enroll_class_account counts the same three. */
export const SEAT_HOLDING_STATUSES = ['active', 'pending_approval', 'invited'] as const

/** Sign-in names tried for one pupil when another account takes a name in the same moment. */
const NAME_TRIES = 6

export interface ClassListContext {
  cohort: { id: string; name: string; status: string; seat_limit: number | null; default_sponsorship: string | null }
  institution: { id: string; name: string; slug: string; status: string }
  /** The caller is a platform super admin acting from outside the institution. */
  asPlatformAdmin: boolean
}

export type ClassListAccess =
  | { ok: true; context: ClassListContext }
  /** `unavailable`: a lookup failed, so nothing is known about this person's access either way. */
  | { ok: false; reason: 'not_found' | 'forbidden' | 'not_approved' | 'unavailable' }

/**
 * The cohort, the institution that owns it, and whether this person may work
 * on its class list.
 *
 *  - The caller's own account must be active. A person suspended on the
 *    platform keeps no access here, whatever their membership row says.
 *  - Staff must be an active member of the cohort's institution holding one
 *    of `roles`, and the institution must be approved. Class lists hold
 *    pupils' sign-in names and the power to replace their passwords, so staff
 *    of an institution that is pending, rejected or suspended have neither.
 *  - A platform super admin may open any class list, approved or not, to help
 *    a school. Creating accounts still needs an approved institution: the
 *    route checks that for everyone.
 */
export async function loadClassListContext(
  userId: string,
  cohortId: string,
  roles: readonly string[]
): Promise<ClassListAccess> {
  // A lookup that fails says nothing about who may do what. It is reported as
  // "unavailable" (the routes answer with a server error), never as "not found"
  // or "no access": the page drops a person's unsaved slips when it is told
  // they have no access, and must not do that because the database hiccupped.
  const { data: cohort, error: cohortError } = await supabaseAdmin
    .from('cohorts')
    .select('id, name, status, seat_limit, default_sponsorship, program_id')
    .eq('id', cohortId)
    .maybeSingle()
  if (cohortError) return { ok: false, reason: 'unavailable' }
  if (!cohort) return { ok: false, reason: 'not_found' }

  const { data: program, error: programError } = await supabaseAdmin
    .from('programs')
    .select('institution_id')
    .eq('id', cohort.program_id)
    .maybeSingle()
  if (programError) return { ok: false, reason: 'unavailable' }
  if (!program?.institution_id) return { ok: false, reason: 'not_found' }

  const [institutionRes, profileRes, membershipRes] = await Promise.all([
    supabaseAdmin.from('institutions').select('id, name, slug, status').eq('id', program.institution_id).maybeSingle(),
    supabaseAdmin.from('users').select('is_super_admin, status').eq('id', userId).maybeSingle(),
    supabaseAdmin
      .from('institution_members')
      .select('role')
      .eq('institution_id', program.institution_id)
      .eq('user_id', userId)
      .eq('status', 'active')
      .maybeSingle(),
  ])
  if (institutionRes.error || profileRes.error || membershipRes.error) return { ok: false, reason: 'unavailable' }
  const institution = institutionRes.data
  if (!institution) return { ok: false, reason: 'not_found' }

  const profile = profileRes.data
  if (!profile || profile.status !== 'active') return { ok: false, reason: 'forbidden' }

  const asPlatformAdmin = profile.is_super_admin === true
  const isStaff = !!membershipRes.data && roles.includes(membershipRes.data.role)
  if (!asPlatformAdmin && !isStaff) return { ok: false, reason: 'forbidden' }
  if (!asPlatformAdmin && institution.status !== 'approved') return { ok: false, reason: 'not_approved' }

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
      asPlatformAdmin,
    },
  }
}

export function newStartingPassword(): string {
  return startingPassword((n) => randomInt(n))
}

/** What ids and replacement passwords are worked out with. Only the server holds it. */
const derivationSecret = () => process.env.SUPABASE_SERVICE_ROLE_KEY || 'sabitek-class-accounts'

/**
 * The id a pupil's account has: worked out from the school and the import key
 * the pupil was sent under, so that every attempt for one pupil is an attempt
 * at one account, and a retry can never make a second. It cannot be guessed or
 * steered from outside: it is keyed with a secret only the server holds.
 */
export function classAccountId(institutionId: string, importKey: string): string {
  const bytes = createHmac('sha256', derivationSecret()).update(`class-account-id:${institutionId}:${importKey}`).digest()
  // The shape of a random (version 4) UUID.
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * The new password for one attempt at replacing a pupil's password. The same
 * attempt always gives the same password, so when the answer to an attempt is
 * lost and the page asks again under the same attempt, the two requests set the
 * SAME password, whichever of them lands last. Keyed with the server's secret:
 * knowing the attempt does not give the password.
 */
export function passwordForAttempt(userId: string, attempt: string): string {
  const bytes = createHmac('sha256', derivationSecret()).update(`class-password:${userId}:${attempt}`).digest()
  let at = 0
  return startingPassword((n) => {
    const value = bytes.readUInt32BE(at)
    at += 4
    return value % n
  })
}

function isEmailTaken(error: { code?: string; status?: number; message?: string } | null): boolean {
  if (!error) return false
  return error.code === 'email_exists' || /already (been )?registered|already exists/i.test(error.message ?? '')
}

/**
 * The first few numbers still free for this sign-in name at this school:
 * `amina.bello`, then `amina.bello2`, and so on. One look at the names already
 * taken, instead of trying them one by one.
 */
async function freeNumbers(base: string, school: string): Promise<number[] | null> {
  const { data, error } = await supabaseAdmin
    .from('users')
    .select('email')
    .like('email', `${base}%@${school}.${CLASS_EMAIL_DOMAIN}`)
    .limit(1000)
  if (error || !data) return null

  const taken = new Set<number>()
  const pattern = new RegExp(`^${base.replace(/\./g, '\\.')}(\\d*)@`)
  for (const row of data) {
    const match = (row.email ?? '').toLowerCase().match(pattern)
    if (match) taken.add(match[1] ? Number(match[1]) : 1)
  }
  const free: number[] = []
  for (let number = 1; free.length < NAME_TRIES; number++) {
    // `amina.bello1` is never used: the first pupil has no number, the second is 2.
    if (!taken.has(number)) free.push(number)
  }
  return free
}

/**
 * Take a just-made account away again, when the pupil is known not to have
 * been enrolled by this request. One database step holds the profile's row,
 * looks for a seat or a class record, and removes the profile only if there is
 * none (remove_unenrolled_class_account): checking in one request and deleting
 * in another could remove a pupil that something else enrolled in between. The
 * sign-in account is deleted only after the database confirms the profile went.
 * Returns false when anything is left behind; the caller records that.
 */
async function removeAccount(userId: string): Promise<boolean> {
  const { data: outcome, error } = await supabaseAdmin.rpc('remove_unenrolled_class_account', { p_user_id: userId })
  if (error) {
    console.error('Class account clean-up: profile not removed:', error.message)
    return false
  }
  // 'enrolled': something gave it a seat after all, so it stays. 'missing': there is no profile to remove.
  if (outcome !== 'removed' && outcome !== 'missing') return false
  const { error: accountError } = await supabaseAdmin.auth.admin.deleteUser(userId)
  if (accountError) {
    console.error('Class account clean-up: account not removed:', accountError.message)
    return false
  }
  return true
}

export type CreatedClassAccount =
  | { ok: true; userId: string; email: string; password: string }
  | { ok: false; reason: 'class_full' | 'same_name' | 'same_key' | 'no_free_name' | 'failed'; leftBehind?: string }

/**
 * Make one pupil's account and put them in the cohort.
 *
 * The account's id is worked out from the school and the pupil's import key
 * (`classAccountId`), so every attempt for the same pupil is an attempt at the
 * SAME account. That is what stops a retry from making a second one:
 *
 *  - If an account with that id already exists, an earlier attempt made it and
 *    did not finish (the enrolment failed, or its answer was lost). It is not
 *    made again. Nobody holds its password, so it is given this request's
 *    password, and then enrolled.
 *  - Otherwise the account is created under that id. The sign-up pass names
 *    the id (see lib/signup-pass.server.ts).
 *
 * A password is handed out only when this request knows it is the one the
 * account has: it created the account cleanly, or it set the password itself
 * on an account that was already there. When creating gives no clear answer,
 * nothing is handed out and nothing is removed: the account, if there is one,
 * is reported in `leftBehind`, and sending the pupil again picks it up.
 *
 * An account is only removed when it is known not to be enrolled.
 */
export async function createClassAccount(input: {
  firstName: string
  lastName: string
  displayName: string
  nameKey: string
  importKey: string
  allowSameName: boolean
  school: string
  institutionId: string
  cohortId: string
  actorId: string
  sponsorship: string | null
}): Promise<CreatedClassAccount> {
  const userId = classAccountId(input.institutionId, input.importKey)
  const password = newStartingPassword()

  /** Put the account in the cohort. It exists, and its password is `password`. */
  const enrol = async (email: string): Promise<CreatedClassAccount> => {
    const { data: outcome, error: enrollError } = await supabaseAdmin.rpc('enroll_class_account', {
      p_user_id: userId,
      p_cohort_id: input.cohortId,
      p_institution_id: input.institutionId,
      p_import_key: input.importKey,
      p_name_key: input.nameKey,
      p_allow_same_name: input.allowSameName,
      p_actor: input.actorId,
      p_sponsorship: input.sponsorship,
    })
    if (!enrollError && outcome === 'enrolled') return { ok: true, userId, email, password }

    if (enrollError) {
      console.error('Class account could not join the cohort:', enrollError.message)
      // The pupil may have been enrolled all the same, if only the answer was lost.
      const record = await supabaseAdmin.from('class_accounts').select('user_id').eq('user_id', userId).maybeSingle()
      if (record.data) return { ok: true, userId, email, password }
      // No record yet, or it could not be read. The enrolment may still be finishing, so an
      // empty answer now proves nothing: the account is NOT removed. It is left alone and
      // written down. Sending the pupil again finds it under the same id and finishes the job.
      return { ok: false, reason: 'failed', leftBehind: userId }
    }

    // The database answered, and the answer was not "enrolled": the pupil is known not to be
    // in the class through this request. Remove the account again. The removal itself checks,
    // in the same step, that nothing else has given the account a seat in the meantime.
    const reason =
      outcome === 'class_full' || outcome === 'same_name' || outcome === 'same_key' ? outcome : ('failed' as const)
    const removed = await removeAccount(userId)
    return removed ? { ok: false, reason } : { ok: false, reason, leftBehind: userId }
  }

  // Is there an account under this pupil's id already?
  const earlier = await supabaseAdmin.auth.admin.getUserById(userId)
  if (!earlier.data?.user && earlier.error && earlier.error.status !== 404) {
    // Could not tell. Nothing is made on a guess.
    console.error('Class account look-up failed:', earlier.error.message)
    return { ok: false, reason: 'failed' }
  }
  if (earlier.data?.user) {
    const account = earlier.data.user
    const email = (account.email ?? '').toLowerCase()
    // It must be what an earlier attempt for this pupil would have made, and nothing else.
    const ours =
      account.app_metadata?.class_account === true &&
      account.app_metadata?.institution_id === input.institutionId &&
      email.endsWith(`@${input.school}.${CLASS_EMAIL_DOMAIN}`)
    if (!ours) {
      console.error('Class account id is held by an account that is not a class account of this school:', userId)
      return { ok: false, reason: 'failed' }
    }
    const profile = await supabaseAdmin.from('users').select('id').eq('id', userId).maybeSingle()
    if (profile.error) return { ok: false, reason: 'failed', leftBehind: userId }
    if (profile.data) {
      // The password it was made with never reached a teacher. Give it this one, then enrol it.
      const { error: passwordError } = await supabaseAdmin.auth.admin.updateUserById(userId, { password })
      if (passwordError) {
        console.error('Class account password could not be set:', passwordError.message)
        return { ok: false, reason: 'failed', leftBehind: userId }
      }
      return enrol(email)
    }
    // Its profile is gone: a removal got half way. Finish it, and make the account afresh below.
    if (!(await removeAccount(userId))) return { ok: false, reason: 'failed', leftBehind: userId }
  }

  const base = signInNameBase(input.firstName, input.lastName)
  const numbers = await freeNumbers(base, input.school)
  if (!numbers) return { ok: false, reason: 'failed' }

  for (const number of numbers) {
    const email = classEmail(base, number, input.school)
    if (!(await issueSignupPass(email, 'class_account', userId))) return { ok: false, reason: 'failed' }

    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      id: userId,
      email,
      password,
      // No mailbox exists, so there is nothing to confirm and nothing is sent.
      email_confirm: true,
      user_metadata: { full_name: input.displayName },
      app_metadata: {
        provisioned_by: 'server',
        class_account: true,
        institution_id: input.institutionId,
      },
    })

    if (isEmailTaken(error)) {
      // Someone took this name in the same moment. The pass was not used; try the next number.
      await withdrawSignupPass(email, userId)
      continue
    }
    if (error || !data?.user) {
      console.error('Class account create failed:', error?.message)
      await withdrawSignupPass(email, userId)
      const made = await supabaseAdmin.auth.admin.getUserById(userId)
      // Not there, for certain: a clean failure.
      if (!made.data?.user && made.error?.status === 404) return { ok: false, reason: 'failed' }
      // There is an account under this id now, or we could not tell. It may be ours with the
      // answer lost, or made in the same moment by another request for the same pupil, with
      // that request's password. We cannot know which, so no password is handed out and
      // nothing is removed. Sending the pupil again finds the account and gives it a new one.
      return { ok: false, reason: 'failed', leftBehind: userId }
    }

    return enrol(email)
  }

  return { ok: false, reason: 'no_free_name' }
}

export interface ClassAccountRecord {
  userId: string
  cohortId: string | null
  nameKey: string
  createdBy: string | null
}

/**
 * The class account made earlier for this key, if there is one. Sending the
 * same pupil again (a dropped connection, a second press of the button) finds
 * the first account instead of making another. Throws when the lookup itself
 * fails, so a fault is never taken for "no such account".
 */
export async function findClassAccountByKey(institutionId: string, importKey: string): Promise<ClassAccountRecord | null> {
  const { data, error } = await supabaseAdmin
    .from('class_accounts')
    .select('user_id, cohort_id, name_key, created_by')
    .eq('institution_id', institutionId)
    .eq('import_key', importKey)
    .maybeSingle()
  if (error) throw new Error(`Class account lookup failed: ${error.message}`)
  if (!data) return null
  return { userId: data.user_id, cohortId: data.cohort_id, nameKey: data.name_key, createdBy: data.created_by }
}

/**
 * The account, when staff of this institution may replace its password: it
 * was made from a class list of this institution AND it is still nothing more
 * than a pupil. Anything else is refused, so this can never be a way into an
 * account that holds more than a pupil's own work:
 *
 *  - the server's record of the class account, for this institution;
 *  - the sign-in service's own mark, and an address still under the class domain;
 *  - a learner on the platform: not an instructor, not a platform admin;
 *  - no membership of any institution's staff, in any state.
 */
export async function resettableClassAccount(userId: string, institutionId: string): Promise<{ email: string } | null> {
  const [recordRes, accountRes, profileRes, staffRes] = await Promise.all([
    supabaseAdmin
      .from('class_accounts')
      .select('user_id')
      .eq('user_id', userId)
      .eq('institution_id', institutionId)
      .maybeSingle(),
    supabaseAdmin.auth.admin.getUserById(userId),
    supabaseAdmin.from('users').select('role, is_super_admin, platform_role').eq('id', userId).maybeSingle(),
    supabaseAdmin.from('institution_members').select('id').eq('user_id', userId).limit(1),
  ])

  if (recordRes.error || !recordRes.data) return null

  const account = accountRes.data?.user
  if (accountRes.error || !account?.email || !isClassEmail(account.email)) return null
  const mark = (account.app_metadata ?? {}) as { class_account?: unknown; institution_id?: unknown }
  if (mark.class_account !== true || mark.institution_id !== institutionId) return null

  const profile = profileRes.data
  if (profileRes.error || !profile) return null
  if (profile.role !== 'learner' || profile.is_super_admin || profile.platform_role) return null

  if (staffRes.error || !staffRes.data || staffRes.data.length > 0) return null

  return { email: account.email }
}

/**
 * True when this account was made from a class list. Such an account is a
 * pupil's and is never given a staff role. Throws when the lookup itself
 * fails: a fault must not be taken for "an ordinary account". (The database
 * refuses a staff row for a class account as well.)
 */
export async function isClassListAccount(userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.from('class_accounts').select('user_id').eq('user_id', userId).maybeSingle()
  if (error) throw new Error(`Class account lookup failed: ${error.message}`)
  return !!data
}

export interface RosterMember {
  user_id: string
  full_name: string
  email: string
  status: string
  joined_at: string | null
  /** Made from a class list of this institution. */
  class_account: boolean
}

const PAGE = 1000
const CHUNK = 200

/**
 * Everyone who holds a seat in the cohort, read a page at a time (the data
 * API returns at most 1,000 rows per request), with which of them are
 * class-list accounts of this institution.
 */
export async function loadRoster(cohortId: string, institutionId: string): Promise<RosterMember[] | null> {
  const members: Array<{ user_id: string; status: string; joined_at: string | null }> = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseAdmin
      .from('cohort_members')
      .select('user_id, status, joined_at')
      .eq('cohort_id', cohortId)
      .in('status', [...SEAT_HOLDING_STATUSES])
      .order('id')
      .range(from, from + PAGE - 1)
    if (error || !data) return null
    members.push(...data)
    if (data.length < PAGE) break
  }

  const roster: RosterMember[] = []
  for (let i = 0; i < members.length; i += CHUNK) {
    const ids = members.slice(i, i + CHUNK).map((member) => member.user_id)
    const [usersRes, classRes] = await Promise.all([
      supabaseAdmin.from('users').select('id, full_name, email').in('id', ids),
      supabaseAdmin.from('class_accounts').select('user_id').eq('institution_id', institutionId).in('user_id', ids),
    ])
    if (usersRes.error || !usersRes.data || classRes.error || !classRes.data) return null
    const classIds = new Set(classRes.data.map((row) => row.user_id))
    const byId = new Map(usersRes.data.map((user) => [user.id, user]))
    for (const member of members.slice(i, i + CHUNK)) {
      const user = byId.get(member.user_id)
      if (!user) continue
      roster.push({
        user_id: member.user_id,
        full_name: user.full_name ?? '',
        email: user.email ?? '',
        status: member.status,
        joined_at: member.joined_at,
        class_account: classIds.has(member.user_id),
      })
    }
  }
  return roster
}
