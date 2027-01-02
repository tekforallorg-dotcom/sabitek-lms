import { describe, expect, it, vi } from 'vitest'
import type { User } from '@supabase/supabase-js'
import type { UserProfile } from '@/types'
import {
  createAuthStore,
  DEFAULT_HOME_ROUTE,
  type AuthSession,
  type AuthStoreDeps,
  type ResolvedRoute,
} from '@/lib/auth-store'

const user = (id: string) => ({ id }) as User
const profile = (id: string) => ({ id, role: 'learner' }) as unknown as UserProfile
const session = (id: string): AuthSession => ({ user: user(id), accessToken: `token-${id}` })

/** A promise the test settles by hand, to control the order answers arrive. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

function setup(overrides: Partial<AuthStoreDeps> = {}) {
  let emit: (event: 'SIGNED_IN' | 'SIGNED_OUT', s: AuthSession | null) => void = () => {}
  const storage = memoryStorage()
  const deps = {
    getSession: vi.fn(async () => session('u1') as AuthSession | null),
    fetchProfile: vi.fn(async (id: string) => profile(id) as UserProfile | null),
    fetchRoute: vi.fn(
      async (): Promise<ResolvedRoute | null> => ({
        route: '/institution/dashboard',
        displayRole: 'Institution Admin',
        institutionName: 'Test School',
      })
    ),
    onAuthEvent: vi.fn((handler) => {
      emit = handler
    }),
    storage: () => storage,
    defer: (fn: () => void) => fn(),
    // Retry timers do nothing unless a test drives them.
    schedule: () => {},
    ...overrides,
  } satisfies AuthStoreDeps
  const store = createAuthStore(deps)
  return { store, deps, storage, emit: (...args: Parameters<typeof emit>) => emit(...args) }
}

describe('shared sign-in state', () => {
  it('a remembered menu is shown, and only the server\u2019s counts as confirmed', async () => {
    const menu = [{ label: 'Home', href: '/institution/dashboard' }]
    const answer = deferred<ResolvedRoute | null>()
    const { store, storage } = setup({ fetchRoute: () => answer.promise })
    storage.setItem('sabitek-home:u1', JSON.stringify({ route: '/institution/dashboard', displayRole: null, institutionName: null, menu }))
    store.subscribe(() => {})
    await tick()
    expect(store.getSnapshot()).toMatchObject({ menu, confirmedMenu: undefined })
    answer.resolve({ route: '/institution/dashboard', displayRole: null, institutionName: null, menu: null })
    await tick()
    expect(store.getSnapshot()).toMatchObject({ menu: null, confirmedMenu: null })
  })

  it('whose page it is comes from the server only: not remembered, gone with the person, and asked again on demand', async () => {
    let now = 1_000
    let place: ResolvedRoute['place'] = { role: 'institution_admin', organisation: 'o1' }
    const fetchRoute = vi.fn(async (): Promise<ResolvedRoute | null> => ({ route: '/institution/dashboard', displayRole: null, institutionName: null, menu: [], place }))
    const { store, storage, emit } = setup({ fetchRoute, now: () => now })
    store.subscribe(() => {})
    await tick()
    expect(store.getSnapshot()).toMatchObject({ confirmedPlace: place, menuHeardAt: 1_000 })
    expect(JSON.parse(storage.data.get('sabitek-home:u1')!)).toEqual({ route: '/institution/dashboard', displayRole: null, institutionName: null, menu: [], at: 1_000 })
    // However recent the last answer is.
    place = { role: 'program_manager', organisation: 'o1' }
    now = 1_001
    expect(await store.verifyRoute()).toBe('/institution/dashboard')
    expect(fetchRoute).toHaveBeenCalledTimes(1)
    expect(await store.reconfirmRoute()).toBe('/institution/dashboard')
    expect(store.getSnapshot()).toMatchObject({ confirmedPlace: place, menuHeardAt: 1_001 })
    emit('SIGNED_OUT', null)
    expect(store.getSnapshot()).toMatchObject({ confirmedPlace: undefined, menuHeardAt: null })
  })

  it('two words about a role that overlap leave it in doubt, and only one asked for since settles it', async () => {
    const admin = { role: 'institution_admin', organisation: 'o1' }, manager = { role: 'program_manager', organisation: 'o1' }
    let place = admin
    const { store } = setup({ fetchRoute: vi.fn(async (): Promise<ResolvedRoute | null> => ({ route: '/institution/dashboard', displayRole: null, institutionName: null, menu: [], place })) })
    const told = vi.fn()
    store.subscribe(told)
    await tick()
    told.mockClear()
    store.confirmPlace('u1', { ...admin })
    store.confirmPlace('somebody-else', manager)
    expect(told).not.toHaveBeenCalled()
    store.confirmPlace('u1', manager)
    expect(store.getSnapshot().confirmedPlace).toBeUndefined()
    store.confirmPlace('u1', manager)
    expect(store.getSnapshot().confirmedPlace).toBeUndefined()
    place = manager
    await store.reconfirmRoute()
    expect(store.getSnapshot().confirmedPlace).toEqual(manager)
  })

  it('asks for the session, the profile and the home route once, however many components subscribe', async () => {
    const { store, deps } = setup()

    // The header, the bell, the chat button, the guard and the page.
    for (let i = 0; i < 5; i++) store.subscribe(() => {})
    await tick()

    expect(deps.getSession).toHaveBeenCalledTimes(1)
    expect(deps.fetchProfile).toHaveBeenCalledTimes(1)
    expect(deps.fetchRoute).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot()).toMatchObject({
      loading: false,
      homeRoute: '/institution/dashboard',
      displayRole: 'Institution Admin',
      institutionName: 'Test School',
    })
  })

  it('stops loading when the profile arrives, without waiting for the home route', async () => {
    const route = deferred<ResolvedRoute | null>()
    const { store } = setup({ fetchRoute: vi.fn(() => route.promise) })

    store.subscribe(() => {})
    await tick()

    expect(store.getSnapshot().loading).toBe(false)
    expect(store.getSnapshot().userProfile).not.toBeNull()
    expect(store.getSnapshot().homeRoute).toBeNull()
    expect(store.getSnapshot().confirmedHomeRoute).toBeNull()

    route.resolve({ route: '/instructor', displayRole: 'Instructor', institutionName: null })
    await tick()
    expect(store.getSnapshot().homeRoute).toBe('/instructor')
  })

  it('shows the remembered home route at once and replaces it with the server answer', async () => {
    const route = deferred<ResolvedRoute | null>()
    const profileAnswer = deferred<UserProfile | null>()
    const { store, storage } = setup({
      fetchRoute: vi.fn(() => route.promise),
      fetchProfile: vi.fn(() => profileAnswer.promise),
    })
    storage.setItem(
      'sabitek-home:u1',
      JSON.stringify({ route: '/instructor', displayRole: 'Instructor', institutionName: null })
    )

    store.subscribe(() => {})
    await tick()
    // Nothing has answered yet, but the menu already knows where home is.
    expect(store.getSnapshot()).toMatchObject({
      loading: true,
      homeRoute: '/instructor',
      displayRole: 'Instructor',
      // Guards must not redirect on a remembered route.
      confirmedHomeRoute: null,
    })

    profileAnswer.resolve(profile('u1'))
    route.resolve({ route: '/institution/dashboard', displayRole: 'Program Manager', institutionName: 'Test School' })
    await tick()

    expect(store.getSnapshot()).toMatchObject({ homeRoute: '/institution/dashboard', displayRole: 'Program Manager' })
    expect(JSON.parse(storage.data.get('sabitek-home:u1')!)).toMatchObject({ route: '/institution/dashboard' })
  })

  it('falls back to the learner home when the server cannot answer and nothing is remembered', async () => {
    const { store } = setup({ fetchRoute: vi.fn(async () => null) })

    store.subscribe(() => {})
    await tick()

    expect(store.getSnapshot()).toMatchObject({ loading: false, homeRoute: DEFAULT_HOME_ROUTE })
  })

  it('keeps the remembered home route when the server cannot answer (rate limited, offline)', async () => {
    const { store, storage } = setup({ fetchRoute: vi.fn(async () => null) })
    storage.setItem(
      'sabitek-home:u1',
      JSON.stringify({ route: '/institution/dashboard', displayRole: 'Institution Admin', institutionName: 'Test School' })
    )

    store.subscribe(() => {})
    await tick()

    // Menus keep what was remembered; guards fall back to the learner home.
    expect(store.getSnapshot()).toMatchObject({
      homeRoute: '/institution/dashboard',
      displayRole: 'Institution Admin',
      confirmedHomeRoute: DEFAULT_HOME_ROUTE,
    })
  })

  it('ignores a remembered route that is not a path on this site', async () => {
    const route = deferred<ResolvedRoute | null>()
    const { store, storage } = setup({ fetchRoute: vi.fn(() => route.promise) })
    storage.setItem('sabitek-home:u1', JSON.stringify({ route: '//example.com/steal' }))

    store.subscribe(() => {})
    await tick()

    expect(store.getSnapshot().homeRoute).toBeNull()
  })

  it('treats a visitor with no session as signed out, not loading', async () => {
    const { store, deps } = setup({ getSession: vi.fn(async () => null) })

    store.subscribe(() => {})
    await tick()

    expect(store.getSnapshot()).toMatchObject({ user: null, loading: false, homeRoute: DEFAULT_HOME_ROUTE })
    expect(deps.fetchProfile).not.toHaveBeenCalled()
    expect(deps.fetchRoute).not.toHaveBeenCalled()
  })

  it('gives a sign-in the home route the server resolved, sharing the request with the sign-in event', async () => {
    const { store, deps, emit } = setup({ getSession: vi.fn(async () => null) })
    store.subscribe(() => {})
    await tick()

    // Supabase announces the sign-in, then the sign-in form asks for the route.
    emit('SIGNED_IN', session('u2'))
    const route = await store.loadUser(session('u2'), { fresh: true })

    expect(route).toBe('/institution/dashboard')
    expect(deps.fetchProfile).toHaveBeenCalledTimes(1)
    expect(deps.fetchRoute).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot().user?.id).toBe('u2')
  })

  it('does nothing when Supabase repeats SIGNED_IN for the same person (tab regains focus)', async () => {
    const { store, deps, emit } = setup()
    const listener = vi.fn()
    store.subscribe(listener)
    await tick()
    listener.mockClear()

    emit('SIGNED_IN', session('u1'))
    await tick()

    expect(listener).not.toHaveBeenCalled()
    expect(deps.fetchProfile).toHaveBeenCalledTimes(1)
  })

  it('clears everything on sign-out and drops answers that arrive afterwards', async () => {
    const route = deferred<ResolvedRoute | null>()
    const { store, storage, emit } = setup({ fetchRoute: vi.fn(() => route.promise) })
    storage.setItem('sabitek-home:u1', JSON.stringify({ route: '/instructor' }))

    store.subscribe(() => {})
    await tick()
    emit('SIGNED_OUT', null)
    route.resolve({ route: '/admin', displayRole: 'Platform Admin', institutionName: null })
    await tick()

    expect(store.getSnapshot()).toMatchObject({
      user: null,
      userProfile: null,
      displayRole: null,
      homeRoute: DEFAULT_HOME_ROUTE,
    })
    expect(storage.data.has('sabitek-home:u1')).toBe(false)
  })

  it('does not leak one person\'s role to the next person who signs in on the same tab', async () => {
    const fetchRoute = vi.fn(
      async (): Promise<ResolvedRoute | null> => ({
        route: '/institution/dashboard',
        displayRole: 'Institution Admin',
        institutionName: 'Test School',
      })
    )
    const { store, emit } = setup({ fetchRoute })
    store.subscribe(() => {})
    await tick()
    expect(store.getSnapshot().displayRole).toBe('Institution Admin')

    const route = deferred<ResolvedRoute | null>()
    fetchRoute.mockImplementationOnce(() => route.promise)
    emit('SIGNED_IN', session('u2'))
    await tick()

    // The second person's answer is not in yet: the first person's must be gone.
    expect(store.getSnapshot()).toMatchObject({ displayRole: null, institutionName: null, homeRoute: null })
    expect(store.getSnapshot().user?.id).toBe('u2')
  })
})

describe('shared sign-in state: answers that arrive out of order', () => {
  it('never lets a late answer for one person overwrite the next person', async () => {
    const profileA = deferred<UserProfile | null>()
    const routeA = deferred<ResolvedRoute | null>()
    const fetchProfile = vi.fn(async (id: string): Promise<UserProfile | null> =>
      id === 'u1' ? profileA.promise : profile(id)
    )
    const fetchRoute = vi.fn(async (token: string): Promise<ResolvedRoute | null> =>
      token === 'token-u1'
        ? routeA.promise
        : { route: '/dashboard', displayRole: null, institutionName: null }
    )
    const { store, emit } = setup({ getSession: vi.fn(async () => null), fetchProfile, fetchRoute })
    store.subscribe(() => {})
    await tick()

    // A starts loading, then B signs in on the same tab before A is answered.
    const forA = store.loadUser(session('u1'), { fresh: true })
    emit('SIGNED_IN', session('u2'))
    await tick()

    profileA.resolve(profile('u1'))
    routeA.resolve({ route: '/admin', displayRole: 'Platform Admin', institutionName: null })
    await tick()

    expect(await forA).toBeNull() // the sign-in of A must not redirect anyone
    expect(store.getSnapshot()).toMatchObject({
      homeRoute: '/dashboard',
      confirmedHomeRoute: '/dashboard',
      displayRole: null,
    })
    expect(store.getSnapshot().user?.id).toBe('u2')
    expect(store.getSnapshot().userProfile?.id).toBe('u2')
  })

  it('does not bring a session back when the sign-in announcement runs after sign-out', async () => {
    const queue: Array<() => void> = []
    const { store, deps, emit } = setup({
      getSession: vi.fn(async () => null),
      defer: (fn) => void queue.push(fn),
    })
    store.subscribe(() => {})
    await tick()

    emit('SIGNED_IN', session('u1'))
    emit('SIGNED_OUT', null)
    queue.forEach((fn) => fn())
    await tick()

    expect(store.getSnapshot().user).toBeNull()
    expect(deps.fetchProfile).not.toHaveBeenCalled()
  })

  it('ignores the first session read when someone signed in while it was pending', async () => {
    const firstRead = deferred<AuthSession | null>()
    const { store, emit } = setup({ getSession: vi.fn(() => firstRead.promise) })
    store.subscribe(() => {})

    emit('SIGNED_IN', session('u2'))
    await tick()
    firstRead.resolve(null) // an old read saying "nobody is signed in"
    await tick()

    expect(store.getSnapshot().user?.id).toBe('u2')
    expect(store.getSnapshot().loading).toBe(false)
  })

  it('starts a new person from nothing, even straight after the signed-out state', async () => {
    const route = deferred<ResolvedRoute | null>()
    const profileAnswer = deferred<UserProfile | null>()
    const { store, emit } = setup({
      getSession: vi.fn(async () => null),
      fetchRoute: vi.fn(() => route.promise),
      fetchProfile: vi.fn(() => profileAnswer.promise),
    })
    store.subscribe(() => {})
    await tick()
    expect(store.getSnapshot()).toMatchObject({ loading: false, confirmedHomeRoute: DEFAULT_HOME_ROUTE })

    emit('SIGNED_IN', session('u1'))
    await tick()

    // Not "the learner home": that was the signed-out default, not this person.
    expect(store.getSnapshot()).toMatchObject({ loading: true, homeRoute: null, confirmedHomeRoute: null })
  })
})

describe('shared sign-in state: keeping up with role changes', () => {
  it('refresh() re-reads the profile and home route after a role change', async () => {
    let role: ResolvedRoute = { route: '/dashboard', displayRole: null, institutionName: null }
    const { store, deps } = setup({ fetchRoute: vi.fn(async () => role) })
    store.subscribe(() => {})
    await tick()
    expect(store.getSnapshot().confirmedHomeRoute).toBe('/dashboard')

    // The learner accepts a staff invite; the server makes them an instructor.
    role = { route: '/instructor', displayRole: 'Instructor', institutionName: 'Test School' }
    const route = await store.refresh()

    expect(route).toBe('/instructor')
    expect(store.getSnapshot()).toMatchObject({ confirmedHomeRoute: '/instructor', displayRole: 'Instructor' })
    expect(deps.fetchProfile).toHaveBeenCalledTimes(2)
  })

  it('refresh() does not settle for an answer that was already on its way', async () => {
    const first = deferred<ResolvedRoute | null>()
    const fetchRoute = vi.fn(
      async (): Promise<ResolvedRoute | null> => ({ route: '/instructor', displayRole: 'Instructor', institutionName: null })
    )
    fetchRoute.mockImplementationOnce(() => first.promise)
    const { store } = setup({ fetchRoute })
    store.subscribe(() => {})
    await tick()

    const refreshed = store.refresh()
    first.resolve({ route: '/dashboard', displayRole: null, institutionName: null }) // asked before the change
    expect(await refreshed).toBe('/instructor')
    expect(fetchRoute).toHaveBeenCalledTimes(2)
  })

  it('a guard asks again only when the last answer is over a minute old', async () => {
    let clock = 1_000_000
    let role: ResolvedRoute = { route: '/institution/dashboard', displayRole: 'Institution Admin', institutionName: 'Test School' }
    const { store, deps } = setup({ fetchRoute: vi.fn(async () => role), now: () => clock })
    store.subscribe(() => {})
    await tick()

    clock += 30_000
    store.revalidateRoute()
    await tick()
    expect(deps.fetchRoute).toHaveBeenCalledTimes(1)

    // The admin role is taken away; the next guard to mount finds out.
    role = { route: '/dashboard', displayRole: null, institutionName: null }
    clock += 31_000
    store.revalidateRoute()
    await tick()
    expect(deps.fetchRoute).toHaveBeenCalledTimes(2)
    expect(store.getSnapshot()).toMatchObject({ homeRoute: '/dashboard', confirmedHomeRoute: '/dashboard', displayRole: null })
  })

  it('ignores a home route the server is not known to give', async () => {
    const { store } = setup({
      fetchRoute: vi.fn(async () => ({ route: '//example.com', displayRole: null, institutionName: null })),
    })
    store.subscribe(() => {})
    await tick()

    expect(store.getSnapshot().confirmedHomeRoute).toBe(DEFAULT_HOME_ROUTE)
  })
})

/**
 * Orderings GPT-6.3 Astra reproduced against the first version of the fix.
 * Each uses a hand-run defer queue, because running deferred work at once (as
 * the other tests do) hides exactly these cases.
 */
