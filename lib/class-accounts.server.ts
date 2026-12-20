import { createHmac, randomInt, randomUUID } from 'node:crypto'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { CLASS_EMAIL_DOMAIN, classEmail, isClassEmail, nameKey, signInNameBase, startingPassword } from '@/lib/class-accounts'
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

/**
 * The new password for one attempt at replacing a pupil's password. The same
 * attempt always gives the same password, so when the answer to an attempt is
 * lost and the page asks again under the same attempt, the two requests set the
 * SAME password, whichever of them lands last. It is keyed with the service
 * key, which only the server holds: knowing the attempt does not give the
 * password. (If that key is ever changed, an attempt in flight at that moment
 * gives a different password on its retry; the teacher asks once more.)
 */
export function passwordForAttempt(userId: string, attempt: string): string {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set')
  const bytes = createHmac('sha256', secret).update(`class-password:${userId.toLowerCase()}:${attempt.toLowerCase()}`).digest()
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
 * One look at the accounts that already hold this sign-in name at this school
 * (`amina.bello`, `amina.bello2`, ...): who they are, and the first few numbers
 * still free. Null when the look failed.
 */
async function namesTaken(
  base: string,
  school: string
): Promise<{ rows: Array<{ id: string; email: string; fullName: string }>; free: number[] } | null> {
  const { data, error } = await supabaseAdmin
    .from('users')
    .select('id, email, full_name')
    .like('email', `${base}%@${school}.${CLASS_EMAIL_DOMAIN}`)
    .limit(1000)
  if (error || !data) return null

  const taken = new Set<number>()
  const rows: Array<{ id: string; email: string; fullName: string }> = []
  const pattern = new RegExp(`^${base.replace(/\./g, '\\.')}(\\d*)@`)
  for (const row of data) {
    const email = (row.email ?? '').toLowerCase()
    const match = email.match(pattern)
    if (!match) continue
    taken.add(match[1] ? Number(match[1]) : 1)
    rows.push({ id: row.id, email, fullName: row.full_name ?? '' })
  }
  const free: number[] = []
  for (let number = 1; free.length < NAME_TRIES; number++) {
    // `amina.bello1` is never used: the first pupil has no number, the second is 2.
    if (!taken.has(number)) free.push(number)
  }
  return { rows, free }
}

/**
 * Take a just-made account away again, when the pupil is known not to have
 * been enrolled by this request. One database step holds the profile's row,
 * looks for a seat or a class record, and removes the profile only if there is
 * none (remove_unenrolled_class_account): checking in one request and deleting
 * in another could remove a pupil that something else enrolled in between. The
 * sign-in account is deleted only after the database confirms the profile went.
 * Returns false when an account that belongs to nobody is left behind; the
 * caller records that. An account that turns out to be enrolled is not left
 * behind: it is a pupil's.
 */
async function removeAccount(userId: string): Promise<boolean> {
  const { data: outcome, error } = await supabaseAdmin.rpc('remove_unenrolled_class_account', { p_user_id: userId })
  if (error) {
    console.error('Class account clean-up: profile not removed:', error.message)
    return false
  }
  // 'enrolled': it holds a seat or a class record, so it stays. With a class record it is somebody's
  // pupil (another request picked it up and enrolled it) and nothing is left behind. A seat with no
  // class record is not something the server does: that is written down.
  if (outcome === 'enrolled') {
    const record = await supabaseAdmin.from('class_accounts').select('user_id').eq('user_id', userId).maybeSingle()
    return !record.error && !!record.data
  }
  // 'missing': there is no profile to remove.
  if (outcome !== 'removed' && outcome !== 'missing') return false
  const { error: accountError } = await supabaseAdmin.auth.admin.deleteUser(userId)
  if (accountError) {
    console.error('Class account clean-up: account not removed:', accountError.message)
    return false
  }
  return true
}

/**
 * Class accounts of this school with this pupil's sign-in name (with or
 * without a number) and this pupil's name, that were made and never enrolled:
 * an earlier attempt created the account and did not finish. Nobody holds the
 * password of such an account, and it belongs to no pupil yet.
 *
 * Returns null when it cannot be told (a lookup failed): the caller must not
 * go on to make a new account on a guess.
 */
async function unfinishedAccounts(
  taken: Array<{ id: string; email: string; fullName: string }>,
  input: { nameKey: string; institutionId: string }
): Promise<Array<{ userId: string; email: string }> | null> {
  const sameName = taken.filter((row) => nameKey(row.fullName) === input.nameKey)
  if (sameName.length === 0) return []

  const { data: records, error } = await supabaseAdmin
    .from('class_accounts')
    .select('user_id')
    .in(
      'user_id',
      sameName.map((row) => row.id)
    )
  if (error || !records) return null
  const enrolled = new Set(records.map((record) => record.user_id))

  const unfinished: Array<{ userId: string; email: string }> = []
  for (const row of sameName) {
    if (enrolled.has(row.id)) continue
    // It must carry the sign-in service's own marks of a class account of THIS school.
    const { data, error: accountError } = await supabaseAdmin.auth.admin.getUserById(row.id)
    if (accountError && accountError.status !== 404) return null
    const account = data?.user
    if (!account) continue
    if (account.app_metadata?.class_account !== true || account.app_metadata?.institution_id !== input.institutionId) continue
    if ((account.email ?? '').toLowerCase() !== row.email) continue
    unfinished.push({ userId: row.id, email: row.email })
  }
  return unfinished
}

export type CreatedClassAccount =
  /**
   * `password` and `revision` are null when the account was made by an earlier
   * attempt: nobody holds its password, and none is set here. Otherwise
   * `revision` is the revision of the starting password (0: the password has
   * not changed since the account was enrolled). A slip is good while the
   * class still names that revision for the pupil.
   */
  | { ok: true; userId: string; email: string; password: string | null; revision: number | null }
  | { ok: false; reason: 'class_full' | 'same_name' | 'same_key' | 'no_free_name' | 'failed'; leftBehind?: string }

/**
 * Make one pupil's account and put them in the cohort.
 *
 * FIRST it looks for an account an earlier attempt made for this pupil and did
 * not finish (the enrolment failed, or the page was reloaded before it was
 * tried again): a class account of this school, with this pupil's sign-in name
 * and name, and no class record. If there is one, it is enrolled as it is and
 * no second account is made. Its password is NOT touched here: nobody holds
 * it, and the teacher gives the pupil a new one through the password route,
 * which has its own checks and its own protection against two requests
 * crossing. This does not depend on anything the browser remembers.
 *
 * Otherwise the account is made. Its id is chosen here, before anything is
 * created. The sign-up pass names it (see lib/signup-pass.server.ts), the
 * account is created with it, and it is what the pupil is enrolled under. So
 * when an answer is lost on the way back, the truth can be looked up by that
 * id before anything is removed.
 *
 * The database decides who an account belongs to: an account can be enrolled
 * once ("taken" otherwise). When two requests go for the same unfinished
 * account, one enrols it and the other is told so and makes nothing of it.
 *
 * An account is only removed when it is known not to be enrolled. One whose
 * state could not be established, or that could not be removed, is left alone
 * and reported in `leftBehind`.
 */
export async function createClassAccount(input: {
  firstName: string
  lastName: string
  displayName: string
  nameKey: string
  importKey: string
  /**
   * Null unless the teacher has said this pupil and the people of the same name
   * shown are different people; then, the mark of the people shown. The
   * database refuses if they are not the same people now.
   */
  sameNameSeen: string | null
  school: string
  institutionId: string
  cohortId: string
  actorId: string
  sponsorship: string | null
}): Promise<CreatedClassAccount> {
  const base = signInNameBase(input.firstName, input.lastName)
  const names = await namesTaken(base, input.school)
  if (!names) return { ok: false, reason: 'failed' }

  /**
   * Ask the database to put this account in the cohort, under this pupil's key. `attempt` is the
   * attempt its starting password counts as, or null for an account whose password nobody holds.
   */
  const enrol = (userId: string, attempt: string | null) =>
    supabaseAdmin.rpc('enroll_class_account', {
      p_user_id: userId,
      p_cohort_id: input.cohortId,
      p_institution_id: input.institutionId,
      p_import_key: input.importKey,
      p_name_key: input.nameKey,
      p_same_name_seen: input.sameNameSeen,
      p_actor: input.actorId,
      p_sponsorship: input.sponsorship,
      p_password_attempt: attempt,
    })
  /**
   * The enrolment gave no answer. Was this account enrolled under THIS pupil's key all the same?
   * `null` when that could not be read.
   */
  const enrolledUnderThisKey = async (userId: string): Promise<boolean | null> => {
    const record = await supabaseAdmin.from('class_accounts').select('user_id, import_key').eq('user_id', userId).maybeSingle()
    if (record.error) return null
    return !!record.data && record.data.import_key === input.importKey
  }

  // ── An account an earlier attempt made for this pupil and did not finish ──
  const unfinished = await unfinishedAccounts(names.rows, input)
  if (!unfinished) return { ok: false, reason: 'failed' }
  for (const account of unfinished) {
    const { data: outcome, error } = await enrol(account.userId, null)
    if (error) {
      console.error('Unfinished class account could not join the cohort:', error.message)
      if (await enrolledUnderThisKey(account.userId)) return { ok: true, ...account, password: null, revision: null }
      // Not known to be enrolled. It is left as it is, for the next attempt.
      return { ok: false, reason: 'failed' }
    }
    if (outcome === 'enrolled') return { ok: true, ...account, password: null, revision: null }
    // Another request enrolled this account for its own pupil in the same moment: look further.
    if (outcome === 'taken') continue
    // The class is full, the name is already in it, or the key has an account: nothing is made,
    // and the unfinished account stays for when the teacher has settled that.
    return { ok: false, reason: outcome === 'class_full' || outcome === 'same_name' || outcome === 'same_key' ? outcome : 'failed' }
  }

  // ── A new account ──
  const password = newStartingPassword()
  // What its starting password counts as, among attempts at this pupil's password: recorded with
  // the enrolment, it holds the pupil against a replacement until this request has handed the
  // password over. The password's revision is 0.
  const attempt = randomUUID()
  const revision = 0
  for (const number of names.free) {
    const email = classEmail(base, number, input.school)
    const userId = await issueSignupPass(email, 'class_account')
    if (!userId) return { ok: false, reason: 'failed' }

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
      // The account may have been made all the same, if only the answer was lost. Look by its id,
      // which only this request knows: if it is there, this request made it, with this password.
      const made = await supabaseAdmin.auth.admin.getUserById(userId)
      if (made.data?.user?.email?.toLowerCase() !== email) {
        const known = !made.error || made.error.status === 404
        // Not there: a clean failure. Could not tell: say so, and leave whatever is there.
        return known ? { ok: false, reason: 'failed' } : { ok: false, reason: 'failed', leftBehind: userId }
      }
    }

    const { data: outcome, error: enrollError } = await enrol(userId, attempt)
    if (!enrollError && outcome === 'enrolled') return { ok: true, userId, email, password, revision }

    if (enrollError) {
      console.error('Class account could not join the cohort:', enrollError.message)
      // The pupil may have been enrolled all the same, if only the answer was lost.
      const mine = await enrolledUnderThisKey(userId)
      if (mine) return { ok: true, userId, email, password, revision }
      // No record yet, or it could not be read. The enrolment may still be finishing, so an
      // empty answer now proves nothing: the account is NOT removed. It is left alone and
      // written down. Sending the pupil again finds it, enrolled or unfinished.
      return { ok: false, reason: 'failed', leftBehind: userId }
    }

    // Another request found this account unfinished and enrolled it for its own pupil before
    // this one could. It is that pupil's account now; this pupil has none yet.
    if (outcome === 'taken') return { ok: false, reason: 'failed' }

    // The database answered, and the answer was not "enrolled": the pupil is known not to be
    // in the class through this request. Remove the account again. The removal itself checks,
    // in the same step, that nothing else has given the account a seat in the meantime.
    const reason =
      outcome === 'class_full' || outcome === 'same_name' || outcome === 'same_key' ? outcome : ('failed' as const)
    const removed = await removeAccount(userId)
    return removed ? { ok: false, reason } : { ok: false, reason, leftBehind: userId }
  }

  return { ok: false, reason: 'no_free_name' }
}

