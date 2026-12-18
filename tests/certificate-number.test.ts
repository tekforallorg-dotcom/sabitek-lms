import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { certificateNumberFromParam, courseAbbreviation, newCourseCertificateNumber } from '@/lib/certificate-number'

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8')

describe('certificate numbers', () => {
  it('abbreviates a course title to plain letters and digits', () => {
    expect(courseAbbreviation('Understanding AI for Nigerian Classrooms')).toBe('UAFNC')
    expect(courseAbbreviation('AI Literacy')).toBe('AL')
    // Accents are dropped, symbols are skipped, extra spaces do not matter.
    expect(courseAbbreviation('Ọrọ Àwọn Ọmọ')).toBe('OAO')
    expect(courseAbbreviation('C# & .NET  (Basics)')).toBe('CNB')
    expect(courseAbbreviation('  3D   printing ')).toBe('3P')
    expect(courseAbbreviation('学校')).toBe('COURSE')
    expect(courseAbbreviation('')).toBe('COURSE')
  })

  it('makes numbers that are safe in a link, a QR code and a PDF', () => {
    for (const title of ['AI Literacy', 'Ọrọ Àwọn Ọmọ', 'C# & .NET', '100% Coding / Maths?', '学校']) {
      const number = newCourseCertificateNumber(title, 1760000000000)
      expect(number).toMatch(/^SABITEK-[A-Z0-9]{1,6}-1760000000000$/)
      expect(encodeURIComponent(number)).toBe(number)
    }
  })

  it('reads a number from a page address once, however it arrives', () => {
    expect(certificateNumberFromParam('SABITEK-AI-1760000000000')).toBe('SABITEK-AI-1760000000000')
    // An older number with a letter outside ASCII, still percent-encoded as pages receive it.
    expect(certificateNumberFromParam('SABITEK-%E1%BB%8CA-1760000000000')).toBe('SABITEK-ỌA-1760000000000')
    // Already decoded: unchanged.
    expect(certificateNumberFromParam('SABITEK-ỌA-1760000000000')).toBe('SABITEK-ỌA-1760000000000')
    // Not valid encoding: left alone rather than thrown.
    expect(certificateNumberFromParam('SABITEK-%E1-1')).toBe('SABITEK-%E1-1')
  })

  it('is what the issuing route and the verify pages use', () => {
    expect(source('app/api/certificates/issue/route.ts')).toContain('newCourseCertificateNumber(course.title,')
    const page = source('app/verify/[certificateNumber]/page.tsx')
    expect(page).toContain('certificateNumberFromParam(resolvedParams.certificateNumber)')
    // The number is encoded for the API exactly once, from the decoded value.
    expect(page).toContain('`/api/verify/${encodeURIComponent(certificateNumber)}`')
    expect(page).not.toContain('encodeURIComponent(resolvedParams.certificateNumber)')
    // The page title and the preview image receive the number already decoded, so they must not
    // decode it again: "%2541I" in an address is the number "%41I", not "AI".
    for (const path of ['app/verify/[certificateNumber]/layout.tsx', 'app/verify/[certificateNumber]/opengraph-image.tsx']) {
      expect(source(path)).not.toContain('certificateNumberFromParam')
      expect(source(path)).not.toContain('decodeURIComponent')
    }
    expect(certificateNumberFromParam('SABITEK-%2541I-1')).toBe('SABITEK-%41I-1')
  })

  it('a number already taken is replaced by a fresh one instead of failing', () => {
    const route = source('app/api/certificates/issue/route.ts')
    expect(route).toMatch(/for \(let attempt = 0; attempt < 3; attempt\+\+\)/)
    expect(route).toContain("certError?.code === '23505'")
    expect(route).toContain('newCourseCertificateNumber(course.title, Date.now() + attempt)')
    // Different instants give different numbers for the same title.
    expect(newCourseCertificateNumber('École', 1)).toBe(newCourseCertificateNumber('Ecole', 1))
    expect(newCourseCertificateNumber('École', 1)).not.toBe(newCourseCertificateNumber('Ecole', 2))
  })

  it('the certificate page builds its verify link in one place, encoded', () => {
    const page = source('app/certificates/[id]/page.tsx')
    expect(page).toContain('/verify/${encodeURIComponent(certificate.certificate_number)}')
    expect(page).not.toMatch(/\/verify\/\$\{certificate\??\.certificate_number\}/)
  })
})