describe('shared sign-in state: interleavings found in review', () => {
  function queued(overrides: Partial<AuthStoreDeps> = {}) {
    const queue: Array<() => void> = []
    const ctx = setup({ getSession: vi.fn(async () => null), defer: (fn) => void queue.push(fn), ...overrides })
    const drain = () => {
      while (queue.length) queue.shift()!()
    }
    return { ...ctx, drain }
  }

  it('two sign-ins announced back to back leave the second person signed in', async () => {
    const { store, emit, drain } = queued()
    store.subscribe(() => {})
    await tick()

    emit('SIGNED_IN', session('u1'))
    emit('SIGNED_IN', session('u2'))
    drain()
    await tick()

    expect(store.getSnapshot().user?.id).toBe('u2')
    expect(store.getSnapshot().userProfile?.id).toBe('u2')
  })

  it('a first session read that finishes after a newer sign-in was announced does not win', async () => {
    const firstRead = deferred<AuthSession | null>()
    const { store, emit, drain } = queued({ getSession: vi.fn(() => firstRead.promise) })
    store.subscribe(() => {})

    emit('SIGNED_IN', session('u2')) // announced, not yet loaded
    firstRead.resolve(session('u1')) // the old read says someone else
    await tick()
    drain()
    await tick()

    expect(store.getSnapshot().user?.id).toBe('u2')
  })

  it('refresh() does not bring an account back after sign-out', async () => {
    const read = deferred<AuthSession | null>()
    const getSession = vi.fn(async (): Promise<AuthSession | null> => session('u1'))
    const { store, emit } = setup({ getSession })
    store.subscribe(() => {})
    await tick()

    getSession.mockImplementationOnce(() => read.promise)
    const refreshed = store.refresh()
    emit('SIGNED_OUT', null)
    read.resolve(session('u1')) // the session read finishes after the sign-out
    await tick()

    expect(await refreshed).toBeNull()
    expect(store.getSnapshot().user).toBeNull()
  })

  it('a forced refresh queued behind a load is dropped if the person signs out first', async () => {
    const slowRoute = deferred<ResolvedRoute | null>()
    const fetchRoute = vi.fn(() => slowRoute.promise)
    const { store, deps, emit } = setup({ fetchRoute })
    store.subscribe(() => {})
    await tick() // u1 is loading: profile in, route pending

    const refreshed = store.refresh()
    await tick()
    emit('SIGNED_OUT', null)
    slowRoute.resolve({ route: '/instructor', displayRole: 'Instructor', institutionName: null })
    await tick()

    expect(await refreshed).toBeNull()
    expect(store.getSnapshot().user).toBeNull()
    expect(deps.fetchRoute).toHaveBeenCalledTimes(1)
  })

  it('an older check never overwrites the answer of a newer refresh', async () => {
    let clock = 1_000_000
    const stale = deferred<ResolvedRoute | null>()
    const fetchRoute = vi.fn(
      async (): Promise<ResolvedRoute | null> => ({ route: '/dashboard', displayRole: null, institutionName: null })
    )
    const { store } = setup({ fetchRoute, now: () => clock })
    store.subscribe(() => {})
    await tick()

    // A guard starts a check; its answer is slow and already out of date.
    clock += 61_000
    fetchRoute.mockImplementationOnce(() => stale.promise)
    store.revalidateRoute()
    await tick()

    // Meanwhile the person accepts a staff invite and the page refreshes.
    fetchRoute.mockImplementationOnce(async () => ({
      route: '/instructor',
      displayRole: 'Instructor',
      institutionName: 'Test School',
    }))
    expect(await store.refresh()).toBe('/instructor')

    stale.resolve({ route: '/dashboard', displayRole: null, institutionName: null })
    await tick()

    expect(store.getSnapshot()).toMatchObject({ confirmedHomeRoute: '/instructor', displayRole: 'Instructor' })
  })

  it('verifyRoute() asks the server before a redirect and reports when it cannot', async () => {
    let clock = 1_000_000
    const fetchRoute = vi.fn(
      async (): Promise<ResolvedRoute | null> => ({
        route: '/institution/dashboard',
        displayRole: 'Institution Admin',
        institutionName: 'Test School',
      })
    )
    const { store } = setup({ fetchRoute, now: () => clock })
    store.subscribe(() => {})
    await tick()

    // Just confirmed: no second request.
    expect(await store.verifyRoute()).toBe('/institution/dashboard')
    expect(fetchRoute).toHaveBeenCalledTimes(1)

    // Minutes later the admin role has been taken away: the guard finds out
    // before it redirects, so nobody is bounced between areas.
    clock += 10 * 60_000
    fetchRoute.mockImplementationOnce(async () => ({ route: '/dashboard', displayRole: null, institutionName: null }))
    expect(await store.verifyRoute()).toBe('/dashboard')
    expect(store.getSnapshot().confirmedHomeRoute).toBe('/dashboard')

    // The server cannot answer: the guard is told so and must not redirect.
    clock += 10 * 60_000
    fetchRoute.mockImplementationOnce(async () => null)
    expect(await store.verifyRoute()).toBeNull()
    expect(store.getSnapshot().confirmedHomeRoute).toBe('/dashboard')
  })
})

