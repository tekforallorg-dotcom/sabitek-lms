'use client'
import Link from 'next/link'
import { useAuth } from '@/hooks/useAuth'
import { usePopover } from './usePopover'
import css from './shell.module.css'

/**
 * Where else this person works. Today's header offers their home area as
 * "Dashboard"; here it is offered by name, and only when it is somewhere else.
 */
const OTHER_HOMES: Record<string, string> = {
  '/admin': 'Platform admin',
  '/institution/dashboard': 'Organisation dashboard',
  '/institution/reports': 'Organisation reports',
  '/dashboard': 'My learning',
}

export function initialsOf(name: string | undefined, email: string | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return (email?.[0] ?? '').toUpperCase()
  const first = words[0][0]
  const last = words.length > 1 ? words[words.length - 1][0] : ''
  return (first + last).toUpperCase()
}

export default function Account() {
  const { user, userProfile, homeRoute, institutionName, signOut } = useAuth()
  const { open, setOpen, box, button } = usePopover()
  const name = userProfile?.full_name || 'Your account'
  const elsewhere = homeRoute ? OTHER_HOMES[homeRoute] : undefined

  return (
    <div className={css.anchor} ref={box}>
      <button
        ref={button}
        type="button"
        className={css.initials}
        aria-expanded={open}
        aria-label={`Account, ${name}`}
        onClick={() => setOpen(!open)}
      >
        {initialsOf(userProfile?.full_name, user?.email)}
      </button>
      {open && user && (
        <div className={`${css.popover} ${css.account}`}>
          <p className={css.accountWho}>
            <span className={css.strong}>{name}</span>
            <span className={css.quiet}>{user.email}</span>
          </p>
          <ul>
            {homeRoute && elsewhere && (
              <li>
                <Link href={homeRoute} className={css.menuRow}>
                  {elsewhere}
                  {institutionName && homeRoute.startsWith('/institution') && (
                    <span className={css.quiet}>{institutionName}</span>
                  )}
                </Link>
              </li>
            )}
            <li>
              <Link href="/profile" className={css.menuRow}>
                My profile
              </Link>
            </li>
            <li>
              <Link href="/courses" className={css.menuRow}>
                Find courses
              </Link>
            </li>
            <li>
              <button type="button" className={css.menuRow} onClick={signOut}>
                Sign out
              </button>
            </li>
          </ul>
        </div>
      )}
    </div>
  )
}
