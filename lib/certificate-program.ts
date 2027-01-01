interface ProgramCertificate {
  kind?: string | null
  certificate_number: string
  program?: { name: string; institution?: { name: string } | null } | null
}

/**
 * Fills in the program and school on program certificates that came without.
 * A learner may not read a private program themselves, so the browser gets no
 * name for it; what anybody may see of a certificate has both.
 */
export async function fillProgramNames(certificates: ProgramCertificate[]): Promise<void> {
  await Promise.all(
    certificates
      .filter((one) => one.kind === 'program' && !one.program)
      .map(async (one) => {
        try {
          const response = await fetch(`/api/verify/${encodeURIComponent(one.certificate_number)}`)
          if (!response.ok) return
          const { data } = await response.json()
          one.program = { name: data.title, institution: { name: data.issued_by } }
        } catch {
          // The certificate is shown all the same.
        }
      })
  )
}