/** Orderings from the third review pass. */
describe('shared sign-in state: third review pass', () => {
  it('A, then B, then A again still finishes loading A', async () => {
    const queue: Array<() => void> = []
    const firstRouteForA = deferred<ResolvedRoute | null>()
    const fetchRoute = vi.fn(
      async (): Promise<ResolvedRoute | null> => ({ route: '/instructor', displayRole: 'Instructor', institutionName: null })
    )
    fetchRoute.mockImplementationOnce(() => firstRouteForA.promise)
    const { store, emit } = setup({ fetchRoute, defer: (fn) => void queue.push(fn) })
    store.subscribe(() => {})
    await tick() // u1 (A): profile in, route still pending

    emit('SIGNED_IN', session('u2'))
    emit('SIGNED_IN', session('u1'))
    while (queue.length) queue.shift()!()
    firstRouteForA.resolve({ route: '/dashboard', displayRole: null, institutionName: null }) // the void load answers
    await tick()

    // The second load of A must not have joined the void one.
    expect(store.getSnapshot().user?.id).toBe('u1')
    expect(store.getSnapshot().confirmedHomeRoute).toBe('/instructor')
    expect(store.getSnapshot().loading).toBe(false)
  })

  it('a check before redirecting waits for the background check instead of trusting a stale route', async () => {
    let clock = 1_000_000
    const slow = deferred<ResolvedRoute | null>()
    const fetchRoute = vi.fn(
      async (): Promise<ResolvedRoute | null> => ({
        route: '/institution/dashboard',
        displayRole: 'Institution Admin',
        institutionName: 'Test School',
      })
    )
    const { store } = setup({ fetchRoute, now: () => clock })
    store.subscribe(() => {})
    await tick()

    // Membership is taken away. A minute later a guard mounts: it starts the
    // background check and, in the same moment, asks before redirecting.
    clock += 61_000
    fetchRoute.mockImplementationOnce(() => slow.promise)
    store.revalidateRoute()
    const verified = store.verifyRoute()
    await tick()

    slow.resolve({ route: '/dashboard', displayRole: null, institutionName: null })
    expect(await verified).toBe('/dashboard') // not the stale /institution/dashboard
    expect(fetchRoute).toHaveBeenCalledTimes(2) // one shared request
  })

  it('a failed background check does not count as a confirmation', async () => {
    let clock = 1_000_000
    const fetchRoute = vi.fn(
      async (): Promise<ResolvedRoute | null> => ({
        route: '/institution/dashboard',
        displayRole: 'Institution Admin',
        institutionName: 'Test School',
      })
    )
    const { store } = setup({ fetchRoute, now: () => clock })
    store.subscribe(() => {})
    await tick()

    clock += 61_000
    fetchRoute.mockImplementationOnce(async () => null) // the background check fails
    store.revalidateRoute()
    await tick()

    // The guard asks before redirecting: the stale route must not come back
    // as if it had just been confirmed.
    fetchRoute.mockImplementationOnce(async () => null)
    expect(await store.verifyRoute()).toBeNull()
  })

  it('a check started for one person is not handed to the next person', async () => {
    let clock = 1_000_000
    const slow = deferred<ResolvedRoute | null>()
    const fetchRoute = vi.fn(
      async (): Promise<ResolvedRoute | null> => ({ route: '/instructor', displayRole: 'Instructor', institutionName: null })
    )
    let current = session('u1')
    const { store, emit } = setup({ fetchRoute, now: () => clock, getSession: vi.fn(async () => current) })
    store.subscribe(() => {})
    await tick()

    clock += 61_000
    fetchRoute.mockImplementationOnce(() => slow.promise)
    store.revalidateRoute() // the check for u1 is pending
    await tick()

    current = session('u2')
    emit('SIGNED_IN', session('u2'))
    await tick()
    clock += 10_000

    expect(await store.verifyRoute()).toBe('/instructor') // the answer for u2
    slow.resolve({ route: '/admin', displayRole: 'Platform Admin', institutionName: null })
    await tick()
    expect(store.getSnapshot().confirmedHomeRoute).toBe('/instructor')
    expect(store.getSnapshot().user?.id).toBe('u2')
  })
})

