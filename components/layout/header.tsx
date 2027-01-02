'use client'
import { displaySignInName } from '@/lib/class-accounts'
import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Button } from '@/components/ui/button'
import Link from 'next/link'
import { useAuth } from '@/hooks/useAuth'
import { isPlatformAdmin } from '@/lib/route-access'
import { chooseOldPage, useOldPage } from '@/adaptive/old-page'
import NotificationBell from '@/components/layout/NotificationBell'
// Wallet feature hidden (routes remain; nav entry removed)
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { BookOpen, User, Settings, LogOut, ChevronDown, Sparkles, MonitorCheck, Undo2 } from 'lucide-react'

/* Nav link with animated gradient underline */
function NavLink({
  href,
  active,
  children,
  onClick,
}: {
  href: string
  active?: boolean
  children: React.ReactNode
  onClick?: () => void
}) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className={`group relative py-1 text-sm font-medium transition-colors ${
        active ? 'text-red-600' : 'text-gray-600 hover:text-red-600'
      }`}
    >
      {children}
      <span
        className={`absolute -bottom-0.5 left-0 h-px w-full bg-red-600 origin-left transition-transform duration-300 ${
 active ? 'scale-x-100' : 'scale-x-0'
        }`}
        aria-hidden="true"
      />
    </Link>
  )
}

