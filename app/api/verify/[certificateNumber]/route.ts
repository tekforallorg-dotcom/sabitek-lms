import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { PUBLIC_CERTIFICATE_COLUMNS, publicCertificate } from '@/lib/public-certificate'

// Light, read-only JSON lookup with no Node-only APIs - safe on the edge.
export const runtime = 'edge'

/**
 * Public certificate verification.
 *
 * Certificates are RLS-protected (owner/instructor/admin reads only),
 * so the public /verify page cannot query them with the anon key.
 * This route looks up a single certificate by its exact number with
 * the service role and returns only the fields shown on the public
 * verification page. Numbers can be guessed, so what the number alone is
 * answered with names nobody; see lib/public-certificate.ts.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ certificateNumber: string }> }
) {
  const { certificateNumber } = await params

  if (!certificateNumber || certificateNumber.length > 100) {
    return NextResponse.json({ error: 'invalid_certificate_number' }, { status: 400 })
  }

  const { data, error } = await supabaseAdmin
    .from('certificates')
    .select(PUBLIC_CERTIFICATE_COLUMNS)
    .eq('certificate_number', certificateNumber)
    .single()

  if (error) {
    if (error.code === 'PGRST116') {
      return NextResponse.json({ error: 'not_found' }, { status: 404 })
    }
    console.error('Certificate verification error:', error)
    return NextResponse.json({ error: 'verification_failed' }, { status: 500 })
  }

  const secret = request.nextUrl.searchParams.get('t')
  return NextResponse.json(
    { data: publicCertificate(data, secret) },
    {
      headers: {
        // The answer without a name is public and rarely changes: let the CDN
        // serve repeat lookups. One with a secret is for whoever asked.
        'Cache-Control': secret ? 'private, no-store' : 'public, s-maxage=300, stale-while-revalidate=3600',
      },
    }
  )
}
