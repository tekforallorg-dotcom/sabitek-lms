'use client'
import { useCallback, useEffect, useState, use } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/hooks/useAuth'
import { SignedInAs } from '@/components/auth/SignedInAs'
import { supabase } from '@/lib/supabase'
import { enter } from '@/lib/enter'
import { signInPath } from '@/lib/post-auth-redirect'
import { toast } from '@/components/ui/toast'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { Building2, CheckCircle, XCircle, ArrowRight, Loader2 } from 'lucide-react'

interface Preview {
  institution_name: string
  role: string
  role_label: string
}

const ERROR_COPY: Record<string, string> = {
  invalid: 'This invite link is not valid. Ask the person who sent it for a fresh one.',
  expired: 'This invite has expired. Ask your admin to send a new one.',
  revoked: 'This invite was revoked. Contact your admin for a new invite.',
  exhausted: 'This invite has already been fully used. Ask your admin for a new one.',
  again: 'We could not open your invite just now. Your link is still good. Please try again.',
}

/** The invite could not be looked up this time. */
const AGAIN = 'again'

export default function JoinTeamPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params)
  const router = useRouter()
  const { user, loading: authLoading, refresh } = useAuth()
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [accepting, setAccepting] = useState(false)
  const here = `/join/team/${encodeURIComponent(token)}`

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/join/team/${encodeURIComponent(token)}/preview`)
      const json = await res.json().catch(() => ({}))
      if (res.ok) setPreview(json.data)
      // Only these two are about the invite itself. Anything else may pass.
      else if (res.status === 404 || res.status === 410) setError(json.error || 'invalid')
      else setError(res.status === 400 ? 'invalid' : AGAIN)
    } catch {
      setError(AGAIN)
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  const handleAccept = async () => {
    setAccepting(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) {
        router.push(signInPath(here))
        return
      }
      // Somebody else signed in meanwhile, in another tab: show their name first.
      if (session.user.id !== user?.id) {
        enter(here)
        return
      }
      const res = await fetch(`/api/join/team/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
      })
      const json = await res.json().catch(() => ({}))
      const payload = json.data || json
      if (!res.ok) {
        toast.error(payload.error || payload.message || 'Could not accept the invite. Please try again.')
        return
      }
      toast.success(`Welcome to ${payload.institution_name}!`)
      // Accepting may have changed this person's role. Re-read it before
      // moving on, or the guard of the new area would still see the old role
      // and send them back.
      await refresh()
      enter(payload.next_route || '/dashboard')
    } catch {
      toast.error('Could not accept the invite. Please try again.')
    } finally {
      setAccepting(false)
    }
  }

  if (loading || authLoading) {
    return (
      <SabiPageLoader text="Checking your invite..." />
    )
  }

  return (
    <div className="relative min-h-screen bg-gray-50 flex items-center justify-center px-4 py-12 overflow-hidden">
      <div className="relative max-w-md w-full">
        <div className="relative bg-white rounded-xl border border-gray-200 overflow-hidden">
          <span className="absolute top-0 inset-x-10 h-px bg-gray-200" aria-hidden="true" />

          {error ? (
            <div className="px-6 sm:px-8 py-10 text-center">
              <div className="mx-auto w-14 h-14 rounded-xl bg-red-600 flex items-center justify-center mb-5">
                <XCircle className="w-7 h-7 text-white" />
              </div>
              <h1 className="text-2xl font-medium tracking-tight text-gray-900 mb-3">
                {error === AGAIN ? 'Please' : 'Invite not'}{' '}
                <span className="font-serif italic text-red-600">{error === AGAIN ? 'try again' : 'available'}</span>
              </h1>
              <p role="alert" className="text-sm text-gray-500 leading-relaxed mb-7">
                {ERROR_COPY[error] || ERROR_COPY.invalid}
              </p>
              {error === AGAIN ? (
                <Button onClick={load} className="w-full h-11 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-full">
                  Try again
                </Button>
              ) : (
                <Link href="/">
                  <Button
                    variant="outline"
                    className="w-full h-11 bg-white border-gray-200 hover:border-gray-200 hover:bg-white text-gray-700 text-sm font-medium rounded-full shadow-sm transition-all"
                  >
                    Back to Home
                  </Button>
                </Link>
              )}
            </div>
          ) : preview ? (
            <div className="px-6 sm:px-8 py-10 text-center">
              <div className="mx-auto w-14 h-14 rounded-xl bg-red-600 flex items-center justify-center mb-5">
                <Building2 className="w-7 h-7 text-white" />
              </div>
              <p className="text-xs font-medium uppercase tracking-[0.2em] text-red-600 mb-2">
                Team invitation
              </p>
              <h1 className="text-2xl font-medium tracking-tight text-gray-900 mb-2">
                Join{' '}
                <span className="font-serif italic text-red-600">{preview.institution_name}</span>
              </h1>
              <p className="text-sm text-gray-500 mb-7">
                You&apos;ve been invited to join as{' '}
                <span className="inline-flex items-center gap-2 px-3 py-1 bg-red-50 border border-gray-200 text-red-600 rounded-full text-xs font-medium align-middle">
                  <CheckCircle className="w-3 h-3" />
                  {preview.role_label}
                </span>
              </p>

              {user ? (
                <div className="space-y-3">
                  <SignedInAs />
                  <Button
                    onClick={handleAccept}
                    disabled={accepting}
                    className="group relative overflow-hidden w-full h-12 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-full ring-1 ring-red-600/50 transition-all disabled:opacity-50"
                  >
                    {accepting ? (
                      <span className="flex items-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Joining...
                      </span>
                    ) : (
                      <span className="flex items-center gap-2">
                        Accept Invitation
                        <ArrowRight className="w-4 h-4 transition-transform" />
                      </span>
                    )}
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  <Link href={`/auth/register?invite=${encodeURIComponent(token)}`} className="block">
                    <Button className="group relative overflow-hidden w-full h-12 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-full ring-1 ring-red-600/50 transition-all">
                      Create Account &amp; Join
                      <ArrowRight className="w-4 h-4 ml-2 transition-transform" />
                    </Button>
                  </Link>
                  <Link href={signInPath(here)} className="block">
                    <Button
                      variant="outline"
                      className="w-full h-11 bg-white border-gray-200 hover:border-gray-200 hover:bg-white text-gray-700 text-sm font-medium rounded-full shadow-sm transition-all"
                    >
                      I already have an account
                    </Button>
                  </Link>
                </div>
              )}
            </div>
          ) : null}
        </div>

        <p className="text-center text-xs text-gray-400 mt-6">
          Invited by mistake? You can safely ignore this invitation.
        </p>
      </div>
    </div>
  )
}