/** Fourth review pass: unreliable connections. */
describe('shared sign-in state: recovering from failed requests', () => {
  it('tries the profile again after a dropped request, so the page is not left loading', async () => {
    const later: Array<() => void> = []
    const fetchProfile = vi.fn(async (id: string): Promise<UserProfile | null> => profile(id))
    fetchProfile.mockImplementationOnce(async () => null) // the first read fails
    const { store } = setup({ fetchProfile, schedule: (fn) => void later.push(fn) })
    store.subscribe(() => {})
    await tick()

    expect(store.getSnapshot()).toMatchObject({ loading: false, userProfile: null, confirmedHomeRoute: '/institution/dashboard' })
    expect(later).toHaveLength(1)

    later.shift()!() // the retry timer fires
    await tick()

    expect(store.getSnapshot().userProfile?.id).toBe('u1')
    expect(fetchProfile).toHaveBeenCalledTimes(2)
  })

  it('keeps retrying while the connection is down, and stops once someone else is signed in', async () => {
    const later: Array<() => void> = []
    const fetchProfile = vi.fn(async (): Promise<UserProfile | null> => null)
    const { store, emit } = setup({ fetchProfile, schedule: (fn) => void later.push(fn) })
    store.subscribe(() => {})
    await tick()

    later.shift()!()
    await tick()
    expect(fetchProfile).toHaveBeenCalledTimes(2)
    expect(later).toHaveLength(1) // another retry is queued

    emit('SIGNED_OUT', null)
    later.shift()!()
    await tick()
    expect(fetchProfile).toHaveBeenCalledTimes(2) // the old retry did nothing
  })

  it('a guard mounting with no profile asks again within seconds, not a minute', async () => {
    let clock = 1_000_000
    const fetchProfile = vi.fn(async (id: string): Promise<UserProfile | null> => profile(id))
    fetchProfile.mockImplementationOnce(async () => null)
    const { store } = setup({ fetchProfile, now: () => clock, schedule: () => {} })
    store.subscribe(() => {})
    await tick()
    expect(store.getSnapshot().userProfile).toBeNull()

    clock += 4_000
    store.revalidateRoute()
    await tick()

    expect(store.getSnapshot().userProfile?.id).toBe('u1')
  })

  it('a refresh that fails does not make the old route look freshly confirmed', async () => {
    let clock = 1_000_000
    const fetchRoute = vi.fn(
      async (): Promise<ResolvedRoute | null> => ({ route: '/dashboard', displayRole: null, institutionName: null })
    )
    const { store } = setup({ fetchRoute, now: () => clock })
    store.subscribe(() => {})
    await tick()

    // The learner accepts an instructor invite, then the connection drops.
    clock += 30_000
    fetchRoute.mockImplementationOnce(async () => null)
    await store.refresh()

    // The instructor guard asks before redirecting. Still offline: it is told
    // "no answer" (and stays), not the stale learner route.
    fetchRoute.mockImplementationOnce(async () => null)
    expect(await store.verifyRoute()).toBeNull()

    // Back online: the real answer.
    fetchRoute.mockImplementationOnce(async () => ({
      route: '/instructor',
      displayRole: 'Instructor',
      institutionName: null,
    }))
    expect(await store.verifyRoute()).toBe('/instructor')
  })
})

