'use client'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { isStill, placeOf, whatNow, type Heard, type OnScreen } from '@/adaptive/belongs'
import { askHome } from '@/adaptive/head-start'
import { chooseOldPage, useOldPage } from '@/adaptive/old-page'
import { plainLink } from '@/adaptive/ui/parts'
import { useWhichPage } from '@/adaptive/which-page'
import GuardWait from '@/components/auth/GuardWait'
import OldDashboard from '@/components/institution/OldDashboard'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { useAuth } from '@/hooks/useAuth'
import HomePage from './HomePage'
import OldPageNote from './OldPageNote'

/**
 * The organisation's home: the one from before, or the one put together for this
 * person. Where the new pages are off, nothing more is asked and the old one
 * opens as it always did. Any doubt is the old one too.
 */
export default function OrganisationHome() {
  const { user, userProfile, menu, confirmedPlace } = useAuth()
  const wentBack = useOldPage(user?.id)
  const [home, setHome] = useState<OnScreen | null>(null)
  const userId = user?.id
  const which = useWhichPage()
  // What was read for them in another role or organisation goes the moment the record of that changes.
  const stale = !!home && typeof home === 'object' && home.look === 'new' && !isStill(home, confirmedPlace)

  const accept = useCallback((heard: Heard) => {
    if (userId) setHome(whatNow(heard, userId, '/institution/dashboard'))
  }, [userId])

  useEffect(() => {
    // Decided once: a page does not turn into another under somebody's finger.
    if (!userId || wentBack || (home && !stale) || which === 'waiting') return
    if (which === 'old' && !stale) return setHome({ look: 'old' })
    let gone = false
    askHome(userId, '/institution/dashboard').then((heard) => {
      if (!gone) accept(heard)
    })
    return () => { gone = true }
  }, [userId, wentBack, which, home, stale, accept])

  const choose = (old: boolean) => {
    setHome(null)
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
  // Leaving, which takes a page that answers: after a while it offers a way out by itself.
  if (home === 'sent') return <GuardWait text="Opening your home page..." />
  if (home === 'offline') return <ConnectionProblem title="We could not open your page." onRetry={() => setHome(null)} />
  if (!home || stale) return <SabiPageLoader text="Opening your home page..." />
  if (home.look === 'old') return <OldDashboard />

  const given = userProfile?.full_name?.trim().split(/\s+/)[0]
  return (
    <HomePage
      key={`${userId} ${home.role} ${placeOf(home)!.organisation}`}
      userId={userId!}
      at="/institution/dashboard"
      first={home}
      name={given && !given.includes('@') ? given : null}
      links={
        <>
          <Link href="/institution/courses" className={plainLink}>Course library</Link>
          {home.role === 'institution_admin' && <Link href="/institution/settings" className={plainLink}>Settings</Link>}
        </>
      }
      onOld={() => choose(true)}
      onOther={accept}
    />
  )
}
