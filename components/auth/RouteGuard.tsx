'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter, usePathname } from 'next/navigation'
import { confirmPlace, useAuth, revalidateHomeRoute, verifyHomeRoute } from '@/hooks/useAuth'
import { supabase } from '@/lib/supabase'
import GuardWait from '@/components/auth/GuardWait'
import { arrived, CLOSED_PAGE, sendHome } from '@/lib/enter'
import { isPlatformAdmin } from '@/lib/route-access'
import { fetchMyMembership } from '@/lib/my-membership'
import { STAFF_HOME, staffMayOpen, type StaffRole } from '@/lib/permissions'
import { StaffRoleProvider } from './StaffRole'

type Requirement = 'auth' | 'learner' | 'instructor' | 'institution'

/**
 * Route-group guard, mounted from a layout so every subroute is covered.
 *
 * Middleware enforces auth presence server-side (cookie sessions via
 * @supabase/ssr); this guard adds ROLE routing on top, with Supabase RLS
 * as the data boundary underneath.
 *
 * Anti-flicker rules:
 * - 'learner' waits for the server-resolved homeRoute before rendering,
 *   so institution admins never see the learner dashboard flash.
 * - 'institution' checks membership via the service-backed
 *   /api/institutions/my-membership endpoint (client RLS reads of
 *   institution_members are not reliable), preventing the
 *   /dashboard <-> /institution/dashboard redirect ping-pong.
 */
