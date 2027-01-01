/** Which home page opens: by what the server says on this visit, never by what the browser remembers. */
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderPage } from './render-page'

const here = vi.hoisted(() => ({ auth: {} as Record<string, unknown>, asked: [] as string[], to: [] as string[], home: {} as unknown }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'u1' }, userProfile: null, confirmedPlace: null, ...here.auth }),
  confirmedNow: () => ({ userId: 'u1', route: '/institution/dashboard', place: null, newPage: false }),
  revalidateHomeRoute: () => {},
  confirmPlace: () => {},
  reconfirmHomeRoute: async () => '/institution/dashboard',
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: (to: string) => void here.to.push(to) }) }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } } }))
vi.mock('@/lib/ask-server', () => ({
  inTime: (work: unknown) => work,
  askServer: async (path: string) => (here.asked.push(path), path.startsWith('/api/home') ? here.home : { kind: 'ok', data: { members: [], invites: [] } }),
  answerOf: async () => ({ kind: 'ok', data: { role: 'institution_admin', institution_id: 'o1' } }),
}))
vi.mock('@/components/institution/OldDashboard', () => ({ default: () => 'THE OLD PAGE' }))
vi.mock('@/components/ui/SabiLoader', () => ({ SabiPageLoader: () => 'LOADING' }))
vi.mock('next/link', () => ({ default: 'a' }))

import OrganisationHome from '@/adaptive/screens/OrganisationHome'
import { PATIENCE_MS } from '@/adaptive/which-page'
import TeamPage from '@/components/institution/TeamPage'

const MENU = [{ label: 'Home', href: '/institution/dashboard' }]
const settle = () => vi.advanceTimersByTimeAsync(50)
const open = async (page: () => React.ReactNode, auth: object) => {
  here.auth = auth as Record<string, unknown>
  const drawn = renderPage(createElement(page))
  await settle()
  return drawn
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', { innerWidth: 1200, scrollTo: () => {}, addEventListener: () => {}, removeEventListener: () => {} })
  vi.stubGlobal('navigator', {})
  Object.assign(here, { asked: [], to: [], home: { kind: 'ok', data: { look: 'old' } } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the home page', () => {
  it('waits for the server whatever is remembered, and asks for nothing more where the switch is off', async () => {
    for (const menu of [MENU, null, undefined]) {
      expect((await open(OrganisationHome, { menu, confirmedMenu: undefined })).text()).toContain('LOADING')
      expect(here.asked).toEqual([])
    }
    expect((await open(OrganisationHome, { menu: MENU, confirmedMenu: null })).text()).toContain('THE OLD PAGE')
    expect(here.asked).toEqual([])
  })
  it('is the new one when the server says so, though the browser remembers the old', async () => {
    await open(OrganisationHome, { menu: null, confirmedMenu: MENU })
    expect(here.asked).toEqual(['/api/home?device=computer'])
  })
  it('does not wait for ever: without an answer it is the old one, or asks once more', async () => {
    const old = await open(OrganisationHome, { menu: undefined, confirmedMenu: undefined })
    await vi.advanceTimersByTimeAsync(PATIENCE_MS)
    expect(old.text()).toContain('THE OLD PAGE')
    await open(OrganisationHome, { menu: MENU, confirmedMenu: undefined })
    await vi.advanceTimersByTimeAsync(PATIENCE_MS)
    expect(here.asked).toEqual(['/api/home?device=computer'])
  })
})

describe('the team page', () => {
  it('opens only where the server says the new pages are on, and never loads for ever', async () => {
    await open(TeamPage, { menu: null, confirmedMenu: MENU })
    expect(here.to).toEqual([])
    expect(here.asked).toContain('/api/institutions/o1/members')
    await open(TeamPage, { menu: MENU, confirmedMenu: null })
    expect(here.to).toEqual(['/institution/dashboard'])
    await open(TeamPage, { menu: undefined, confirmedMenu: undefined })
    expect(here.to).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(PATIENCE_MS)
    expect(here.to).toHaveLength(2)
    // Remembered is not enough: nothing about the team is asked for.
    here.asked.length = 0
    await open(TeamPage, { menu: MENU, confirmedMenu: undefined })
    await vi.advanceTimersByTimeAsync(PATIENCE_MS)
    expect(here.to).toHaveLength(3)
    expect(here.asked).toEqual([])
  })
})
