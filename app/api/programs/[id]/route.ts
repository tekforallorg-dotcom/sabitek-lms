import { NextRequest } from 'next/server'
import { extractBearerToken } from '@/lib/validations'
import { apiSuccess, ApiErrors } from '@/lib/api-response'
import { updateProgramSchema } from '@/lib/validations/program'
import { ZodError } from 'zod'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isSchoolOpen, classesOfFacilitator } from '@/lib/permissions.server'
import { staffMay } from '@/lib/permissions'


/** Who may change a program. The page shows its edit button by the same rule. */
const canManageProgram = (role: string | undefined) => staffMay(role, 'managePrograms')

interface RouteParams {
  params: Promise<{ id: string }>
}

/**
 * GET /api/programs/[id]
 * Get a single program with details
 * 
 * Fetches relations separately to avoid nested join failures
 * when related tables (program_courses, cohorts) have schema mismatches.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params

    console.log('=== PROGRAM GET ===', id)

    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      console.log('No auth token')
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      console.log('Auth failed:', authError?.message)
      return ApiErrors.unauthorized()
    }

    // Step 1: Fetch program with institution only (safe join)
    const { data: program, error } = await supabaseAdmin
      .from('programs')
      .select(`
        *,
        institution:institutions(id, name, slug, logo_url)
      `)
      .eq('id', id)
      .maybeSingle()

    // Not being able to look is not the same as there being no such program.
    if (error) {
      console.error('Program fetch error:', error.message, error.code)
      return ApiErrors.internal('Failed to load the program')
    }

    if (!program) {
      console.log('Program is null')
      return ApiErrors.notFound('Program not found')
    }

    console.log('Program found:', program.name)

    // Step 2: Verify user has access
    const { data: membership, error: membershipError } = await supabaseAdmin
      .from('institution_members')
      .select('role')
      .eq('institution_id', program.institution_id)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .maybeSingle()
    if (membershipError) throw new Error(membershipError.message)

    console.log('Membership:', membership?.role || 'none')

    // Check if program is public or user is a member
    if (!staffMay(membership?.role, 'seePrograms') && program.visibility !== 'public') {
      console.log('Access denied: no membership and visibility =', program.visibility)
      return ApiErrors.forbidden('Not authorized to view this program')
    }

    // Step 3: Fetch cohorts separately (avoids join failures)
    const { data: everyCohort, error: cohortsError } = await supabaseAdmin
      .from('cohorts')
      .select(`
        id,
        name,
        slug,
        status,
        enrollment_mode,
        seat_limit,
        start_date,
        end_date
      `)
      .eq('program_id', id)
      .order('created_at', { ascending: false })
    // A facilitator sees the classes they run; who is not on the team, none.
    const own = membership?.role === 'facilitator' ? await classesOfFacilitator(user.id) : []
    const cohorts = (everyCohort ?? []).filter((one) => staffMay(membership?.role, 'manageCohorts') || own.includes(one.id))

    if (cohortsError) throw new Error(cohortsError.message)

    // Step 4: The courses, each with its title, so nobody is asked about "Course 1"
    const { data: rows, error: coursesError } = await supabaseAdmin
      .from('program_courses')
      .select('id, position, is_required, course_id')
      .eq('program_id', id)
      .order('position', { ascending: true })
    if (coursesError) throw new Error(coursesError.message)

    const { data: courses, error: titlesError } = rows.length
      ? await supabaseAdmin
          .from('courses')
          .select('id, title, slug, cover_image_url, status, is_free, price')
          .in('id', rows.map((row) => row.course_id))
      : { data: [], error: null }
    if (titlesError) throw new Error(titlesError.message)
    // A course still being written is for those who choose the courses, as in ./courses.
    const shown = (courses || []).filter((course) => canManageProgram(membership?.role) || course.status === 'published')
    const programCourses = rows.map((row) => ({
      ...row,
      course: shown.find((course) => course.id === row.course_id) ?? null,
    }))

    console.log('=== PROGRAM GET SUCCESS ===')

    return apiSuccess({
      ...program,
      cohorts,
      program_courses: programCourses,
      cohort_count: cohorts.length,
      can_manage: canManageProgram(membership?.role),
    })

  } catch (error) {
    console.error('Program GET error:', error)
    return ApiErrors.internal()
  }
}

/**
 * PATCH /api/programs/[id]
 * Update a program
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params

    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      return ApiErrors.unauthorized()
    }

    // Fetch existing program
    const { data: existingProgram, error: fetchError } = await supabaseAdmin
      .from('programs')
      .select('*')
      .eq('id', id)
      .single()

    if (fetchError || !existingProgram) {
      return ApiErrors.notFound('Program not found')
    }

    // Verify user can manage this program
    const { data: membership } = await supabaseAdmin
      .from('institution_members')
      .select('role')
      .eq('institution_id', existingProgram.institution_id)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .single()

    if (!canManageProgram(membership?.role)) {
      return ApiErrors.forbidden('Not authorized to update this program')
    }
    if (!(await isSchoolOpen(existingProgram.institution_id))) {
      return ApiErrors.forbidden('Your school is still waiting for approval. This opens once it is approved.')
    }

    const body = await request.json()
    const validatedData = updateProgramSchema.parse(body)

    // Update program
    const { data: program, error } = await supabaseAdmin
      .from('programs')
      .update({
        ...validatedData,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select(`
        *,
        institution:institutions(id, name, slug, logo_url)
      `)
      .single()

    if (error) {
      console.error('Error updating program:', error)
      return ApiErrors.internal('Failed to update program')
    }

    // Audit log
    try {
      await supabaseAdmin.from('audit_logs').insert({
        actor_user_id: user.id,
        action: 'program.updated',
        entity_type: 'program',
        entity_id: program.id,
        before: existingProgram,
        after: program,
      })
    } catch (auditErr) {
      console.log('Audit log insert failed (non-fatal):', auditErr)
    }

    return apiSuccess(program)

  } catch (error) {
    if (error instanceof ZodError) {
      return ApiErrors.badRequest('Invalid input: ' + error.errors.map(e => e.message).join(', '))
    }
    console.error('Program PATCH error:', error)
    return ApiErrors.internal()
  }
}

/**
 * DELETE /api/programs/[id]
 * Delete a program (soft delete by setting status to archived)
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params

    const token = extractBearerToken(request.headers.get('authorization'))
    if (!token) {
      return ApiErrors.unauthorized()
    }

    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !user) {
      return ApiErrors.unauthorized()
    }

    // Fetch existing program
    const { data: existingProgram, error: fetchError } = await supabaseAdmin
      .from('programs')
      .select('*')
      .eq('id', id)
      .single()

    if (fetchError || !existingProgram) {
      return ApiErrors.notFound('Program not found')
    }

    // Verify user is institution admin
    const { data: membership } = await supabaseAdmin
      .from('institution_members')
      .select('role')
      .eq('institution_id', existingProgram.institution_id)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .single()

    if (!staffMay(membership?.role, 'deletePrograms')) {
      return ApiErrors.forbidden('Only institution admins can delete programs')
    }

    // Soft delete by archiving
    const { error } = await supabaseAdmin
      .from('programs')
      .update({
        status: 'archived',
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)

    if (error) {
      console.error('Error deleting program:', error)
      return ApiErrors.internal('Failed to delete program')
    }

    // Audit log
    try {
      await supabaseAdmin.from('audit_logs').insert({
        actor_user_id: user.id,
        action: 'program.archived',
        entity_type: 'program',
        entity_id: id,
        before: existingProgram,
      })
    } catch (auditErr) {
      console.log('Audit log insert failed (non-fatal):', auditErr)
    }

    return apiSuccess({ message: 'Program archived successfully' })

  } catch (error) {
    console.error('Program DELETE error:', error)
    return ApiErrors.internal()
  }
}