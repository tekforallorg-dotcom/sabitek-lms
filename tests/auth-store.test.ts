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
    ...overrides,
  } satisfies AuthStoreDeps
  const store = createAuthStore(deps)
  return { store, deps, storage, emit: (...args: Parameters<typeof emit>) => emit(...args) }
}

describe('shared sign-in state', () => {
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
    expect(store.getSnapshot()).toMatchObject({ loading: true, homeRoute: '/instructor', displayRole: 'Instructor' })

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

    expect(store.getSnapshot()).toMatchObject({ homeRoute: '/institution/dashboard', displayRole: 'Institution Admin' })
  })

  it('ignores a remembered route that is not a path on this site', async () => {
    const route = deferred<ResolvedRoute | null>()
    const { store, storage } = setup({ fetchRoute: vi.fn(() => route.promise) })
    storage.setItem('sabitek-home:u1', JSON.stringify({ route: 'https://example.com/steal' }))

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