export default function RouteGuard({
  require,
  children,
}: {
  require: Requirement
  children: React.ReactNode
}) {
  const router = useRouter()
  const pathname = usePathname()
  // Redirects use the home route the server confirmed for this page load,
  // never the one remembered from an earlier visit: a remembered route can be
  // out of date (a role given or taken away) and would bounce the person
  // between areas.
  const { user, userProfile, loading, accountClosed, confirmedHomeRoute: homeRoute } = useAuth()
  const [membershipState, setMembershipState] = useState<'idle' | 'checking' | 'member' | 'not_member'>('idle')

  // What they do at the school; null for a platform admin, or when it could not be read.
  const [staffRole, setStaffRole] = useState<StaffRole | null>(null)

  // Sign-in state is shared across pages now, so it no longer refreshes itself
  // every time a guard mounts. Ask again here (at most once a minute) so a
  // role changed elsewhere is picked up on the next move between areas.
  useEffect(() => {
    revalidateHomeRoute()
  }, [])

  // Organisation pages need the membership answer before they can draw. Start
  // that lookup as soon as the guard mounts, alongside the sign-in check,
  // instead of after it: the check below and the page behind this guard then
  // share this one answer (see lib/my-membership.ts). Nothing is decided here;
  // someone who is not signed in simply has no session and nothing is asked.
  // Once per visit to the organisation area: later pages ask for themselves.
  const headStart = useRef(false)
  useEffect(() => {
    if (headStart.current || require !== 'institution' || pathname === '/institution/apply') return
    headStart.current = true
    supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        if (session) return fetchMyMembership(session.access_token)
      })
      .catch(() => {
        // Only a head start. The check below asks again and handles failure.
      })
  }, [require, pathname])

  // Before sending someone to another area, ask the server once more. The
  // confirmed route can be minutes old, and redirecting on an out-of-date one
  // bounces the person between areas (the server sends them straight back).
  // If the server cannot answer, stay: it already allowed this page to load.
  // "Stay" is remembered per person: if someone else signs in on this tab the
  // question is asked again for them.
  const [stayFor, setStayFor] = useState<string | null>(null)
  const stay = stayFor !== null && stayFor === user?.id
  // Sent to their own area a moment ago, and back here: not sent again.
  const [stuckFor, setStuckFor] = useState<string | null>(null)
  const stuck = stuckFor !== null && stuckFor === user?.id
  // Whose check is in flight (a user id), so one person's slow check never
  // blocks the check for whoever signs in next.
  const verifyingFor = useRef<string | null>(null)
  const mounted = useRef(true)
  const userIdRef = useRef<string | null>(null)
  useEffect(() => {
    userIdRef.current = user?.id ?? null
  }, [user])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const leaveUnlessHomeIs = useCallback(
    (here: string) => {
      const askedFor = userIdRef.current
      if (!askedFor || stay || verifyingFor.current === askedFor) return
      verifyingFor.current = askedFor
      verifyHomeRoute().then((fresh) => {
        if (verifyingFor.current === askedFor) verifyingFor.current = null
        // The guard has gone, or someone else is signed in now: this answer
        // is not about what is on screen any more.
        if (!mounted.current || userIdRef.current !== askedFor) return
        if (fresh === null) setStayFor(askedFor)
        else if (fresh !== here && !sendHome(fresh)) setStuckFor(askedFor)
        // fresh === here: the shared state now says so and the page is drawn.
      })
    },
    [stay]
  )

  // Closed while the page was open: what was on it goes, and so do they.
  useEffect(() => {
    if (accountClosed && user && !sendHome(CLOSED_PAGE)) setStuckFor(user.id)
  }, [accountClosed, user])

  useEffect(() => {
    if (loading || accountClosed) return

    if (!user) {
      router.replace('/auth/login')
      return
    }

    // Role checks need the profile row; wait for it.
    if (!userProfile) return

    switch (require) {
      case 'instructor':
        // Access is allowed for anyone with an instructor persona (users.role
        // or server-resolved home); others go to THEIR home, never a
        // hardcoded route another guard might bounce them away from.
        if (userProfile.role === 'instructor' || isPlatformAdmin(userProfile)) break
        if (homeRoute === null) return // wait for the authority
        if (homeRoute !== '/instructor') {
          leaveUnlessHomeIs('/instructor')
        }
        break
      case 'learner':
        // Wait until the server has resolved the user's home before deciding.
        if (homeRoute === null) return
        // Single authority: whatever resolve-route said is home, go there.
        if (homeRoute !== '/dashboard') {
          leaveUnlessHomeIs('/dashboard')
        }
        break
      case 'institution': {
        // /institution/apply is open to any signed-in user (it is how you
        // become an institution); everything else needs active membership.
        if (pathname === '/institution/apply' || isPlatformAdmin(userProfile)) {
          setMembershipState('member')
          break
        }
        if (membershipState === 'idle') {
          setMembershipState('checking')
          ;(async () => {
            try {
              const { data: { session } } = await supabase.auth.getSession()
              if (!session) {
                router.replace('/auth/login')
                return
              }
              // Once more on a poor connection: without an answer nobody's work is known.
              // One that hangs is given up, or the second would never be sent.
              const ask = (again = false) =>
                Promise.race([
                  fetchMyMembership(session.access_token, { fresh: again }).catch(() => null),
                  new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
                ])
              let res = await ask()
              if (!res || res.status >= 500 || res.status === 429) {
                await new Promise((resolve) => setTimeout(resolve, 2000))
                res = await ask(true)
              }
              if (!res) {
                setStuckFor(user.id)
                return
              }
              if (res.ok) {
                const { role = null, institution_id = null } = await res.json()
                // Before the page is let in: it holds its figures against this.
                confirmPlace(user.id, role && { role, organisation: institution_id })
                setStaffRole(role)
                setMembershipState('member')
              } else if (res.status === 404 || res.status === 403) {
                // Confirmed non-member: send to their resolved home (never
                // /institution/*, so no loop is possible).
                confirmPlace(user.id, null)
                setMembershipState('not_member')
                if (!sendHome(homeRoute && !homeRoute.startsWith('/institution/') ? homeRoute : '/dashboard')) setStuckFor(user.id)
              } else {
                // No answer: not sent away, and not let in with half the controls.
                setStuckFor(user.id)
              }
            } catch {
              setStuckFor(user.id)
            }
          })()
        }
        break
      }
      case 'auth':
      default:
        break
    }
  }, [loading, user, userProfile, require, pathname, membershipState, homeRoute, router, leaveUnlessHomeIs, accountClosed])

  // A page of the school that is not part of their work: on to where theirs starts.
  const elsewhere =
    require === 'institution' &&
    membershipState === 'member' &&
    staffRole !== null &&
    pathname !== '/institution/apply' &&
    !staffMayOpen(staffRole, pathname)
      ? STAFF_HOME[staffRole]
      : null
  const person = user?.id
  useEffect(() => {
    if (elsewhere && person && !accountClosed && !sendHome(elsewhere)) setStuckFor(person)
  }, [elsewhere, person, accountClosed])

  const resolvingRole = require !== 'auth' && !userProfile
  const resolvingHome =
    (require === 'learner' && homeRoute === null) ||
    (require === 'instructor' &&
      homeRoute === null &&
      userProfile?.role !== 'instructor' &&
      !isPlatformAdmin(userProfile))
  const resolvingMembership =
    require === 'institution' &&
    pathname !== '/institution/apply' &&
    membershipState !== 'member'

  // This person belongs somewhere else and is being sent there: do not draw
  // the page they are leaving while the redirect happens.
  const leaving =
    !stay &&
    homeRoute !== null &&
    ((require === 'learner' && homeRoute !== '/dashboard') ||
      (require === 'instructor' &&
        homeRoute !== '/instructor' &&
        userProfile?.role !== 'instructor' &&
        !isPlatformAdmin(userProfile)))

  const waiting = loading || !user || accountClosed || resolvingRole || resolvingHome || resolvingMembership || leaving || elsewhere !== null
  useEffect(() => {
    if (!waiting) arrived()
  }, [waiting])

  if (waiting) return <GuardWait text="Loading..." stuck={stuck} />

  if (require !== 'institution') return <>{children}</>
  return (
    <StaffRoleProvider value={{ role: staffRole, everything: isPlatformAdmin(userProfile) }}>{children}</StaffRoleProvider>
  )
}
