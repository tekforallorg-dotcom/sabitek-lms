import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n')
const migration = read('supabase/migrations/20261218_pilot_access_fixes.sql')
const rollback = read('supabase/migrations/20261218_pilot_access_fixes_rollback.sql')

// ---- the database stand-in used by lib/access/lesson-open.ts -------------------

const db = vi.hoisted(() => ({
  unlocked: { data: true as boolean | null, error: null as { message: string } | null },
  completed: { data: [] as Array<{ lesson_id: string }> | null, error: null as { message: string } | null },
  rpcCalls: [] as Array<{ name: string; args: Record<string, string> }>,
  accessType: 'free' as 'free' | 'purchased' | 'cohort_sponsored' | 'none',
  programLocked: false,
  programAsked: 0,
  instructorId: 'someone-else',
}))

vi.mock('@/lib/supabase-admin', () => {
  const progressQuery = {
    select: () => progressQuery,
    eq: () => progressQuery,
    not: () => progressQuery,
    limit: () => Promise.resolve(db.completed),
  }
  const courseQuery = {
    select: () => courseQuery,
    eq: () => courseQuery,
    maybeSingle: () => Promise.resolve({ data: { instructor_id: db.instructorId }, error: null }),
  }
  return {
    supabaseAdmin: {
      rpc: (name: string, args: Record<string, string>) => {
        db.rpcCalls.push({ name, args })
        return Promise.resolve(db.unlocked)
      },
      from: (table: string) => (table === 'courses' ? courseQuery : progressQuery),
    },
  }
})

vi.mock('@/lib/course-access', () => ({
  checkCourseAccess: () => Promise.resolve({ hasAccess: true, accessType: db.accessType }),
}))

vi.mock('@/lib/access/program-sequence', () => ({
  getProgramLockForCourse: () => {
    db.programAsked++
    return Promise.resolve({ locked: db.programLocked, blocking: null })
  },
}))

import { isLessonLocked } from '@/lib/access/lesson-open'
import { unguessableName } from '@/lib/upload-name'

/**
 * Four access gaps closed before the schools pilot. The database rules were
 * run on production as a learner, an instructor and a signed-out visitor in a
 * rolled-back transaction (see the pull request); these tests keep the files
 * and the server routes from drifting.
 */
