import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  certificateNumberFromParam,
  certificatePath,
  courseAbbreviation,
  insertWithFreshNumber,
  isCertificateNumberTaken,
  newCourseCertificateNumber,
} from '@/lib/certificate-number'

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
    expect(source('app/api/certificates/issue/route.ts')).toContain('insertWithFreshNumber(course.title,')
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

  describe('issuing', () => {
    const taken = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "certificates_certificate_number_key"',
      details: 'Key (certificate_number)=(SABITEK-AL-1) already exists.',
    }
    const alreadyHasOne = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "certificates_user_id_course_id_key"',
      details: 'Key (user_id, course_id)=(a, b) already exists.',
    }
    const other = { code: '23503', message: 'insert or update violates foreign key constraint' }

    /** Runs the helper against a list of answers the database gives, in order. */
    async function issue(answers: { data: unknown; error: typeof taken | typeof other | null }[]) {
      const numbers: string[] = []
      const result = await insertWithFreshNumber(
        'AI Literacy',
        async (number) => {
          numbers.push(number)
          return answers[numbers.length - 1]
        },
        () => 1000
      )
      return { numbers, result }
    }

    it('tells a taken number from every other failure', () => {
      expect(isCertificateNumberTaken(taken)).toBe(true)
      expect(isCertificateNumberTaken({ code: '23505', details: 'Key (certificate_number)=(X) already exists.' })).toBe(true)
      expect(isCertificateNumberTaken(alreadyHasOne)).toBe(false)
      expect(isCertificateNumberTaken(other)).toBe(false)
      expect(isCertificateNumberTaken(null)).toBe(false)
    })

    it('inserts once when the number is free', async () => {
      const { numbers, result } = await issue([{ data: { id: 1 }, error: null }])
      expect(numbers).toEqual(['SABITEK-AL-1000'])
      expect(result).toEqual({ data: { id: 1 }, error: null })
    })

    it('tries the next millisecond when the number is taken, and returns the insert that worked', async () => {
      const once = await issue([
        { data: null, error: taken },
        { data: { id: 2 }, error: null },
      ])
      expect(once.numbers).toEqual(['SABITEK-AL-1000', 'SABITEK-AL-1001'])
      expect(once.result).toEqual({ data: { id: 2 }, error: null })

      const { numbers, result } = await issue([
        { data: null, error: taken },
        { data: null, error: taken },
        { data: { id: 3 }, error: null },
      ])
      expect(numbers).toEqual(['SABITEK-AL-1000', 'SABITEK-AL-1001', 'SABITEK-AL-1002'])
      expect(result).toEqual({ data: { id: 3 }, error: null })
    })

    it('gives up after three tries and reports the failure', async () => {
      const { numbers, result } = await issue([
        { data: null, error: taken },
        { data: null, error: taken },
        { data: null, error: taken },
        { data: { id: 4 }, error: null },
      ])
      expect(numbers).toHaveLength(3)
      expect(result.error).toBe(taken)
    })

    it('does not retry a second certificate for the same learner and course, or any other failure', async () => {
      for (const error of [alreadyHasOne, other]) {
        const { numbers, result } = await issue([{ data: null, error }, { data: { id: 2 }, error: null }])
        expect(numbers).toHaveLength(1)
        expect(result.error).toBe(error)
      }
      // A taken number, then a different failure: the different failure is what comes back.
      const { numbers, result } = await issue([{ data: null, error: taken }, { data: null, error: alreadyHasOne }])
      expect(numbers).toHaveLength(2)
      expect(result.error).toBe(alreadyHasOne)
    })

    it('is how the route issues', () => {
      const route = source('app/api/certificates/issue/route.ts')
      expect(route).toContain('await insertWithFreshNumber(course.title, (certificateNumber) =>')
      expect(route).toContain('certificate_number: certificateNumber,')
    })

    it('titles that differ only by accents share a number in the same millisecond, not in the next', () => {
      expect(newCourseCertificateNumber('École', 1)).toBe(newCourseCertificateNumber('Ecole', 1))
      expect(newCourseCertificateNumber('École', 1)).not.toBe(newCourseCertificateNumber('Ecole', 2))
    })
  })

  it('the certificate page builds its verify link in one place, encoded', () => {
    const page = source('app/certificates/[id]/page.tsx')
    // On phones the code's column may grow to fit a wider code; the other two never push it out.
    expect(page).toContain('grid-cols-[minmax(0,1fr)_minmax(0,1fr)_1fr] sm:grid-cols-3')
    expect(page).toContain('${certificatePath(certificate)}`')
    expect(page).not.toContain('/verify/')
    expect(source('app/api/certificates/send-email/route.ts')).toContain('https://sabitek.app${escapeHtml(certificatePath(ownedCertificate))}')
  })

  it("a certificate's own link carries its secret, or the number alone when it has none", () => {
    expect(certificatePath({ certificate_number: 'SABITEK-ỌA-1', verify_token: 'a-b' })).toBe('/verify/SABITEK-%E1%BB%8CA-1?t=a-b')
    for (const verify_token of [undefined, null, '']) expect(certificatePath({ certificate_number: 'X-1', verify_token })).toBe('/verify/X-1')
  })
})
