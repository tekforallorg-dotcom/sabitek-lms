import { unstable_cache } from 'next/cache'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isPlatformAdmin } from '@/lib/route-access'
import { catalogueScope, type CatalogueScope } from './catalogue'

const COURSE_SELECT = '*, instructor:users!courses_instructor_id_fkey(full_name), lessons(id)'

const must = <T>({ data, error }: { data: T; error: { message: string } | null }): NonNullable<T> => {
  if (error || data === null || data === undefined) throw new Error(error?.message ?? 'No answer')
  return data
}

const published = () => supabaseAdmin.from('courses').select(COURSE_SELECT).eq('status', 'published')

/** The same for everybody, so it is kept for a minute across all of them. A failed read is not kept. */
export const publicCourses = unstable_cache(async () => must(await published().is('institution_id', null)), ['public-catalog'], {
  revalidate: 60,
  tags: ['public-catalog'],
})
export type CatalogueCourse = Awaited<ReturnType<typeof publicCourses>>[number]

/** The published courses this person is shown, newest first, and what to say when there are none. */
export async function catalogueFor(userId: string): Promise<{ courses: CatalogueCourse[]; empty: CatalogueScope['empty'] }> {
  const [account, staff, places] = await Promise.all([
    supabaseAdmin.from('users').select('role, is_super_admin, status, created_at').eq('id', userId).maybeSingle(),
    supabaseAdmin.from('institution_members').select('role, institution_id').eq('user_id', userId).eq('status', 'active').then(must),
    supabaseAdmin
      .from('cohort_members')
      .select('cohorts!inner(program_id)')
      .eq('user_id', userId)
      .in('status', ['active', 'completed'])
      .then(must),
  ])
  if (account.error) throw new Error(account.error.message)
  const scope = catalogueScope({
    isAdmin: isPlatformAdmin(account.data),
    role: account.data?.role ?? null,
    createdAt: account.data?.created_at ?? null,
    staff: staff.map((one) => ({ role: one.role, institutionId: one.institution_id })),
    cohorts: places.length,
  })
  const newestFirst = (courses: CatalogueCourse[]) =>
    [...new Map(courses.map((course) => [course.id, course])).values()].sort((a, b) =>
      (b.created_at ?? '').localeCompare(a.created_at ?? '')
    )

  if (scope.everything) return { courses: newestFirst(must(await published())), empty: scope.empty }

  const programIds = [...new Set(places.map((place) => place.cohorts.program_id))]
  const [own, joined, ofCohorts, ofPrograms, ofSchools, open] = await Promise.all([
    published().eq('instructor_id', userId).then(must),
    supabaseAdmin.from('course_enrollments').select('course_id').eq('user_id', userId).then(must),
    programIds.length ? supabaseAdmin.from('program_courses').select('course_id').in('program_id', programIds).then(must) : [],
    scope.programsOf.length
      ? supabaseAdmin
          .from('program_courses')
          .select('course_id, programs!inner(institution_id)')
          .in('programs.institution_id', scope.programsOf)
          .then(must)
      : [],
    scope.schools.length ? published().in('institution_id', scope.schools).then(must) : [],
    scope.public ? publicCourses() : [],
  ])
  const ids = [...new Set([...ofCohorts, ...ofPrograms].map((row) => row.course_id))]
  // A school's course that was joined is offered through its cohort only: after leaving it, it is not.
  const joinedIds = [...new Set(joined.map((row) => row.course_id))].filter((id) => !ids.includes(id))
  const [named, kept] = await Promise.all([
    ids.length ? published().in('id', ids).then(must) : [],
    joinedIds.length ? published().in('id', joinedIds).is('institution_id', null).then(must) : [],
  ])
  return { courses: newestFirst([...own, ...named, ...kept, ...ofSchools, ...open]), empty: scope.empty }
}