describe('a locked lesson stays locked on the server', () => {
  beforeEach(() => {
    db.unlocked = { data: true, error: null }
    db.completed = { data: [], error: null }
    db.rpcCalls.length = 0
    db.accessType = 'free'
    db.programLocked = false
    db.programAsked = 0
    db.instructorId = 'someone-else'
  })

  it('asks the same database rule that decides whether a lesson may be completed', async () => {
    await isLessonLocked('user-1', 'lesson-1', 'course-1')
    expect(db.rpcCalls).toEqual([
      { name: 'is_lesson_unlocked', args: { p_lesson_id: 'lesson-1', p_user: 'user-1' } },
    ])
  })

  it('an unlocked lesson is open', async () => {
    expect(await isLessonLocked('user-1', 'lesson-1', 'course-1')).toBe(false)
  })

  it('a lesson with unfinished lessons before it is locked', async () => {
    db.unlocked = { data: false, error: null }
    expect(await isLessonLocked('user-1', 'lesson-1', 'course-1')).toBe(true)
  })

  it('a completed lesson stays open for review even if an earlier lesson was added later', async () => {
    db.unlocked = { data: false, error: null }
    db.completed = { data: [{ lesson_id: 'lesson-1' }], error: null }
    expect(await isLessonLocked('user-1', 'lesson-1', 'course-1')).toBe(false)
  })

  it('a database failure is an error, never "locked" and never "open"', async () => {
    db.unlocked = { data: null, error: { message: 'timeout' } }
    await expect(isLessonLocked('user-1', 'lesson-1', 'course-1')).rejects.toThrow(/timeout/)

    db.unlocked = { data: false, error: null }
    db.completed = { data: null, error: { message: 'timeout' } }
    await expect(isLessonLocked('user-1', 'lesson-1', 'course-1')).rejects.toThrow(/timeout/)
  })

  it('a course locked behind an earlier course of the program locks its lessons too', async () => {
    db.accessType = 'cohort_sponsored'
    db.programLocked = true
    expect(await isLessonLocked('user-1', 'lesson-1', 'course-1')).toBe(true)
  })

  it('program order only applies to a course reached through a cohort, as in the lesson loader', async () => {
    db.programLocked = true
    for (const accessType of ['free', 'purchased', 'none'] as const) {
      db.accessType = accessType
      expect(await isLessonLocked('user-1', 'lesson-1', 'course-1'), accessType).toBe(false)
    }
    expect(db.programAsked).toBe(0)
    // The loader makes the same decision from the same two answers.
    expect(read('app/api/learner/lesson-data/route.ts')).toMatch(
      /!isInstructor && \(access as any\)\?\.accessType === 'cohort_sponsored'\s*\? getProgramLockForCourse\(userId, course\.id\)/
    )
  })

  it("program order never locks a course's own instructor", async () => {
    db.accessType = 'cohort_sponsored'
    db.programLocked = true
    db.instructorId = 'user-1'
    expect(await isLessonLocked('user-1', 'lesson-1', 'course-1')).toBe(false)
  })

  it('the lesson loader removes the body and the quiz of a locked lesson', () => {
    const route = read('app/api/learner/lesson-data/route.ts')
    // Worked out with the same function the lesson page uses.
    expect(route).toContain("import { buildLessonSequence, computeLockMap } from '@/lib/lesson-gating'")
    expect(route).toMatch(
      /const lessonLocked =\s*!isInstructor && \(programLock\.locked \|\| !!lockMap\.get\(currentLesson\.id\)\?\.locked\)/
    )
    // One lesson is opened, and it is matched by id: a second lesson sharing
    // the slug does not travel with its body.
    expect(route).toContain('const opened = (lessonsRes.data || []).find((l) => l.slug === lessonSlug)')
    expect(route).toContain('canView && l.id === opened.id ? l : stripLessonBody(l)')
    expect(route).not.toContain('l.slug === lessonSlug ? l : stripLessonBody(l)')
    expect(route).toMatch(
      /if \(lessonLocked\) \{\s*const lockedId = currentLesson\.id\s*lessons = lessons\.map\(\(l\) => \(l\.id === lockedId \? stripLessonBody\(l\) : l\)\)\s*\}/
    )
    expect(route).toContain('quiz: canView && !lessonLocked ? quizData.quiz : null,')
    // The lock is decided before anything is returned.
    expect(route.indexOf('const lessonLocked')).toBeLessThan(route.indexOf('return apiSuccess({'))
  })

  it('a quiz is neither handed out nor graded for a locked lesson', () => {
    const grade = read('app/api/quizzes/grade/route.ts')
    expect(grade).toMatch(
      /if \(await isLessonLocked\(userId, lessonId, courseId\)\) \{\s*return NextResponse\.json\(\{ error: LESSON_LOCKED_MESSAGE \}, \{ status: 403 \}\)/
    )
    // Refused before the quiz row (with its answers) is even read.
    expect(grade.indexOf('await isLessonLocked(userId, lessonId, courseId)')).toBeLessThan(
      grade.indexOf(".from('quizzes')")
    )

    // Questions go to someone enrolled who has reached the lesson.
    const forLesson = read('app/api/quizzes/for-lesson/route.ts')
    expect(forLesson).toMatch(
      /const withheld =\s*!!quiz &&\s*\(!\(await canDoCourseWork\(userData\.user\.id, courseId\)\) \|\|\s*\(await isLessonLocked\(userData\.user\.id, lessonId, courseId\)\)\)/
    )
    expect(forLesson).toContain('quiz: withheld ? null : quiz')
  })

  it('the AI helpers only work on a lesson the person is enrolled in and has reached', () => {
    for (const path of ['app/api/ai/summary/route.ts', 'app/api/ai/qa/route.ts']) {
      const route = read(path)
      const access = route.indexOf('canAccessCourseContent(auth.user.id, lesson.course_id)')
      const enrolled = route.indexOf('canDoCourseWork(auth.user.id, lesson.course_id)')
      const locked = route.indexOf('isLessonLocked(auth.user.id, lessonId, lesson.course_id)')
      const quota = route.indexOf('checkAIQuota(')
      expect(access, path).toBeGreaterThan(-1)
      expect(enrolled, path).toBeGreaterThan(access)
      expect(locked, path).toBeGreaterThan(enrolled)
      // Refused before any quota is spent or any text is generated.
      expect(quota, path).toBeGreaterThan(locked)
    }
    const bot = read('app/api/sabibot/route.ts')
    expect(bot).toMatch(
      /\(await canAccessCourseContent\(userContext\.userId, lesson\.course_id\)\) &&\s*\(await canDoCourseWork\(userContext\.userId, lesson\.course_id\)\) &&\s*!\(await isLessonLocked\(userContext\.userId, lesson\.id, lesson\.course_id\)\)/
    )
  })

  it('the database only returns a lesson row to someone who may open it', () => {
    expect(migration).toContain('drop policy if exists lessons_select_tenancy on public.lessons;')
    expect(migration).toMatch(
      /create policy lessons_select_can_open on public\.lessons\s+as permissive\s+for select\s+to authenticated\s+using \(public\.can_open_lesson\(id, \(select auth\.uid\(\)\)\)\);/
    )
    const fn = migration.slice(
      migration.indexOf('create or replace function public.can_open_lesson'),
      migration.indexOf('revoke all on function public.can_open_lesson')
    )
    expect(fn).toMatch(/security definer\s+set search_path to ''/)
    expect(fn).toContain('c.instructor_id = p_user')
    expect(fn).toContain('public.can_read_course(c.id, p_user)')
    expect(fn).toContain('from public.course_enrollments ce')
    expect(fn).toContain('public.is_lesson_unlocked(l.id, p_user)')
    // Completed lessons stay readable, as on the lesson page.
    expect(fn).toContain('up.completed_at is not null')
    // A course locked behind an earlier course of the program stays closed.
    expect(fn).toContain('and not public.is_course_program_locked(c.id, p_user)')
    // Defined before the function that uses it.
    expect(migration.indexOf('create or replace function public.is_course_program_locked')).toBeLessThan(
      migration.indexOf('create or replace function public.can_open_lesson')
    )
    // Not callable by signed-out visitors.
    expect(migration).toContain(
      'grant execute on function public.can_open_lesson(uuid, uuid) to authenticated, service_role;'
    )
  })

  it('the database works out program order the way the server does', () => {
    const fn = migration.slice(
      migration.indexOf('create or replace function public.is_course_program_locked'),
      migration.indexOf('revoke all on function public.is_course_program_locked')
    )
    expect(fn).toMatch(/security definer\s+set search_path to ''/)
    // Only a cohort-sponsored course: not free, not purchased, covered by an active cohort.
    expect(fn).toContain('and not (coalesce(c.is_free, false) or coalesce(c.price, 0) = 0)')
    expect(fn).toContain("and cp.status::text = 'successful'")
    expect(fn).toContain("and cm.status::text in ('active', 'completed')")
    expect(fn).toContain("and co.status::text = 'active'")
    // Opting out, and earlier required courses.
    expect(fn).toContain("cv.unlock_rules -> 'sequential' = 'false'::jsonb")
    expect(fn).toContain('and earlier.position < cv.position')
    expect(fn).toContain('and earlier.is_required is true')
    // The same pieces in the server's version.
    const server = read('lib/access/program-sequence.ts')
    expect(server).toContain('(row.unlock_rules as any)?.sequential === false')
    expect(server).toContain('if (row.is_required && !completed && blockingSoFar === null)')
  })

  it('learner pages do not read lessons through the narrowed rule', () => {
    // The course page, lesson page and catalogue are loaded by server routes
    // with the service role, so narrowing the rule does not empty them.
    for (const path of [
      'app/api/learner/lesson-data/route.ts',
      'app/api/learner/course-data/route.ts',
      'app/api/learner/resume/route.ts',
      'lib/access/catalogue.server.ts',
      'app/api/certificates/issue/route.ts',
    ]) {
      const route = read(path)
      expect(route, path).toContain("from '@/lib/supabase-admin'")
      expect(route, path).not.toMatch(/from '@\/lib\/supabase'/)
    }
    expect(read('app/courses/[slug]/page.tsx')).not.toContain(".from('lessons')")
    expect(read('app/courses/[slug]/lessons/[lessonSlug]/page.tsx')).not.toContain(".from('lessons')")
  })
})

describe('team membership', () => {
  const route = read('app/api/institutions/[id]/members/route.ts')
  const get = route.slice(route.indexOf('export async function GET'), route.indexOf('export async function POST'))
  const post = route.slice(route.indexOf('export async function POST'))

  it('the team list, with its email addresses, is only for people who manage the team', () => {
    expect(get).toMatch(
      /const managesTeam =\s*membership\?\.status === 'active' &&\s*\(membership\.role === 'institution_admin' \|\| membership\.role === 'program_manager'\)/
    )
    expect(get).toMatch(/if \(!managesTeam && !isAdmin\) \{\s*return ApiErrors\.forbidden\(/)
    expect(get).not.toContain('isMember')
    // Refused before the list is read.
    expect(get.indexOf('if (!managesTeam && !isAdmin)')).toBeLessThan(get.indexOf("select('*, user:users!user_id"))
  })

  it('the dashboard only asks for the list in those two roles', () => {
    const page = read('app/institution/dashboard/page.tsx')
    expect(page).toContain(
      "if (membership.role !== 'institution_admin' && membership.role !== 'program_manager') return"
    )
  })

  it('inviting someone does not change their account', () => {
    expect(post).not.toMatch(/\.from\('users'\)\s*\.update\(/)
    expect(post).not.toContain("role: 'instructor'")
    // Taking up the place is what promotes them, in the database and in the same
    // step, so that it can be undone with the place. No route does it by itself.
    expect(read('supabase/migrations/20270101_role_access.sql')).toContain("teaches := new.role::text = 'instructor' and new.status::text = 'active'")
    for (const path of ['accept', 'register']) {
      expect(read(`app/api/join/team/[token]/${path}/route.ts`)).not.toContain("role: 'instructor'")
    }
  })

  it("a cohort member who is not staff does not get classmates' rows, names or email addresses", () => {
    const cohort = read('app/api/cohorts/[id]/route.ts')
    expect(cohort).toContain('.filter((m) => runsIt || m.user_id === user.id)')
    expect(cohort).toContain("const runsIt = staffMay(membership?.role, 'runCohorts')")
    // `membership` is the caller's active staff membership of the institution.
    expect(cohort).toMatch(/const \{ data: membership \} = await supabaseAdmin\s*\.from\('institution_members'\)/)
  })

  it("an institution's contact details are for its creator and platform admins, in both routes", () => {
    const fields = read('lib/institutions/private-fields.ts')
    for (const field of ['contact_email', 'contact_phone', 'address', 'review_notes', 'creator']) {
      expect(fields).toContain(`'${field}'`)
    }
    for (const path of ['app/api/institutions/route.ts', 'app/api/institutions/[id]/route.ts']) {
      expect(read(path), path).toContain(
        'for (const field of INSTITUTION_PRIVATE_FIELDS) delete publicProfile[field]'
      )
    }
    const one = read('app/api/institutions/[id]/route.ts')
    expect(one.indexOf('if (isCreator || isPlatformAdmin) return apiSuccess(institution)')).toBeLessThan(
      one.indexOf('for (const field of INSTITUTION_PRIVATE_FIELDS)')
    )
  })

  it('a pending membership can no longer be rewritten by the invited person', () => {
    expect(migration).toContain(
      'drop policy if exists "Users can accept own invitations" on public.institution_members;'
    )
    // Accepting goes through the server.
    expect(read('app/api/join/team/[token]/accept/route.ts')).toContain("from '@/lib/supabase-admin'")
  })
})

describe('an institution that has not been approved', () => {
  it('cannot create team invites', () => {
    const route = read('app/api/institutions/[id]/invites/route.ts')
    const post = route.slice(route.indexOf('export async function POST'))
    expect(post).toMatch(/if \(institution\.status !== 'approved'\) \{\s*return ApiErrors\.forbidden\(/)
    expect(post.indexOf("institution.status !== 'approved'")).toBeLessThan(post.indexOf(".from('institution_invites')"))
  })

  it('its invites cannot be previewed, accepted or used to register', () => {
    for (const path of [
      'app/api/join/team/[token]/accept/route.ts',
      'app/api/join/team/[token]/register/route.ts',
    ]) {
      const route = read(path)
      expect(route, path).toContain("institution:institutions(name, status)")
      const check = route.indexOf("if (invitingInstitution?.status !== 'approved')")
      expect(check, path).toBeGreaterThan(-1)
      // Before any membership or account is written.
      expect(check, path).toBeLessThan(route.indexOf(".from('institution_members')"))
      if (path.includes('register')) expect(check).toBeLessThan(route.indexOf('auth.admin.createUser'))
    }
    expect(read('app/api/join/team/[token]/preview/route.ts')).toMatch(
      /if \(institution\?\.status !== 'approved'\) \{\s*return NextResponse\.json\(\{ error: 'invalid' \}, \{ status: 404 \}\)/
    )
  })

  it('cannot be approved by its own admin, or created already approved', () => {
    const fn = migration.slice(
      migration.indexOf('create or replace function public.institutions_keep_review_fields'),
      migration.indexOf('-- 8. Which courses a program may take on')
    )
    // Only requests made with a person's token (or none) are checked.
    expect(fn).toContain("if current_user not in ('authenticated', 'anon') then")
    expect(fn).toMatch(/if tg_op = 'INSERT' then\s+if new\.status::text <> 'pending'/)
    expect(fn).toMatch(/or new\.review_notes is not null\s+or new\.rejection_reason is not null then/)
    for (const field of ['status', 'verified_at', 'reviewed_by', 'review_notes', 'rejection_reason', 'created_by']) {
      expect(fn, field).toContain(`new.${field} is distinct from old.${field}`)
    }
    expect(fn).toMatch(
      /create trigger institutions_keep_review_fields\s+before insert or update on public\.institutions\s+for each row/
    )
    // Approval and settings both go through server routes.
    expect(read('app/api/admin/institutions/[id]/approve/route.ts')).toContain("from '@/lib/supabase-admin'")
    expect(read('app/api/institutions/[id]/route.ts')).toContain("from '@/lib/supabase-admin'")
  })

  it('the sign-up page agrees with the database about its invites', () => {
    const gating = read('lib/auth-gating.ts')
    expect(gating).toContain("if (row.cohort.program.institution.status !== 'approved') {")
    expect(gating).toContain("if (row.institution.status !== 'approved') {")
  })

  it('its instructor membership does not count for authoring courses', () => {
    const fn = migration.slice(
      migration.indexOf('create or replace function public.can_author_courses'),
      migration.indexOf('CREATE OR REPLACE FUNCTION public.enforce_signup_gate')
    )
    expect(fn).toMatch(/join public\.institutions i on i\.id = m\.institution_id/)
    expect(fn).toContain("and i.status::text = 'approved'")
    // Instructor accounts and super admins are unchanged.
    expect(fn).toContain("(u.role = 'instructor'::public.user_role or u.is_super_admin is true)")
  })

  it('its invite links do not open sign-up', () => {
    const gate = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION public.enforce_signup_gate'))
    expect(gate).toMatch(
      /from cohort_invites ci\s+join cohorts co on co\.id = ci\.cohort_id\s+join programs p on p\.id = co\.program_id\s+join institutions i on i\.id = p\.institution_id/
    )
    expect(gate).toMatch(/from institution_invites ii\s+join institutions i on i\.id = ii\.institution_id/)
    expect(gate.match(/and i\.status::text = 'approved'/g)).toHaveLength(2)
    // Everything the gate did before is still there.
    expect(gate).toContain("if new.raw_app_meta_data->>'provisioned_by' = 'server' then")
    expect(gate).toContain("jsonb_build_object('role', 'learner')")
    expect(gate).toContain("raise exception 'Sign up is by invite only'")
  })
})

describe('adding a course to a program', () => {
  const rule = migration.slice(
    migration.indexOf('create or replace function public.can_sponsor_course'),
    migration.indexOf('revoke all on function public.can_sponsor_course')
  )

  it("takes the institution's own courses, published public ones, or the adder's own", () => {
    expect(rule).toMatch(/security definer\s+set search_path to ''/)
    expect(rule).toContain('c.institution_id = p.institution_id')
    expect(rule).toMatch(/c\.institution_id is null\s+and c\.status::text = 'published'/)
    // A paid course only for an institution that has been approved.
    expect(rule).toMatch(
      /coalesce\(c\.is_free, false\)\s+or coalesce\(c\.price, 0\) = 0\s+or i\.status::text = 'approved'/
    )
    expect(rule).toContain('join public.institutions i on i.id = p.institution_id')
    expect(rule).toContain('or c.instructor_id = p_user')
    expect(rule).toContain('u.is_super_admin is true')
  })

  it('is checked for writes through the data API, and leaves reordering alone', () => {
    const trigger = migration.slice(migration.indexOf('create or replace function public.program_courses_check_sponsorship'))
    expect(trigger).toContain("if current_user not in ('authenticated', 'anon') then")
    expect(trigger).toMatch(
      /if tg_op = 'UPDATE'\s+and new\.course_id is not distinct from old\.course_id\s+and new\.program_id is not distinct from old\.program_id then\s+return new;/
    )
    expect(trigger).toContain('if not public.can_sponsor_course(new.program_id, new.course_id, (select auth.uid())) then')
    expect(trigger).toMatch(
      /create trigger program_courses_check_sponsorship\s+before insert or update on public\.program_courses/
    )
  })

  it('a cohort cannot be moved to another program through the data API', () => {
    const fn = migration.slice(migration.indexOf('create or replace function public.cohorts_keep_program'))
    expect(fn).toMatch(
      /if current_user in \('authenticated', 'anon'\)\s+and new\.program_id is distinct from old\.program_id then\s+raise exception/
    )
    expect(fn).toMatch(/create trigger cohorts_keep_program\s+before update on public\.cohorts/)
    // The cohort edit screen saves through a server route.
    expect(read('app/api/cohorts/[id]/route.ts')).toContain("from '@/lib/supabase-admin'")
  })

  it('the server route applies the same rule before it writes', () => {
    const route = read('app/api/programs/[id]/courses/route.ts')
    expect(route).toContain("const ownCourse = course.institution_id === program.institution_id")
    expect(route).toContain('const freeCourse = course.is_free === true || !course.price')
    expect(route).toMatch(
      /const openCourse =\s*!course\.institution_id &&\s*course\.status === 'published' &&\s*\(freeCourse \|\| owner\?\.status === 'approved'\)/
    )
    expect(route).toContain('if (!ownCourse && !openCourse && course.instructor_id !== user.id) {')
    expect(route).toMatch(/if \(!profile\?\.is_super_admin\) \{\s*return ApiErrors\.forbidden\(/)
    expect(route.indexOf('if (!ownCourse && !openCourse')).toBeLessThan(route.indexOf('.insert({'))
    // The other attach route only ever takes the institution's own courses.
    expect(read('app/api/institutions/[id]/courses/route.ts')).toContain(
      "from('courses').select('id').eq('id', course_id).eq('institution_id', institutionId)"
    )
  })
})

describe('joining a cohort from its landing page', () => {
  const route = read('app/api/cohorts/join-by-slug/route.ts')

  it('a cohort that reviews applications gets an application, not a member', () => {
    expect(route).toContain("const needsApproval = cohort.enrollment_mode === 'approval_required'")
    const apply = route.indexOf("status: 'pending_approval',\n        applied_at")
    const admit = route.lastIndexOf("status: 'active',")
    expect(apply).toBeGreaterThan(-1)
    expect(apply).toBeLessThan(admit)
    expect(route).toMatch(/if \(needsApproval\) \{\s*const \{ error: applyError \}/)
  })

  it('does not admit someone whose application is pending, or reset a finished member', () => {
    expect(route).toMatch(
      /if \(existing\.status === 'active' \|\| existing\.status === 'completed'\) \{\s*return NextResponse\.json\(\{ joined: true, already_member: true \}\)/
    )
    // Kept waiting only while the cohort still reviews applications; if staff
    // open it, the link admits them as it did before.
    expect(route).toMatch(
      /if \(existing\.status === 'pending_approval' && needsApproval\) \{\s*return NextResponse\.json\(applied\)/
    )
    // Both come before the line that re-activates a returning member.
    expect(route.indexOf("existing.status === 'pending_approval'")).toBeLessThan(
      route.indexOf("// Re-activate invited/withdrawn members")
    )
  })

  it('people waiting for review hold a seat, so the last seat is not promised twice', () => {
    expect(route).toContain(
      ".in('status', needsApproval ? ['active', 'invited', 'pending_approval'] : ['active'])"
    )
    // The same statuses the main join route counts.
    expect(read('app/api/cohorts/[id]/join/route.ts')).toContain(
      ".in('status', ['active', 'invited', 'pending_approval'])"
    )
    // Checked before a new application is written, and before someone who
    // left or was removed applies again.
    expect(route.indexOf('if (await cohortIsFull()) return full')).toBeLessThan(
      route.indexOf('const { error: applyError }')
    )
    expect(route).toMatch(
      /if \(existing\.status !== 'invited' && \(await cohortIsFull\(\)\)\) return full\s+await supabaseAdmin\s+\.from\('cohort_members'\)\s+\.update\(\{ status: 'pending_approval'/
    )
  })

  it('staff can approve or reject the application', () => {
    // cohort_members has four links to users; the embed has to name one, or
    // the approval request is refused by the data API.
    const review = read('app/api/cohorts/[id]/members/[memberId]/route.ts')
    expect(review).not.toContain('user:users(')
    expect(review.match(/user:users!cohort_members_user_id_fkey\(/g)).toHaveLength(4)
  })

  it('the page tells an applicant they applied instead of welcoming them in', () => {
    const page = read('app/c/[cohortSlug]/page.tsx')
    expect(page).toMatch(/if \(payload\.pending\) \{[\s\S]{0,260}return\s*\}\s*setJoined\(true\)/)
  })
})

describe('an emailed team invite', () => {
  it('is accepted only by the account with that email address', () => {
    const accept = read('app/api/join/team/[token]/accept/route.ts')
    const check = accept.indexOf(
      "if (invite.email && (user.email || '').toLowerCase() !== String(invite.email).toLowerCase()) {"
    )
    expect(check).toBeGreaterThan(-1)
    expect(check).toBeLessThan(accept.indexOf(".from('institution_members')"))
    // Registering already refused a different address.
    expect(read('app/api/join/team/[token]/register/route.ts')).toContain(
      "return ApiErrors.badRequest('This invite was sent to a different email address')"
    )
  })
})

describe('course files', () => {
  it('nobody can list the bucket; a person sees only their own uploads', () => {
    expect(migration).toContain('drop policy if exists "Anyone can view course materials" on storage.objects;')
    expect(migration).toMatch(
      /create policy course_materials_select_own on storage\.objects\s+as permissive\s+for select\s+to authenticated\s+using \(bucket_id = 'course-materials' and owner = \(select auth\.uid\(\)\)\);/
    )
  })

  it('learners upload profile pictures only; course folders need author standing', () => {
    expect(migration).toContain('drop policy if exists "Instructors can upload course materials" on storage.objects;')
    const policy = migration.slice(migration.indexOf('create policy course_materials_insert_scoped'))
    expect(policy).toMatch(/for insert\s+to authenticated/)
    expect(policy).toContain("(storage.foldername(name))[1] = 'avatars'")
    expect(policy).toContain("lower(storage.extension(name)) in ('jpg', 'jpeg', 'png', 'gif', 'webp')")
    expect(policy).toContain(
      "(storage.foldername(name))[1] in ('course-covers', 'lesson-images', 'pdfs', 'presentations')"
    )
    expect(policy).toContain('public.can_author_courses((select auth.uid()))')
  })

  it('a stored file cannot be renamed or moved into another folder', () => {
    expect(migration).toContain('drop policy if exists "Instructors can update their materials" on storage.objects;')
    // The app only uploads new files: no upsert, move or update on the bucket.
    for (const path of ['components/upload/file-uploader.tsx', 'lib/lesson-images.ts']) {
      const code = read(path)
      expect(code, path).not.toMatch(/upsert:\s*true|\.move\(|\.update\(|\.remove\(/)
    }
  })

  it('every folder the app uploads to is covered by the upload rule', () => {
    const folders = new Set<string>()
    for (const path of [
      'app/profile/page.tsx',
      'app/instructor/courses/create/page.tsx',
      'app/instructor/courses/[slug]/page.tsx',
    ]) {
      for (const match of read(path).matchAll(/folder="([^"]+)"/g)) folders.add(match[1])
    }
    expect(read('lib/lesson-images.ts')).toContain('const filePath = `lesson-images/${fileName}`')
    folders.add('lesson-images')
    expect([...folders].sort()).toEqual(['avatars', 'course-covers', 'lesson-images', 'pdfs', 'presentations'])
    for (const folder of folders) expect(migration).toContain(`'${folder}'`)
  })

  it('uploaded files get names that cannot be guessed', () => {
    const uploader = read('components/upload/file-uploader.tsx')
    expect(uploader).toContain('const uniqueFileName = `${unguessableName()}.${fileExt}`')
    expect(uploader).not.toContain('Math.random')
    const images = read('lib/lesson-images.ts')
    expect(images).toContain('const fileName = `${unguessableName()}.${ext}`')
    expect(images).not.toContain('Math.random')

    const names = new Set(Array.from({ length: 200 }, () => unguessableName()))
    expect(names.size).toBe(200)
    for (const name of names) expect(name).toMatch(/^[0-9a-f-]{32,36}$/)
  })

  it('still names files on a phone without randomUUID', () => {
    const original = crypto.randomUUID
    // @ts-expect-error simulating an older browser
    crypto.randomUUID = undefined
    try {
      const name = unguessableName()
      expect(name).toMatch(/^[0-9a-f]{32}$/)
      expect(unguessableName()).not.toBe(name)
    } finally {
      crypto.randomUUID = original
    }
  })
})

describe('lesson material around the lesson', () => {
  it('cached AI summaries are no longer readable straight from the database', () => {
    expect(migration).toContain('drop policy if exists lesson_artifacts_read on public.lesson_ai_artifacts;')
    expect(migration).not.toMatch(/create policy \w+ on public\.lesson_ai_artifacts/)
  })

  it('only server routes read the summary cache', () => {
    const readers = [
      'app/api/ai/summary/route.ts',
      'app/api/ai/invalidate-lesson/route.ts',
    ]
    for (const path of readers) expect(read(path), path).toContain("from '@/lib/supabase-admin'")
    for (const path of [
      'components/ai/lesson-summary.tsx',
      'components/ai/lesson-qa.tsx',
      'components/chat/sabibot.tsx',
      'app/courses/[slug]/lessons/[lessonSlug]/page.tsx',
    ]) {
      expect(read(path), path).not.toContain('lesson_ai_artifacts')
    }
  })

  it('answered questions are for the people in the course', () => {
    const policy = migration.slice(
      migration.indexOf('create policy lesson_questions_select on public.lesson_questions'),
      migration.indexOf('-- 5. A free institution course')
    )
    expect(policy).toMatch(/for select\s+to authenticated/)
    // Always your own.
    expect(policy).toContain('user_id = (select auth.uid())')
    // Other people's only once answered, and only inside the course.
    expect(policy).toContain('answered_at is not null')
    expect(policy).toContain('from public.course_enrollments ce')
    expect(policy).toContain('ce.user_id = (select auth.uid())')
    expect(policy).toContain('c.instructor_id = (select auth.uid())')
  })
})

describe('enrolling in a free course', () => {
  const fn = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION public.can_self_enroll'))

  it("an institution's free course is open to that institution's people only", () => {
    const free = fn.slice(0, fn.indexOf('from course_purchases cp'))
    expect(free).toContain('(coalesce(c.is_free, false) or coalesce(c.price, 0) = 0)')
    expect(free).toContain('c.institution_id is null')
    expect(free).toContain('c.instructor_id = (select auth.uid())')
    expect(free).toMatch(/from institution_members im\s+where im\.institution_id = c\.institution_id\s+and im\.user_id = \(select auth\.uid\(\)\)\s+and im\.status = 'active'/)
    expect(free).toMatch(/cm\.status in \('active', 'completed'\)\s+and pc\.course_id = c\.id/)
  })

  it('purchases and cohort enrolment are exactly as before', () => {
    const before = rollback.slice(rollback.indexOf('CREATE OR REPLACE FUNCTION public.can_self_enroll'))
    // From the purchase branch to the end of the function body.
    const tail = (text: string) => {
      const from = text.indexOf('or exists (\n      select 1 from course_purchases cp')
      return text.slice(from, text.indexOf('$function$', from))
    }
    expect(tail(fn)).toBe(tail(before))
    expect(tail(fn)).toContain("and co.status = 'active'")
  })

  it('the browser still enrols through the rule this function guards', () => {
    expect(read('app/courses/[slug]/page.tsx')).toContain("supabase.from('course_enrollments').insert({")
  })
})

describe('the rollback restores each rule', () => {
  it('puts back what the migration removed and removes what it added', () => {
    expect(rollback).toContain('create policy lessons_select_tenancy on public.lessons')
    expect(rollback).toContain('using (can_read_course(course_id, auth.uid()));')
    expect(rollback).toContain('drop policy if exists lessons_select_can_open on public.lessons;')
    expect(rollback).toContain('drop function if exists public.can_open_lesson(uuid, uuid);')
    expect(rollback).toContain('create policy "Users can accept own invitations" on public.institution_members')
    expect(rollback).toContain('create policy "Anyone can view course materials" on storage.objects')
    expect(rollback).toContain('create policy "Instructors can upload course materials" on storage.objects')
    expect(rollback).toContain('drop policy if exists course_materials_select_own on storage.objects;')
    expect(rollback).toContain('drop policy if exists course_materials_insert_scoped on storage.objects;')
    expect(rollback).toContain('create policy lesson_artifacts_read on public.lesson_ai_artifacts')
    expect(rollback).toContain('using (((user_id = auth.uid()) OR (answered_at IS NOT NULL)));')
    expect(rollback).toContain('CREATE OR REPLACE FUNCTION public.can_self_enroll(p_course uuid)')
    expect(rollback).toContain('create policy "Instructors can update their materials" on storage.objects')
    expect(rollback).toContain('drop function if exists public.is_course_program_locked(uuid, uuid);')
    expect(rollback.indexOf('drop function if exists public.can_open_lesson')).toBeLessThan(
      rollback.indexOf('drop function if exists public.is_course_program_locked')
    )
    // The two guards added on institutions and program courses are removed.
    expect(rollback).toContain('drop trigger if exists institutions_keep_review_fields on public.institutions;')
    expect(rollback).toContain('drop function if exists public.institutions_keep_review_fields();')
    expect(rollback).toContain('drop trigger if exists program_courses_check_sponsorship on public.program_courses;')
    expect(rollback).toContain('drop function if exists public.can_sponsor_course(uuid, uuid, uuid);')
    expect(rollback).toContain('drop trigger if exists cohorts_keep_program on public.cohorts;')
    expect(rollback).toContain('drop function if exists public.cohorts_keep_program();')
    expect(rollback.indexOf('drop function if exists public.program_courses_check_sponsorship')).toBeLessThan(
      rollback.indexOf('drop function if exists public.can_sponsor_course')
    )
    // The previous author rule and sign-up gate, without the approval check.
    const oldRules = rollback.slice(rollback.indexOf('-- 6.'), rollback.indexOf('-- 7.'))
    expect(oldRules).toContain('CREATE OR REPLACE FUNCTION public.can_author_courses(p_user_id uuid)')
    expect(oldRules).toContain('CREATE OR REPLACE FUNCTION public.enforce_signup_gate()')
    expect(oldRules).not.toContain("'approved'")
    expect(oldRules).toContain("jsonb_build_object('role', 'learner')")
    // The function is dropped after the policy that uses it.
    expect(rollback.indexOf('drop policy if exists lessons_select_can_open')).toBeLessThan(
      rollback.indexOf('drop function if exists public.can_open_lesson')
    )
  })
})