/** Fifth review pass: a fallback route is never treated as an answer. */
describe('shared sign-in state: a failed lookup is retried, never trusted', () => {
  const adminRoute: ResolvedRoute = {
    route: '/institution/dashboard',
    displayRole: 'Institution Admin',
    institutionName: 'Test School',
  }

  it('an institution admin whose lookup dropped once at sign-in is not left on the learner dashboard', async () => {
    const later: Array<() => void> = []
    const fetchRoute = vi.fn(async (): Promise<ResolvedRoute | null> => adminRoute)
    fetchRoute.mockImplementationOnce(async () => null) // one dropped request at sign-in
    const { store } = setup({ fetchRoute, schedule: (fn) => void later.push(fn) })
    store.subscribe(() => {})
    await tick()

    expect(store.getSnapshot().confirmedHomeRoute).toBe(DEFAULT_HOME_ROUTE) // the fallback
    expect(later.length).toBeGreaterThan(0)

    later.shift()!() // the retry timer fires; the connection is back
    await tick()

    expect(store.getSnapshot()).toMatchObject({
      confirmedHomeRoute: '/institution/dashboard',
      displayRole: 'Institution Admin',
    })
  })

  it('a guard never redirects on a fallback, however recent', async () => {
    const fetchRoute = vi.fn(async (): Promise<ResolvedRoute | null> => adminRoute)
    fetchRoute.mockImplementationOnce(async () => null)
    const { store } = setup({ fetchRoute })
    store.subscribe(() => {})
    await tick()

    // Asked straight away (no time has passed): it goes to the server.
    expect(await store.verifyRoute()).toBe('/institution/dashboard')
    expect(fetchRoute).toHaveBeenCalledTimes(2)
  })

  it('a refresh that fails seconds after a confirmation is still rechecked before a redirect', async () => {
    let clock = 1_000_000
    const fetchRoute = vi.fn(
      async (): Promise<ResolvedRoute | null> => ({ route: '/dashboard', displayRole: null, institutionName: null })
    )
    const { store } = setup({ fetchRoute, now: () => clock })
    store.subscribe(() => {})
    await tick()

    // Four seconds later the learner accepts an instructor invite and the
    // refresh fails.
    clock += 4_000
    fetchRoute.mockImplementationOnce(async () => null)
    await store.refresh()

    // The connection is back when the instructor guard asks.
    fetchRoute.mockImplementationOnce(async () => ({
      route: '/instructor',
      displayRole: 'Instructor',
      institutionName: null,
    }))
    expect(await store.verifyRoute()).toBe('/instructor')
  })

  it('keeps a profile that finally loads even if the route lookup beside it fails', async () => {
    let clock = 1_000_000
    const fetchProfile = vi.fn(async (): Promise<UserProfile | null> => null) // down for a long time
    const fetchRoute = vi.fn(async (): Promise<ResolvedRoute | null> => null)
    const { store } = setup({ fetchProfile, fetchRoute, now: () => clock })
    store.subscribe(() => {})
    await tick()
    expect(store.getSnapshot().userProfile).toBeNull()

    // Partial recovery: the profile reads, the route lookup still fails.
    clock += 120_000
    fetchProfile.mockImplementationOnce(async () => profile('u1'))
    store.revalidateRoute()
    await tick()

    expect(store.getSnapshot().userProfile?.id).toBe('u1')
    expect(store.getSnapshot().confirmedHomeRoute).toBe(DEFAULT_HOME_ROUTE)
  })
})

