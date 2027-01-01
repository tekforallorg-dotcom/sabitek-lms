/**
 * Certificate numbers travel in links, QR codes and a PDF set in a plain
 * typeface, so a new one is made of A to Z, 0 to 9 and hyphens only.
 */

/** The first letter or digit of each word of the title, without accents, at most five. */
export function courseAbbreviation(title: string): string {
  const letters = title
    .normalize('NFKD')
    .split(/\s+/)
    .map((word) => word.replace(/[^A-Za-z0-9]/g, '').charAt(0))
    .join('')
    .toUpperCase()
    .slice(0, 5)
  return letters || 'COURSE'
}

export function newCourseCertificateNumber(title: string, now: number = Date.now()): string {
  return `SABITEK-${courseAbbreviation(title)}-${now}`
}

interface InsertError {
  code?: string
  message?: string
  details?: string | null
}

/** True for the one failure a fresh number cures: the number itself is already in use. */
export function isCertificateNumberTaken(error: InsertError | null | undefined): boolean {
  if (!error || error.code !== '23505') return false
  const text = `${error.message ?? ''} ${error.details ?? ''}`
  return text.includes('certificates_certificate_number_key') || text.includes('Key (certificate_number)')
}

/**
 * Inserts a course certificate, giving it a number. The number ends in the
 * millisecond, and titles that differ only by accents share a prefix, so two
 * issued at the same instant can collide; the column is unique. When that
 * happens the insert is tried again with the next millisecond, three times in
 * all. Any other failure, such as a second certificate for the same learner
 * and course, is returned as it is.
 */
export async function insertWithFreshNumber<R extends { error: InsertError | null }>(
  title: string,
  insert: (certificateNumber: string) => PromiseLike<R>,
  now: () => number = Date.now
): Promise<R> {
  let result = await insert(newCourseCertificateNumber(title, now()))
  for (let attempt = 1; attempt < 3 && isCertificateNumberTaken(result.error); attempt++) {
    result = await insert(newCourseCertificateNumber(title, now() + attempt))
  }
  return result
}

/**
 * The certificate's own link, for its owner to share: with the secret that lets
 * whoever has it see the full name (lib/public-certificate.ts). One issued
 * before secrets existed has the number alone.
 */
export function certificatePath(certificate: { certificate_number: string; verify_token?: string | null }): string {
  const path = `/verify/${encodeURIComponent(certificate.certificate_number)}`
  return certificate.verify_token ? `${path}?t=${encodeURIComponent(certificate.verify_token)}` : path
}

/**
 * The certificate number from a page's address. Pages receive the address
 * segment still percent-encoded, so an older number with a letter outside
 * ASCII has to be decoded once before it is looked up or encoded again.
 */
export function certificateNumberFromParam(param: string): string {
  try {
    return decodeURIComponent(param)
  } catch {
    return param
  }
}
