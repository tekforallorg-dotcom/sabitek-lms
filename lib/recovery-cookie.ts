import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { NextRequest, NextResponse } from 'next/server'
import { RESET_OPEN_COOKIE } from '@/lib/leave'

/**
 * While somebody is choosing a new password, the proof that they opened the
 * email is kept in two cookies, and both are needed:
 *
 *   - the proof itself, sealed by this server, so that nobody can make one up
 *     or read it, and out of reach of scripts;
 *   - this browser's mark, which the page makes before it sends the link and
 *     the proof is sealed with. Signing out takes it away, with or without a
 *     connection, and the proof is worthless, even one still on its way.
 *
 * It never becomes this browser's session, so a half-finished reset signs
 * nobody in, and it lasts a quarter of an hour.
 */
export const RECOVERY_COOKIE = 'sabitek-reset'
const PATH = '/auth/reset-password'
const LASTS_S = 15 * 60

export interface Reset {
  /** The form sends it back: it changes the account it shows, or nothing. */
  id: string
  token: string
  /** The mark this browser had when it sent the link. */
  mark: string
  /** Which link it came from, hashed. The same link sent again finds it. */
  link: string
  at: number
}

const key = () => createHash('sha256').update(`password reset:${process.env.SUPABASE_SERVICE_ROLE_KEY}`).digest()

export const linkMark = (link: string): string => createHash('sha256').update(link).digest('base64url')

function seal(reset: Reset): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv)
  const body = Buffer.concat([cipher.update(JSON.stringify(reset), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

/** The sealed proof this browser holds, whether or not it has been signed out since. */
export function sealedReset(request: NextRequest): Reset | null {
  try {
    const sealed = Buffer.from(request.cookies.get(RECOVERY_COOKIE)?.value ?? '', 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', key(), sealed.subarray(0, 12))
    decipher.setAuthTag(sealed.subarray(12, 28))
    const reset = JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8')) as Reset
    return Date.now() - reset.at < LASTS_S * 1000 ? reset : null
  } catch {
    return null
  }
}

export const browserMark = (request: NextRequest) => request.cookies.get(RESET_OPEN_COOKIE)?.value || null

/** The reset in progress here, if nobody has signed out since. */
export function openReset(request: NextRequest): Reset | null {
  const reset = sealedReset(request)
  return reset && browserMark(request) === reset.mark ? reset : null
}

export function keepReset(response: NextResponse, { id, token, mark, link }: Omit<Reset, 'at'>): void {
  // The mark is the page's to make and to take away: never written from here.
  response.cookies.set(RECOVERY_COOKIE, seal({ id, token, mark, link, at: Date.now() }), {
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: LASTS_S,
    path: PATH,
    httpOnly: true,
  })
}

export function dropReset(response: NextResponse): void {
  response.cookies.set(RECOVERY_COOKIE, '', { path: PATH, maxAge: 0 })
  response.cookies.set(RESET_OPEN_COOKIE, '', { path: '/', maxAge: 0 })
}