/** Sixth review pass. */
describe('shared sign-in state: background checks do not disturb the page', () => {
  it('an identical profile re-read keeps the same object, so a form built from it is not reset', async () => {
    const later: Array<() => void> = []
    // The route lookup keeps failing (rate limited), so retries keep running.
    const { store } = setup({ fetchRoute: vi.fn(async () => null), schedule: (fn) => void later.push(fn) })
    const listener = vi.fn()
    store.subscribe(listener)
    await tick()
    const before = store.getSnapshot().userProfile
    expect(before).not.toBeNull()
    listener.mockClear()

    later.shift()!() // a retry fires: profile re-read is identical, route still fails
    await tick()

    expect(store.getSnapshot().userProfile).toBe(before) // the very same object
    expect(listener).not.toHaveBeenCalled()
  })

  it('a background check never replaces a loaded profile, even if it changed on the server', async () => {
    let clock = 1_000_000
    const fetchProfile = vi.fn(async (id: string): Promise<UserProfile | null> => profile(id))
    const { store } = setup({ fetchProfile, now: () => clock })
    store.subscribe(() => {})
    await tick()
    const before = store.getSnapshot().userProfile

    // An unrelated field changes on the server (the chat language, say) while
    // the person is filling in a form built from their profile.
    clock += 61_000
    fetchProfile.mockImplementation(
      async () => ({ id: 'u1', role: 'learner', preferred_language: 'yoruba' }) as unknown as UserProfile
    )
    store.revalidateRoute()
    await tick()
    await store.verifyRoute()

    expect(store.getSnapshot().userProfile).toBe(before) // the very same object
    expect(fetchProfile).toHaveBeenCalledTimes(1) // not even read again
  })

  it('an explicit refresh does pick up a changed profile', async () => {
    const fetchProfile = vi.fn(async (id: string): Promise<UserProfile | null> => profile(id))
    const { store } = setup({ fetchProfile })
    store.subscribe(() => {})
    await tick()

    fetchProfile.mockImplementationOnce(async () => ({ id: 'u1', role: 'instructor' }) as unknown as UserProfile)
    await store.refresh()

    expect((store.getSnapshot().userProfile as unknown as { role: string }).role).toBe('instructor')
  })

  it('an explicit refresh that reads the same profile keeps the same object', async () => {
    const { store } = setup()
    store.subscribe(() => {})
    await tick()
    const before = store.getSnapshot().userProfile

    await store.refresh()

    expect(store.getSnapshot().userProfile).toBe(before)
  })

  it('a refresh that cannot read the session leaves the route unconfirmed', async () => {
    let clock = 1_000_000
    const getSession = vi.fn(async (): Promise<AuthSession | null> => session('u1'))
    const fetchRoute = vi.fn(
      async (): Promise<ResolvedRoute | null> => ({ route: '/dashboard', displayRole: null, institutionName: null })
    )
    const { store } = setup({ getSession, fetchRoute, now: () => clock })
    store.subscribe(() => {})
    await tick()

    // Four seconds later the person accepts an instructor invite; the refresh
    // cannot even read the session.
    clock += 4_000
    getSession.mockImplementationOnce(async () => {
      throw new Error('network')
    })
    expect(await store.refresh()).toBeNull()

    // The guard asks before redirecting: it must go to the server, not trust
    // the four-second-old learner route.
    fetchRoute.mockImplementationOnce(async () => ({
      route: '/instructor',
      displayRole: 'Instructor',
      institutionName: null,
    }))
    expect(await store.verifyRoute()).toBe('/instructor')
  })
})

