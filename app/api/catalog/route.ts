import { NextRequest, NextResponse } from 'next/server'
import { getRequestUser } from '@/lib/api-auth'
import { catalogueFor, publicCourses } from '@/lib/access/catalogue.server'
import { ApiErrors } from '@/lib/api-response'

/**
 * GET /api/catalog
 *
 * The courses somebody is shown: what their place on Sabitek is about (see
 * lib/access/catalogue.ts). Signed out, the public ones, the same for everybody.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await getRequestUser(request)
    if (!user) {
      return NextResponse.json(
        { courses: await publicCourses() },
        { headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300' } }
      )
    }
    return NextResponse.json(await catalogueFor(user.id), { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('catalog error:', error)
    return ApiErrors.internal('Failed to load catalog')
  }
}
