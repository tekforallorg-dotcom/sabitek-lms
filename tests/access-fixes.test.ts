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
}))

vi.mock('@/lib/supabase-admin', () => {
  const progressQuery = {
    select: () => progressQuery,
    eq: () => progressQuery,
    not: () => progressQuery,
    limit: () => Promise.resolve(db.completed),
  }
  return {
    supabaseAdmin: {
      rpc: (name: string, args: Record<string, string>) => {
        db.rpcCalls.push({ name, args })
        return Promise.resolve(db.unlocked)
      },
      from: () => progressQuery,
    },
  }
})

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
  })

  it('asks the same database rule that decides whether a lesson may be completed', async () => {
    await isLessonLocked('user-1', 'lesson-1')
    expect(db.rpcCalls).toEqual([
      { name: 'is_lesson_unlocked', args: { p_lesson_id: 'lesson-1', p_user: 'user-1' } },
    ])
  })

  it('an unlocked lesson is open', async () => {
    expect(await isLessonLocked('user-1', 'lesson-1')).toBe(false)
  })

  it('a lesson with unfinished lessons before it is locked', async () => {
    db.unlocked = { data: false, error: null }
    expect(await isLessonLocked('user-1', 'lesson-1')).toBe(true)
  })

  it('a completed lesson stays open for review even if an earlier lesson was added later', async () => {
    db.unlocked = { data: false, error: null }
    db.completed = { data: [{ lesson_id: 'lesson-1' }], error: null }
    expect(await isLessonLocked('user-1', 'lesson-1')).toBe(false)
  })

  it('a database failure is an error, never "locked" and never "open"', async () => {
    db.unlocked = { data: null, error: { message: 'timeout' } }
    await expect(isLessonLocked('user-1', 'lesson-1')).rejects.toThrow(/timeout/)

    db.unlocked = { data: false, error: null }
    db.completed = { data: null, error: { message: 'timeout' } }
    await expect(isLessonLocked('user-1', 'lesson-1')).rejects.toThrow(/timeout/)
  })

  it('the lesson loader removes the body and the quiz of a locked lesson', () => {
    const route = read('app/api/learner/lesson-data/route.ts')
    // Worked out with the same function the lesson page uses.
    expect(route).toContain("import { buildLessonSequence, computeLockMap } from '@/lib/lesson-gating'")
    expect(route).toMatch(
      /const lessonLocked =\s*!isInstructor && \(programLock\.locked \|\| !!lockMap\.get\(currentLesson\.id\)\?\.locked\)/
    )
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
      /if \(await isLessonLocked\(userId, lessonId\)\) \{\s*return NextResponse\.json\(\{ error: LESSON_LOCKED_MESSAGE \}, \{ status: 403 \}\)/
    )
    // Refused before the quiz row (with its answers) is even read.
    expect(grade.indexOf('await isLessonLocked(userId, lessonId)')).toBeLessThan(grade.indexOf(".from('quizzes')"))

    const forLesson = read('app/api/quizzes/for-lesson/route.ts')
    expect(forLesson).toContain('const locked = quiz ? await isLessonLocked(userData.user.id, lessonId) : false')
    expect(forLesson).toContain('quiz: locked ? null : quiz')
  })

  it('the AI helpers only work on a lesson the person is enrolled in and has reached', () => {
    for (const path of ['app/api/ai/summary/route.ts', 'app/api/ai/qa/route.ts']) {
      const route = read(path)
      const access = route.indexOf('canAccessCourseContent(auth.user.id, lesson.course_id)')
      const enrolled = route.indexOf('canDoCourseWork(auth.user.id, lesson.course_id)')
      const locked = route.indexOf('isLessonLocked(auth.user.id, lessonId)')
      const quota = route.indexOf('checkAIQuota(')
      expect(access, path).toBeGreaterThan(-1)
      expect(enrolled, path).toBeGreaterThan(access)
      expect(locked, path).toBeGreaterThan(enrolled)
      // Refused before any quota is spent or any text is generated.
      expect(quota, path).toBeGreaterThan(locked)
    }
    const bot = read('app/api/sabibot/route.ts')
    expect(bot).toMatch(
      /\(await canAccessCourseContent\(userContext\.userId, lesson\.course_id\)\) &&\s*\(await canDoCourseWork\(userContext\.userId, lesson\.course_id\)\) &&\s*!\(await isLessonLocked\(userContext\.userId, lesson\.id\)\)/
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
    // Not callable by signed-out visitors.
    expect(migration).toContain(
      'grant execute on function public.can_open_lesson(uuid, uuid) to authenticated, service_role;'
    )
  })

  it('learner pages do not read lessons through the narrowed rule', () => {
    // The course page, lesson page and catalogue are loaded by server routes
    // with the service role, so narrowing the rule does not empty them.
    for (const path of [
      'app/api/learner/lesson-data/route.ts',
      'app/api/learner/course-data/route.ts',
      'app/api/learner/resume/route.ts',
      'app/api/catalog/route.ts',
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
    expect(get).toMatch(/if \(!managesTeam && !isPlatformAdmin\) \{\s*return ApiErrors\.forbidden\(/)
    expect(get).not.toContain('isMember')
    // Refused before the list is read.
    expect(get.indexOf('if (!managesTeam && !isPlatformAdmin)')).toBeLessThan(get.indexOf("select('*, user:users!user_id"))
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
    // Accepting the invite is what promotes them.
    const accept = read('app/api/join/team/[token]/accept/route.ts')
    expect(accept).toMatch(/if \(invite\.role === 'instructor'\) \{\s*await supabaseAdmin\s*\.from\('users'\)\s*\.update\(\{ role: 'instructor' \}\)/)
  })

  it('a pending membership can no longer be rewritten by the invited person', () => {
    expect(migration).toContain(
      'drop policy if exists "Users can accept own invitations" on public.institution_members;'
    )
    // Accepting goes through the server.
    expect(read('app/api/join/team/[token]/accept/route.ts')).toContain("from '@/lib/supabase-admin'")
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
    // The function is dropped after the policy that uses it.
    expect(rollback.indexOf('drop policy if exists lessons_select_can_open')).toBeLessThan(
      rollback.indexOf('drop function if exists public.can_open_lesson')
    )
  })
})