/** A pupil of the school who has a class account under the name being added. */
export interface SameNamePupil {
  user_id: string
  sign_in_name: string
  /** Holds a seat in the class the name is being added to. */
  in_this_class: boolean
}

/**
 * The people a teacher adding this name to this class has to think about, from
 * ONE look at the database (class_same_name): every class account of the
 * school under the name, by the name it was made with or the name on its
 * profile now, whichever class it was made in; and everyone who holds a seat
 * in this class under the name, whatever kind of account they have.
 *
 * `count` is how many, shown to the teacher. `mark` stands for exactly that
 * set of people: it is sent back with "this is a different pupil" and compared
 * again by the database when the pupil is enrolled, so a confirmation covers
 * the people who were shown, not merely as many.
 *
 * `pupils` are this school's class accounts among them, so the teacher can say
 * "this is the same pupil" and put that account in this class instead of
 * making another.
 *
 * Null when it could not be read.
 */
export async function sameNamePeople(
  institutionId: string,
  cohortId: string,
  key: string
): Promise<{ count: number; mark: string; pupils: SameNamePupil[] } | null> {
  const { data, error } = await supabaseAdmin.rpc('class_same_name', {
    p_institution_id: institutionId,
    p_cohort_id: cohortId,
    p_name_key: key,
  })
  const found = data as { count?: unknown; mark?: unknown; ids?: unknown } | null
  if (error || !found || typeof found.count !== 'number' || typeof found.mark !== 'string' || !Array.isArray(found.ids)) return null
  const ids = found.ids.filter((id): id is string => typeof id === 'string')
  if (found.count === 0) return { count: 0, mark: found.mark, pupils: [] }

  const pupils: SameNamePupil[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const some = ids.slice(i, i + CHUNK)
    const [records, profiles, seats] = await Promise.all([
      supabaseAdmin.from('class_accounts').select('user_id').eq('institution_id', institutionId).in('user_id', some),
      supabaseAdmin.from('users').select('id, email').in('id', some),
      supabaseAdmin
        .from('cohort_members')
        .select('user_id')
        .eq('cohort_id', cohortId)
        .in('status', [...SEAT_HOLDING_STATUSES])
        .in('user_id', some),
    ])
    if (records.error || !records.data || profiles.error || !profiles.data || seats.error || !seats.data) return null
    const ours = new Set(records.data.map((record) => record.user_id))
    const here = new Set(seats.data.map((seat) => seat.user_id))
    for (const profile of profiles.data) {
      if (!ours.has(profile.id) || !isClassEmail(profile.email)) continue
      pupils.push({ user_id: profile.id, sign_in_name: profile.email ?? '', in_this_class: here.has(profile.id) })
    }
  }
  pupils.sort((one, other) => one.sign_in_name.localeCompare(other.sign_in_name))
  return { count: found.count, mark: found.mark, pupils }
}

