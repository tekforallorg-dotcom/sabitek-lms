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
