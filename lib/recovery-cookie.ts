import type { NextResponse } from 'next/server'

/**
 * While somebody is choosing a new password, the proof that they opened the
 * email is kept here: out of reach of scripts, sent to the reset page only, and
 * gone after a quarter of an hour. It never becomes this browser's session, so
 * a half-finished reset signs nobody in.
 */
export const RECOVERY_COOKIE = 'sabitek-reset'
const PATH = '/auth/reset-password'

export function keepRecovery(response: NextResponse, token: string): void {
  response.cookies.set(RECOVERY_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: PATH,
    maxAge: 15 * 60,
  })
}

export function dropRecovery(response: NextResponse): void {
  response.cookies.set(RECOVERY_COOKIE, '', { path: PATH, maxAge: 0 })
}
