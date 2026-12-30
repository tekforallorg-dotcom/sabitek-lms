'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useAuth } from '@/hooks/useAuth'
import { supabase } from '@/lib/supabase'
import { homeStore, useHome } from '@/lib/instructor-home/client'
import { openSabiBot, prepareSabiBot } from '@/lib/sabibot-control'
import Account from './Account'
import Bell from './Bell'
import FullLayer from './FullLayer'
import Search from './Search'
import { shellFont } from './font'
import tokens from './tokens.module.css'
import css from './shell.module.css'

const MENU = [
  { href: '/instructor', label: 'Home' },
  { href: '/instructor/courses', label: 'Courses' },
  { href: '/instructor/questions', label: 'Questions' },
]

function Wordmark() {
  return (
    <Link href="/instructor" className={css.wordmark} aria-label="Sabitek, home">
      Sabit<span>ek</span>
    </Link>
  )
}

function Who() {
  const { user, userProfile, displayRole } = useAuth()
  return (
    <div className={css.who}>
      <p className={css.strong}>{userProfile?.full_name || user?.email || '\u00a0'}</p>
      <p className={css.role}>{user ? displayRole || 'Instructor' : '\u00a0'}</p>
    </div>
  )
}

function Menu({ onGo }: { onGo?: () => void }) {
  const pathname = usePathname()
  const { questions } = useHome()
  return (
    <nav aria-label="Main">
      <ul className={css.menu}>
        {MENU.map(({ href, label }) => (
          <li key={href}>
            <Link href={href} aria-current={pathname === href ? 'page' : undefined} onClick={onGo}>
              {label}
              {href === '/instructor/questions' && !!questions && (
                <span className={css.menuCount}>
                  {questions}
                  <span className={css.srOnly}> to answer</span>
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}

/**
 * The frame around the instructor's pages. See docs/design-rules.md.
 *
 * It is drawn before anyone's role is known, so the page never starts blank;
 * the guard sits inside it, around the page itself.
 */
export default function AppShell({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  const pathname = usePathname()
  const [layer, setLayer] = useState<'menu' | 'search' | null>(null)
  const userId = user?.id ?? null

  // The page's own data is asked for alongside the profile, not after it. Only
  // the home page needs a register; the others need the list of courses.
  const needs = pathname === '/instructor' ? 'register' : 'list'
  useEffect(() => {
    if (userId || !loading) {
      homeStore.start(userId)
      homeStore.need(needs)
      return
    }
    let current = true
    supabase.auth.getSession().then(({ data }) => {
      if (!current || !data.session) return
      homeStore.start(data.session.user.id)
      homeStore.need(needs)
    })
    return () => {
      current = false
    }
  }, [userId, loading, needs])

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey) || event.altKey) return
      if (event.defaultPrevented) return
      event.preventDefault()
      setLayer('search')
    }
    // After the field in the top bar, which takes the shortcut when it is there.
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  const sabiBot = {
    type: 'button' as const,
    onPointerEnter: prepareSabiBot,
    onFocus: prepareSabiBot,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => openSabiBot(event.currentTarget),
  }

  return (
    <div className={`${shellFont.variable} ${tokens.tokens} ${css.shell}`}>
      <a href="#page" className={css.skip}>
        Skip to the page
      </a>

      <div className={css.margin}>
        <div className={css.marginTop}>
          <Wordmark />
        </div>
        <Who />
        <Menu />
      </div>

      <header className={css.top}>
        <div className={css.topMark}>
          <Wordmark />
        </div>
        <Search />
        <div className={css.utilities}>
          <button {...sabiBot} className={`${css.outlined} ${css.topBot}`}>
            SabiBot
          </button>
          <Bell />
          <Account />
        </div>
      </header>

      <main id="page" tabIndex={-1} className={css.work}>
        {children}
      </main>

      <div className={css.bottom} role="group" aria-label="Tools">
        <button type="button" onClick={() => setLayer('menu')} aria-haspopup="dialog">
          Menu
        </button>
        <button type="button" onClick={() => setLayer('search')} aria-haspopup="dialog">
          Search
        </button>
        <button {...sabiBot}>SabiBot</button>
      </div>

      {layer === 'menu' && (
        <FullLayer label="Menu" onClose={() => setLayer(null)}>
          {(close) => (
            <>
              <Who />
              <Menu onGo={close} />
            </>
          )}
        </FullLayer>
      )}
      {layer === 'search' && (
        <FullLayer label="Search" onClose={() => setLayer(null)}>
          {(close) => <Search inLayer onDone={close} />}
        </FullLayer>
      )}
    </div>
  )
}
