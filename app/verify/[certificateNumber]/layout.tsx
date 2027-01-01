import type { Metadata } from 'next'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { PUBLIC_CERTIFICATE_COLUMNS, publicCertificate } from '@/lib/public-certificate'

/**
 * Share-friendly metadata for public verify links.
 *
 * The title only says "Verified" when the certificate exists and has not been
 * revoked. A link to a made-up or revoked certificate must not preview as
 * verified in a chat app or a search result.
 *
 * Previews are kept by chat apps and seen by people the link was not sent to,
 * so they never have the full name, whatever link was shared.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ certificateNumber: string }>
}): Promise<Metadata> {
  const { certificateNumber } = await params
  let title = 'Certificate verification | Sabitek'
  let description = 'Verify the authenticity of a Sabitek certificate.'

  try {
    const admin = supabaseAdmin
    const { data } = await admin
      .from('certificates')
      .select(PUBLIC_CERTIFICATE_COLUMNS)
      .eq('certificate_number', certificateNumber)
      .single()
    if (data) {
      const certificate = publicCertificate(data, null)
      if (certificate.revoked_at) {
        title = 'Revoked certificate | Sabitek'
        description = 'This Sabitek certificate has been revoked and is no longer valid.'
      } else {
        title = `${certificate.title} certificate | Verified on Sabitek`
        description = `This certificate is authentic. ${certificate.holder} completed ${certificate.title}, issued by ${certificate.issued_by}.`
      }
    }
  } catch {
    // Generic metadata
  }

  // About one person: for whoever has the link, not for search engines.
  return { title, description, robots: { index: false } }
}

export default function VerifyLayout({ children }: { children: React.ReactNode }) {
  return children
}
