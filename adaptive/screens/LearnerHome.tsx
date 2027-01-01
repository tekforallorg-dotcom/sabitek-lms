'use client'
import { useCallback, useEffect, useState } from 'react'
import { isStill, placeOf, type Heard } from '@/adaptive/belongs'
import { askHome } from '@/adaptive/head-start'
import type { Home } from '@/adaptive/home'
import { chooseOldPage, useOldPage } from '@/adaptive/old-page'
import { useWhichPage } from '@/adaptive/which-page'
import OldDashboard from '@/components/dashboard/OldDashboard'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { useAuth } from '@/hooks/useAuth'
import { isClassEmail } from '@/lib/class-accounts'
import HomePage from './HomePage'
import OldPageNote from './OldPageNote'

/** `offline`: the server was not heard, or not to be made sense of. `sent`: on the way to another page. */
type State = { of: string; home: Home | 'offline' | 'sent' }

/**
 * The learner's home: the one from before, or the one put together for them.
 * Where the switch is off nothing more is asked, and the old one opens as it
 * always did. By the time this is drawn the guard has heard from the server or
 * given up on it (RouteGuard), so there is nothing left to wait for.
 */
export default function LearnerHome() {
  const { user, userProfile, menu, signOut, confirmedPlace } = useAuth()
  const userId = user?.id
  const wentBack = useOldPage(userId)
  const which = useWhichPage(0)
  const [state, setState] = useState<State | null>(null)
  const [leaving, setLeaving] = useState(false)
  // What was read for one person is never drawn for the next.
  const home = state && state.of === userId ? state.home : null
  // Nor what was read for them in another role or organisation: it goes the moment the record of that changes.
  const stale = !!home && typeof home === 'object' && home.look === 'new' && !isStill(home, confirmedPlace)

  const accept = useCallback((heard: Heard) => {
    if (!userId) return
    const old = { look: 'old' } as const
    setState({ of: userId, home: heard.kind === 'home' ? heard.home : heard.kind === 'sent' ? 'sent' : heard.status === null ? 'offline' : old })
  }, [userId])

  useEffect(() => {
    // Decided once: a page does not turn into another under somebody's finger.
    if (!userId || wentBack || (home && !stale) || which === 'waiting') return
    if (which === 'old' && !stale) return setState({ of: userId, home: { look: 'old' } })
    let gone = false
    askHome(userId, '/dashboard').then((heard) => {
      if (!gone) accept(heard)
    })
    return () => { gone = true }
  }, [userId, wentBack, which, home, stale, accept])

  const choose = (old: boolean) => {
    setState(null)
    chooseOldPage(userId!, old)
    window.scrollTo(0, 0)
  }

  if (wentBack) {
    return (
      <>
        {menu && <OldPageNote onNew={() => choose(false)} />}
        <OldDashboard />
      </>
    )
  }
  if (stale || home === 'sent') return <SabiPageLoader text="Opening your home page..." />
  if (!home) return which === 'old' ? <OldDashboard /> : <SabiPageLoader text="Opening your home page..." />
  if (home === 'offline') return <ConnectionProblem title="We could not open your page." onRetry={() => setState(null)} />
  if (home.look === 'old') return <OldDashboard />

  // Who signs in with a name their organisation made is often on a computer others use.
  const shared = isClassEmail(user?.email)
  const full = userProfile?.full_name?.trim().replace(/\s+/g, ' ')
  const name = !full || full.includes('@') ? null : shared ? full : full.split(' ')[0]
  return (
    <HomePage
      key={`${userId} ${placeOf(home)!.organisation}`}
      userId={userId!}
      at="/dashboard"
      first={home}
      name={name}
      beside={shared && (
        <p className="flex items-center gap-4 text-base text-gray-700">
          Not you?
          <button
            type="button"
            disabled={leaving}
            className="min-h-12 rounded-full border border-gray-300 bg-white px-6 text-base font-medium text-red-600 hover:bg-gray-50 disabled:opacity-50 cursor-pointer"
            onClick={() => { setLeaving(true); void signOut('/auth/login') }}
          >
            {leaving ? 'Signing out...' : 'Sign out'}
          </button>
        </p>
      )}
      onOld={() => choose(true)}
      onOther={accept}
    />
  )
}