/** Seventh review pass. */
describe('shared sign-in state: nothing stays missing', () => {
  it('never gives up on a missing profile while the same person is signed in', async () => {
    const later: Array<{ fn: () => void; ms: number }> = []
    const fetchProfile = vi.fn(async (): Promise<UserProfile | null> => null) // offline for a long time
    const { store } = setup({ fetchProfile, schedule: (fn, ms) => void later.push({ fn, ms }) })
    store.subscribe(() => {})
    await tick()

    // Well past the first five waits (1, 2, 4, 8, 16 seconds).
    for (let i = 0; i < 9; i++) {
      const next = later.findIndex((entry) => entry.ms > 0)
      expect(next).toBeGreaterThanOrEqual(0)
      later.splice(next, 1)[0].fn()
      await tick()
    }
    expect(later.some((entry) => entry.ms === 30_000)).toBe(true) // still trying, every 30 seconds

    // The connection returns: the next retry gets it.
    fetchProfile.mockImplementation(async (id?: string) => profile(id ?? 'u1'))
    while (later.length && !store.getSnapshot().userProfile) {
      later.shift()!.fn()
      await tick()
    }
    expect(store.getSnapshot().userProfile).not.toBeNull()
  })

  it('a page that mounts while the profile is missing triggers a new read', async () => {
    let clock = 1_000_000
    const fetchProfile = vi.fn(async (id: string): Promise<UserProfile | null> => profile(id))
    fetchProfile.mockImplementationOnce(async () => null)
    const { store } = setup({ fetchProfile, now: () => clock })
    store.subscribe(() => {})
    await tick()
    expect(store.getSnapshot().userProfile).toBeNull()

    clock += 5_000
    store.subscribe(() => {}) // the person opens another page
    await tick()

    expect(store.getSnapshot().userProfile?.id).toBe('u1')
  })

  it('a page that mounts after a failed session read looks for the session again', async () => {
    let clock = 1_000_000
    const getSession = vi.fn(async (): Promise<AuthSession | null> => session('u1'))
    getSession.mockImplementationOnce(async () => {
      throw new Error('network')
    })
    const { store } = setup({ getSession, now: () => clock })
    store.subscribe(() => {})
    await tick()
    expect(store.getSnapshot().user).toBeNull()

    clock += 5_000
    store.subscribe(() => {})
    await tick()

    expect(store.getSnapshot().user?.id).toBe('u1')
    expect(store.getSnapshot().confirmedHomeRoute).toBe('/institution/dashboard')
  })

  it('mounting more components does not ask again when nothing is missing', async () => {
    const { store, deps } = setup()
    store.subscribe(() => {})
    await tick()

    for (let i = 0; i < 5; i++) store.subscribe(() => {})
    await tick()

    expect(deps.getSession).toHaveBeenCalledTimes(1)
    expect(deps.fetchProfile).toHaveBeenCalledTimes(1)
    expect(deps.fetchRoute).toHaveBeenCalledTimes(1)
  })
})

/** Eighth review pass. */
describe('shared sign-in state: one retry chain per person', () => {
  it('repeated sign-in announcements while the profile is missing do not pile up retries', async () => {
    const later: Array<() => void> = []
    const fetchProfile = vi.fn(async (): Promise<UserProfile | null> => null)
    const { store, emit } = setup({ fetchProfile, schedule: (fn) => void later.push(fn) })
    store.subscribe(() => {})
    await tick()
    expect(later).toHaveLength(1)

    for (let i = 0; i < 4; i++) {
      emit('SIGNED_IN', session('u1'))
      await tick()
    }

    expect(later).toHaveLength(1) // still one chain
  })
})