export default function Header() {
  const pathname = usePathname()
  const { user, userProfile, signOut, displayRole, homeRoute, menu: theirMenu } = useAuth()
  const wentBack = useOldPage(user?.id)
  const menu = wentBack ? null : theirMenu
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false)
  const [isFinishing, setIsFinishing] = useState(false)
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    if (!isUserMenuOpen && !isFinishing) return
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setIsUserMenuOpen(false)
      setIsFinishing(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [isUserMenuOpen, isFinishing])

  // As the route guard has it: a school's instructor can have another platform role.
  const isInstructor = userProfile?.role === 'instructor' || isPlatformAdmin(userProfile) || homeRoute === '/instructor'

  // The ones who share the school's computers.
  const isPupil = homeRoute === '/dashboard' && !isInstructor

  const name = userProfile?.full_name || displaySignInName(user?.email ?? '')

  // What an organisation's people need now and then. The new home has no links of its own for these.
  const runs = !!menu && homeRoute === '/institution/dashboard'
  const nowAndThen = runs
    ? [
        { href: '/institution/courses', label: 'Our own courses', Icon: BookOpen },
        ...(displayRole === 'Institution Admin' ? [{ href: '/institution/settings', label: 'Settings', Icon: Settings }] : []),
      ]
    : []
  const toOldPage = () => {
    setIsMenuOpen(false)
    setIsUserMenuOpen(false)
    if (user) chooseOldPage(user.id, true)
  }

  const handleLogout = async (next?: string) => {
    if (leaving) return
    setLeaving(true)
    await signOut(next)
    setLeaving(false)
  }

  // Use the server-resolved home route so institution admins land on
  // /institution/dashboard and super admins on /admin (users.role alone
  // cannot distinguish them from learners).
  const getDashboardLink = () => {
    if (!user) return '/dashboard'
    if (homeRoute && homeRoute !== '/dashboard') return homeRoute
    return userProfile?.role === 'instructor' ? '/instructor' : '/dashboard'
  }

  // Who teaches has the new pages: Home first, as everywhere on those. An admin's is still the dashboard.
  const teaches = isInstructor && getDashboardLink() === '/instructor'

  // A cohort's own page is still "Cohorts".
  const isHere = (href: string) => pathname === href || pathname?.startsWith(`${href}/`)

  if (pathname?.startsWith('/auth/')) {
    return null
  }

  return (
    <>
    <header className="sticky top-0 z-50 bg-white border-b border-gray-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16">
          <div className="flex items-center">
            <Link href="/" className="flex items-center gap-1">
              <span className="text-2xl font-medium text-gray-900">Sabitek</span>
              <Sparkles className="w-4 h-4 text-red-500 mb-2" />
            </Link>
          </div>

          {/* Desktop Navigation */}
          <nav className="hidden md:flex items-center space-x-8">
            {user && menu?.map(({ href, label }) => (
              <NavLink key={href} href={href} active={isHere(href)}>{label}</NavLink>
            ))}
            {user && !menu && (
              <>
                {teaches && <NavLink href="/instructor" active={pathname === '/instructor'}>Home</NavLink>}
                <NavLink href="/courses" active={pathname === '/courses'}>
                  Courses
                </NavLink>
                {!teaches && <NavLink href={getDashboardLink()} active={pathname === getDashboardLink()}>
                  Dashboard
                </NavLink>}
              </>
            )}

            {isInstructor && (
              <NavLink href="/instructor/questions" active={pathname === '/instructor/questions'}>
                Questions
              </NavLink>
            )}
          </nav>

          <div className="flex items-center space-x-4">
            {user ? (
              <div className="flex items-center space-x-3">
                <NotificationBell />
                <div className="relative">
                  <button
                    onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
                    aria-label={`Account menu, ${name}`}
                    aria-expanded={isUserMenuOpen}
                    aria-controls="account-menu"
                    className="flex items-center space-x-2 pl-2 pr-3 py-2 rounded-full border border-transparent hover:border-gray-200 hover:bg-gray-50 transition-all cursor-pointer"
                  >
                    {userProfile?.avatar_url ? (
                      <img
                        src={userProfile.avatar_url}
                        alt={userProfile.full_name}
                        className="w-8 h-8 rounded-full object-cover ring-2 ring-white shadow-sm"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-red-600 flex items-center justify-center ring-2 ring-white shadow-sm">
                        <span className="text-sm font-medium text-white">
                          {userProfile?.full_name?.charAt(0)?.toUpperCase() || user.email?.charAt(0)?.toUpperCase() || 'U'}
                        </span>
                      </div>
                    )}

                    <span className="hidden min-[360px]:block md:hidden max-w-16 truncate text-xs text-gray-900">{name.split(/[\s@]/)[0]}</span>

                    <div className="hidden md:block text-left">
                      <p className="text-sm font-medium text-gray-900">
                        {userProfile?.full_name || displaySignInName(user.email ?? '')}
                      </p>
                      {displayRole && (
                        <p className="text-xs text-gray-500 capitalize">
                          {displayRole}
                        </p>
                      )}
                    </div>

                    <ChevronDown className={`hidden md:block w-4 h-4 text-gray-500 transition-transform duration-200 ${isUserMenuOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {isUserMenuOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-10"
                        onClick={() => setIsUserMenuOpen(false)}
                      />

                      <div id="account-menu" className="absolute right-0 mt-2 w-60 bg-white rounded-xl border border-gray-200 py-2 z-20 overflow-hidden">
                        <span className="absolute top-0 inset-x-8 h-px bg-gray-200" aria-hidden="true" />

                        <div className="px-4 py-3 border-b border-gray-200">
                          <p className="text-sm font-medium text-gray-900">
                            {userProfile?.full_name || 'User'}
                          </p>
                          <p className="text-xs text-gray-500 mt-1">
                            {displaySignInName(user.email ?? '')}
                          </p>
                        </div>

                        <div className="px-2 pt-2">
                          <Link
                            href="/profile"
                            onClick={() => setIsUserMenuOpen(false)}
                            className="flex items-center gap-3 px-3 py-2 rounded-xl text-sm text-gray-700 hover:bg-gray-50 hover:text-red-600 transition-colors"
                          >
                            <User className="w-4 h-4" />
                            <span>My Profile</span>
                          </Link>

                          {nowAndThen.map(({ href, label, Icon }) => (
                            <Link key={href} href={href} onClick={() => setIsUserMenuOpen(false)} className="flex items-center gap-3 px-3 py-2 rounded-xl text-sm text-gray-700 hover:bg-gray-50 hover:text-red-600 transition-colors">
                              <Icon className="w-4 h-4" />
                              <span>{label}</span>
                            </Link>
                          ))}

                          {!menu && <Link
                            href={getDashboardLink()}
                            onClick={() => setIsUserMenuOpen(false)}
                            className="flex items-center gap-3 px-3 py-2 rounded-xl text-sm text-gray-700 hover:bg-gray-50 hover:text-red-600 transition-colors"
                          >
                            <Settings className="w-4 h-4" />
                            <span>{teaches ? 'Home' : 'Dashboard'}</span>
                          </Link>}

                          {menu && isInstructor && (
                            <Link
                              href="/instructor"
                              onClick={() => setIsUserMenuOpen(false)}
                              className="flex items-center gap-3 px-3 py-2 rounded-xl text-sm text-gray-700 hover:bg-gray-50 hover:text-red-600 transition-colors"
                            >
                              <BookOpen className="w-4 h-4" />
                              <span>My teaching</span>
                            </Link>
                          )}

                          {menu && (
                            <Link href={getDashboardLink()} onClick={toOldPage} className="flex items-center gap-3 px-3 py-2 rounded-xl text-sm text-gray-700 hover:bg-gray-50 hover:text-red-600 transition-colors">
                              <Undo2 className="w-4 h-4" />
                              <span>Use the old page</span>
                            </Link>
                          )}

                        </div>

                        <hr className="my-2 border-gray-200" />

                        <div className="px-2 pb-1">
                          {isPupil && (
                            <button
                              onClick={() => {
                                setIsUserMenuOpen(false)
                                setIsFinishing(true)
                              }}
                              className="flex items-center gap-3 px-3 py-2 rounded-xl text-sm text-gray-700 hover:bg-gray-50 hover:text-red-600 transition-colors w-full text-left cursor-pointer"
                            >
                              <MonitorCheck className="w-4 h-4 flex-shrink-0" />
                              <span>
                                End of period
                                <span className="block text-xs text-gray-500">Get ready for the next pupil</span>
                              </span>
                            </button>
                          )}
                          <button
                            onClick={() => handleLogout()}
                            disabled={leaving}
                            className="flex items-center gap-3 px-3 py-2 rounded-xl text-sm text-red-600 hover:bg-red-50 transition-colors w-full text-left cursor-pointer"
                          >
                            <LogOut className="w-4 h-4" />
                            <span>{leaving ? 'Signing out...' : 'Sign out'}</span>
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center space-x-3">
                <Link href="/auth/login">
                  <Button
                    variant="outline"
                    className="rounded-full bg-white border-gray-200 hover:border-gray-200 hover:bg-white text-gray-700 text-sm font-medium px-5 shadow-sm transition-all"
                  >
                    Login
                  </Button>
                </Link>
                <Link href="/auth/register">
                  <Button className="group relative overflow-hidden rounded-full bg-red-600 hover:bg-red-700 text-white text-sm font-medium px-5 ring-1 ring-red-600/50 transition-all">
                    Sign Up
                  </Button>
                </Link>
              </div>
            )}

            {/* Mobile menu button */}
            <button
              className="md:hidden p-2 rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
              onClick={() => setIsMenuOpen(!isMenuOpen)}
              aria-label={isMenuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={isMenuOpen}
            >
              <svg className="h-6 w-6 text-gray-700" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                {isMenuOpen ? (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                )}
              </svg>
            </button>
          </div>
        </div>

        {/* Mobile Menu */}
        {isMenuOpen && (
          <div className="max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain pb-4 md:hidden">
            <div className="flex flex-col space-y-1 bg-white rounded-xl border border-gray-200 p-2 mb-2">
              {user && (
                <div className="px-3 py-3 bg-gray-50 rounded-xl mb-1">
                  <div className="flex items-center space-x-3">
                    {userProfile?.avatar_url ? (
                      <img
                        src={userProfile.avatar_url}
                        alt={userProfile.full_name}
                        className="w-10 h-10 rounded-full object-cover ring-2 ring-white shadow-sm"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-red-600 flex items-center justify-center ring-2 ring-white shadow-sm">
                        <span className="text-lg font-medium text-white">
                          {userProfile?.full_name?.charAt(0)?.toUpperCase() || 'U'}
                        </span>
                      </div>
                    )}
                    <div>
                      <p className="text-sm font-medium text-gray-900">
                        {userProfile?.full_name || displaySignInName(user.email ?? '')}
                      </p>
                      {displayRole && (
                        <p className="text-xs text-gray-500 capitalize">
                          {displayRole}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {user && menu && (
                <>
                  {[...menu, ...nowAndThen, { href: '/profile', label: 'My profile' }].map(({ href, label }) => (
                    <Link
                      key={href}
                      href={href}
                      aria-current={isHere(href) ? 'page' : undefined}
                      className={`rounded-xl px-3 py-3 text-base font-medium transition-colors hover:bg-gray-50 ${isHere(href) ? 'text-red-600' : 'text-gray-700'}`}
                      onClick={() => setIsMenuOpen(false)}
                    >
                      {label}
                    </Link>
                  ))}
                  <Link href={getDashboardLink()} className="rounded-xl px-3 py-3 text-base font-medium text-gray-700 transition-colors hover:bg-gray-50" onClick={toOldPage}>
                    Use the old page
                  </Link>
                </>
              )}
              {user && !menu && (
                <>
                  {teaches && (
                    <Link
                      href="/instructor"
                      className="px-3 py-3 text-sm font-medium text-gray-700 hover:bg-gray-50 hover:text-red-600 rounded-xl transition-colors"
                      onClick={() => setIsMenuOpen(false)}
                    >
                      Home
                    </Link>
                  )}
                  <Link
                    href="/courses"
                    className="px-3 py-3 text-sm font-medium text-gray-700 hover:bg-gray-50 hover:text-red-600 rounded-xl transition-colors"
                    onClick={() => setIsMenuOpen(false)}
                  >
                    Courses
                  </Link>

                  {!teaches && (
                    <Link
                      href={getDashboardLink()}
                      className="px-3 py-3 text-sm font-medium text-gray-700 hover:bg-gray-50 hover:text-red-600 rounded-xl transition-colors"
                      onClick={() => setIsMenuOpen(false)}
                    >
                      Dashboard
                    </Link>
                  )}

                  <Link
                    href="/profile"
                    className="px-3 py-3 text-sm font-medium text-gray-700 hover:bg-gray-50 hover:text-red-600 rounded-xl transition-colors"
                    onClick={() => setIsMenuOpen(false)}
                  >
                    My Profile
                  </Link>

                </>
              )}

              {isInstructor && (
                <Link
                  href="/instructor/questions"
                  className="px-3 py-3 text-sm font-medium text-gray-700 hover:bg-gray-50 hover:text-red-600 rounded-xl transition-colors"
                  onClick={() => setIsMenuOpen(false)}
                >
                  Questions
                </Link>
              )}

              {user && (
                <button
                  onClick={() => handleLogout()}
                  disabled={leaving}
                  className="flex items-center gap-3 px-3 py-3 text-left text-sm font-medium text-red-600 hover:bg-red-50 rounded-xl transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  {leaving ? 'Signing out...' : 'Sign out'}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </header>
    <ConfirmDialog
      isOpen={isFinishing && !!user}
      onClose={() => setIsFinishing(false)}
      title="End of period"
      type="info"
      message={`You are signed in as ${name}.\n\nAre you finished? This signs you out, so the next pupil can sign in.`}
      actions={[
        { label: 'Not yet', onClick: () => setIsFinishing(false), variant: 'secondary' },
        { label: leaving ? 'Signing out...' : 'Yes, sign me out', onClick: () => handleLogout('/auth/login'), variant: 'primary' },
      ]}
    />
    </>
  )
}