/**
 * Put a pupil who already has a class account of this school into this class,
 * with that account: the teacher said "this is the same pupil". The account
 * must be a class account of this school under the SAME name, so this cannot
 * be used to put some other pupil in under a name of the caller's choosing.
 * "The same name" is the name the account was made with, or the name on its
 * profile now. Nothing is made and no password is touched. `added` is false
 * when the pupil already held a seat in the class.
 */
export async function addExistingClassAccount(input: {
  userId: string
  nameKey: string
  institutionId: string
  cohortId: string
  actorId: string
  sponsorship: string | null
}): Promise<
  | { ok: true; email: string; added: boolean }
  /**
   * `completed`: the pupil has finished this class and stays on its completed list; nothing changed.
   * `stale`: the account is not (or no longer) a class account of this school under this name, so it
   * is not what the teacher was shown. Asking again will not help; showing who has the name now will.
   * `failed`: something could not be looked up or written; the same request may be sent again.
   */
  | { ok: false; reason: 'completed'; email: string }
  | { ok: false; reason: 'class_full' | 'stale' | 'failed' }
> {
  const [record, profile] = await Promise.all([
    supabaseAdmin
      .from('class_accounts')
      .select('user_id, name_key')
      .eq('user_id', input.userId)
      .eq('institution_id', input.institutionId)
      .maybeSingle(),
    supabaseAdmin.from('users').select('email, full_name').eq('id', input.userId).maybeSingle(),
  ])
  if (record.error || profile.error) return { ok: false, reason: 'failed' }
  if (!record.data || !profile.data?.email || !isClassEmail(profile.data.email)) return { ok: false, reason: 'stale' }
  if (record.data.name_key !== input.nameKey && nameKey(profile.data.full_name ?? '') !== input.nameKey) return { ok: false, reason: 'stale' }

  const { data: outcome, error } = await supabaseAdmin.rpc('add_class_account_to_cohort', {
    p_user_id: input.userId,
    p_cohort_id: input.cohortId,
    p_institution_id: input.institutionId,
    p_actor: input.actorId,
    p_sponsorship: input.sponsorship,
  })
  if (error) {
    console.error('Existing class account could not be added to the cohort:', error.message)
    return { ok: false, reason: 'failed' }
  }
  if (outcome === 'added' || outcome === 'already_member') return { ok: true, email: profile.data.email, added: outcome === 'added' }
  if (outcome === 'completed') return { ok: false, reason: 'completed', email: profile.data.email }
  // The record went between the look above and the database's own look.
  if (outcome === 'not_class_account') return { ok: false, reason: 'stale' }
  return { ok: false, reason: outcome === 'class_full' ? 'class_full' : 'failed' }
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
  /**
   * For a class account: the revision of the password the account is KNOWN to
   * have. Null when that is not known (nobody holds its password, or it was
   * changed some other way, by the pupil for one).
   */
  current_revision: number | null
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
      supabaseAdmin
        .from('class_accounts')
        .select('user_id, password_changes, password_known_change')
        .eq('institution_id', institutionId)
        .in('user_id', ids),
    ])
    if (usersRes.error || !usersRes.data || classRes.error || !classRes.data) return null
    // The password is known only while the count of changes is the one it was known at.
    const classIds = new Map(
      classRes.data.map((row) => [row.user_id, row.password_known_change === row.password_changes ? row.password_changes : null])
    )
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
        current_revision: classIds.get(member.user_id) ?? null,
      })
    }
  }
  return roster
}
