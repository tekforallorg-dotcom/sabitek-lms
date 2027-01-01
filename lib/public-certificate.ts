/**
 * What anybody may see of a certificate.
 *
 * Its number is printed on it and can be guessed: the course's first letters and
 * a time. So the number alone confirms the certificate and says no more about
 * the pupil than their initials. The certificate's own link and QR code carry a
 * secret as well, which only its owner can have passed on, and that shows the
 * name. The grade is never shown to the public.
 */
export interface PublicCertificate {
  certificate_number: string
  kind: 'course' | 'program'
  title: string
  issued_at: string
  revoked_at: string | null
  /** The school that gave it, or Sabitek. */
  issued_by: string
  /** The full name with the secret, initials without. */
  holder: string
  /** True when `holder` is the full name. */
  named: boolean
  /** Who taught it when it was earned. Only with the secret. */
  instructor: string | null
}

/** Everything the two functions below need. `*`, so it also works before the newer columns exist. */
export const PUBLIC_CERTIFICATE_COLUMNS = `
  *,
  user:users!certificates_user_id_fkey(full_name),
  course:courses(title, institution:institutions(name), instructor:users!courses_instructor_id_fkey(full_name)),
  program:programs(name, institution:institutions(name))
`

/** "Ada Obi" becomes "A. O." */
export function initialsOf(name: string | null | undefined): string {
  const letters = (name ?? '')
    .split(/[\s-]+/)
    .map((word) => word.match(/\p{L}/u)?.[0])
    .filter((letter): letter is string => !!letter)
  return letters.map((letter) => `${letter.toLocaleUpperCase('en')}.`).join(' ')
}

const one = <T,>(value: T | T[] | null | undefined): T | null => (Array.isArray(value) ? value[0] : value) ?? null

type School = { name?: string | null }
export interface CertificateRow {
  certificate_number: string
  kind?: string | null
  issued_at: string
  revoked_at?: string | null
  verify_token?: string | null
  instructor_name?: string | null
  user?: unknown
  course?: unknown
  program?: unknown
}

export function publicCertificate(row: CertificateRow, secret: string | null): PublicCertificate {
  const course = one(row.course as { title?: string; institution?: School | School[]; instructor?: { full_name?: string | null } } | null)
  const program = one(row.program as { name?: string; institution?: School | School[] } | null)
  const name = one(row.user as { full_name?: string | null } | null)?.full_name?.trim() ?? ''
  const isProgram = row.kind === 'program'
  const named = !!name && !!secret && !!row.verify_token && secret.toLowerCase() === row.verify_token.toLowerCase()
  return {
    certificate_number: row.certificate_number,
    kind: isProgram ? 'program' : 'course',
    title: (isProgram ? program?.name : course?.title) || (isProgram ? 'Program' : 'Course'),
    issued_at: row.issued_at,
    revoked_at: row.revoked_at ?? null,
    issued_by: one((isProgram ? program : course)?.institution)?.name || 'Sabitek',
    holder: named ? name : initialsOf(name) || 'A Sabitek learner',
    named,
    instructor: named && !isProgram ? row.instructor_name || one(course?.instructor)?.full_name || null : null,
  }
}
