'use client'
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { enter } from '@/lib/enter'
import { beginReset, leave } from '@/lib/leave'
import { RESET_PAGE, forgetRecoveryLink, recoveryLink } from '@/lib/recovery-link'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import Link from 'next/link'
import { Sparkles, Lock, Eye, EyeOff, CheckCircle, AlertCircle, Shield, KeyRound, ArrowRight } from 'lucide-react'
import SabiLoader, { SabiPageLoader } from '@/components/ui/SabiLoader'

const LINK = `${RESET_PAGE}/link`

/** Why the link cannot be used, and what to do about it. */
const WHY = {
  none: 'To choose a new password, ask for a link. We send it to your email.',
  expired: 'This link has been used already, or it is too old. Please ask for a new one.',
  other_browser: 'This link only works in the browser where you asked for it. Ask for a new link here, then open that one here too.',
  unsupported: 'This kind of link does not work here. Please ask for a new one.',
  other_link: 'Another password link was opened in this browser after this one, so this page was closed. This password was not changed. To change it, please ask for a new link.',
  busy: 'We could not check your link just now. Your link is still good. Please try again in a moment.',
}
type Why = keyof typeof WHY

/** Whose password it is, from the link and never from who is signed in here, and which reset. */
interface Opened {
  email: string
  id: string
}

async function checkLink(): Promise<Opened | { why: Why }> {
  const { link, problem, fresh } = recoveryLink()
  if (problem) return { why: problem }
  try {
    if (!link) {
      const res = await fetch(LINK, { cache: 'no-store' })
      const answer = await res.json()
      return res.ok ? answer : { why: answer.error === 'expired' ? 'none' : 'busy' }
    }
    // Loaded again before the first answer came: the link is spent, and what it
    // gave is on its way. `keepalive` lets that first request finish.
    const waits = fresh ? [0] : [0, 1000, 2500]
    beginReset()
    let why: Why = 'busy'
    for (const wait of waits) {
      await new Promise((resolve) => setTimeout(resolve, wait))
      const res = await fetch(LINK, {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(link),
      })
      const answer = await res.json()
      if (res.ok) {
        forgetRecoveryLink()
        return answer
      }
      why = answer.error in WHY ? answer.error : 'busy'
      if (why !== 'expired') break
    }
    // Still good when nobody could be asked; kept for another try.
    if (why !== 'busy') forgetRecoveryLink()
    return { why }
  } catch {
    return { why: 'busy' }
  }
}

const forgetLink = () => fetch(LINK, { method: 'DELETE', keepalive: true }).catch(() => undefined)

/** A link works once, so it is sent once, however often the page is drawn. */
let checking: ReturnType<typeof checkLink> | null = null

export default function ResetPasswordPage() {
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [opened, setOpened] = useState<Opened | null>(null)
  const [why, setWhy] = useState<Why | null>(null)

  const check = useCallback(async () => {
    setWhy(null)
    const answer = await (checking ??= checkLink())
    if ('why' in answer) setWhy(answer.why)
    else setOpened(answer)
  }, [])

  useEffect(() => {
    // Next keeps its own copy of the address; this takes the link out of that too.
    window.history.replaceState(null, '', RESET_PAGE)
    void check()
  }, [check])

  const tryAgain = () => {
    checking = null
    void check()
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (password !== confirmPassword) {
      setError('The two passwords are not the same.')
      return
    }

    if (password.length < 6) {
      setError('Use at least 6 letters or numbers.')
      return
    }

    setLoading(true)

    try {
      const res = await fetch(LINK, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, id: opened?.id }),
      })
      if (!res.ok) {
        const { error: problem } = await res.json()
        if (problem === 'expired' || problem === 'other_link') {
          setOpened(null)
          setPassword('')
          setConfirmPassword('')
          setWhy(problem)
        } else if (problem === 'weak') setError('That password is too easy to guess. Please choose a longer one.')
        else setError('Your password was not changed. Please try again.')
        setLoading(false)
        return
      }

      setSuccess(true)
      // Signed out everywhere by the change itself. This is for this computer,
      // where somebody else may still have been signed in.
      await leave(() => supabase.auth.signOut({ scope: 'local' }))
      setTimeout(() => enter('/auth/login'), 2000)
    } catch {
      setError('We could not reach Sabitek. Please check your internet and try again.')
      setLoading(false)
    }
  }

  if (!opened && !why) {
    return (
      <SabiPageLoader text="Checking your link..." />
    )
  }

  // No link that can be used
  if (why) {
    return (
      <div className="min-h-screen flex">
        {/* Left Side - Hero */}
        <div className="hidden lg:flex lg:w-1/2 bg-gray-900 relative overflow-hidden">
          <div className="relative z-10 flex flex-col justify-center px-12 xl:px-16">
            <Link href="/" className="inline-flex items-center gap-2 mb-12">
              <h1 className="text-3xl font-medium text-white">Sabitek</h1>
              <Sparkles className="w-6 h-6 text-red-500" />
            </Link>

            <h2 className="text-4xl xl:text-5xl font-medium text-white mb-6 leading-tight">
              New<br />
              <span className="text-red-600">
                Password
              </span>
            </h2>

            <p className="text-gray-400 text-lg max-w-md">
              The link in your email works once, and only for a short time. That keeps your account safe.
            </p>
          </div>
        </div>

        {/* Right Side - Error */}
        <div className="w-full lg:w-1/2 flex items-center justify-center px-6 py-12 bg-gray-50">
          <div className="w-full max-w-md">
            <Card className="border-0 shadow-sm rounded-xl overflow-hidden">
              <div className="h-2 bg-red-600" />
              <CardHeader className="space-y-4 pt-8 pb-4 text-center">
                <div className="mx-auto w-16 h-16 bg-red-100 rounded-xl flex items-center justify-center">
                  <AlertCircle className="w-8 h-8 text-red-600" />
                </div>
                <CardTitle className="text-2xl font-medium text-gray-900">{why === 'none' ? 'Choose a new password' : why === 'busy' ? 'Please try again' : why === 'other_link' ? 'This page was closed' : 'This link does not work'}</CardTitle>
                <CardDescription role="alert" className="text-gray-600">
                  {WHY[why]}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 px-6 pb-8">
                {why === 'busy' ? (
                  <Button onClick={tryAgain} className="w-full h-12 bg-red-600 hover:bg-red-700 text-white rounded-xl shadow-sm">
                    Try again
                  </Button>
                ) : (
                  <Link href="/auth/forgot-password" className="block">
                    <Button className="w-full h-12 bg-red-600 hover:bg-red-700 text-white rounded-xl shadow-sm">
                      Ask for a new link
                      <ArrowRight className="w-4 h-4 ml-2" />
                    </Button>
                  </Link>
                )}
                <Link href="/auth/login" className="block">
                  <Button variant="outline" className="w-full h-12 rounded-xl border-gray-200 hover:bg-gray-50">
                    Back to sign in
                  </Button>
                </Link>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    )
  }

  // Show success message
  if (success) {
    return (
      <div className="min-h-screen flex">
        {/* Left Side - Hero */}
        <div className="hidden lg:flex lg:w-1/2 bg-gray-900 relative overflow-hidden">
          <div className="relative z-10 flex flex-col justify-center px-12 xl:px-16">
            <Link href="/" className="inline-flex items-center gap-2 mb-12">
              <h1 className="text-3xl font-medium text-white">Sabitek</h1>
              <Sparkles className="w-6 h-6 text-red-500" />
            </Link>

            <h2 className="text-4xl xl:text-5xl font-medium text-white mb-6 leading-tight">
              Password<br />
              <span className="text-green-600">
                Updated!
              </span>
            </h2>

            <p className="text-gray-400 text-lg max-w-md">
              Your password has been successfully changed. Sign in with your new password.
            </p>
          </div>
        </div>

        {/* Right Side - Success */}
        <div className="w-full lg:w-1/2 flex items-center justify-center px-6 py-12 bg-gray-50">
          <div className="w-full max-w-md">
            <Card className="border-0 shadow-sm rounded-xl overflow-hidden">
              <div className="h-2 bg-green-600" />
              <CardHeader className="space-y-4 pt-8 pb-4 text-center">
                <div className="mx-auto w-16 h-16 bg-green-100 rounded-xl flex items-center justify-center">
                  <CheckCircle className="w-8 h-8 text-green-600" />
                </div>
                <CardTitle className="text-2xl font-medium text-gray-900">Password Updated!</CardTitle>
                <CardDescription className="text-gray-600">
                  Sign in with it now. Every other computer and phone has been signed out.
                </CardDescription>
              </CardHeader>
              <CardContent className="px-6 pb-8">
                <div className="flex justify-center">
                  <SabiLoader text="Opening sign in..." size="md" />
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    )
  }

  // Show password reset form
  return (
    <div className="min-h-screen flex">
      {/* Left Side - Hero (hidden on mobile) */}
      <div className="hidden lg:flex lg:w-1/2 bg-gray-900 relative overflow-hidden">
        <div className="relative z-10 flex flex-col justify-center px-12 xl:px-16">
          {/* Logo */}
          <Link href="/" className="inline-flex items-center gap-2 mb-12">
            <h1 className="text-3xl font-medium text-white">Sabitek</h1>
            <Sparkles className="w-6 h-6 text-red-500" />
          </Link>

          <h2 className="text-4xl xl:text-5xl font-medium text-white mb-6 leading-tight">
            Create Your<br />
            <span className="text-red-600">
              New Password
            </span>
          </h2>

          <p className="text-gray-400 text-lg mb-10 max-w-md">
            Choose a strong password to keep your account secure. We recommend using a mix of letters, numbers, and symbols.
          </p>

          {/* Features */}
          <div className="space-y-4 max-w-md">
            <div className="flex items-center gap-4 bg-white/5 rounded-xl p-4 border border-white/10">
              <div className="w-10 h-10 bg-green-600 rounded-xl flex items-center justify-center flex-shrink-0">
                <Shield className="w-5 h-5 text-white" />
              </div>
              <div>
                <h3 className="text-white font-medium text-sm">Stay Secure</h3>
                <p className="text-gray-400 text-xs">Use at least 6 characters</p>
              </div>
            </div>
            <div className="flex items-center gap-4 bg-white/5 rounded-xl p-4 border border-white/10">
              <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center flex-shrink-0">
                <KeyRound className="w-5 h-5 text-white" />
              </div>
              <div>
                <h3 className="text-white font-medium text-sm">Unique Password</h3>
                <p className="text-gray-400 text-xs">Don&apos;t reuse passwords from other sites</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right Side - Form */}
      <div className="w-full lg:w-1/2 flex items-center justify-center px-6 py-12 bg-gray-50">
        <div className="w-full max-w-md">
          {/* Mobile Logo */}
          <div className="text-center mb-8 lg:hidden">
            <Link href="/" className="inline-flex items-center gap-2 justify-center">
              <h1 className="text-3xl font-medium text-gray-900">Sabitek</h1>
              <Sparkles className="w-6 h-6 text-red-500" />
            </Link>
          </div>

          <Card className="border-0 shadow-sm rounded-xl overflow-hidden">
            <div className="h-2 bg-red-600" />
            <CardHeader className="space-y-2 pt-8 pb-4 text-center">
              <div className="mx-auto w-14 h-14 bg-red-100 rounded-xl flex items-center justify-center mb-2">
                <KeyRound className="w-7 h-7 text-red-600" />
              </div>
              <CardTitle className="text-2xl font-medium text-gray-900">Reset Your Password</CardTitle>
              <CardDescription className="text-gray-600">
                You are changing the password for<br />
                <strong className="font-medium text-gray-900 break-all">{opened?.email}</strong>
              </CardDescription>
            </CardHeader>
            <CardContent className="px-6 pb-8">
              <form onSubmit={handleSubmit} className="space-y-5">
                {error && (
                  <div role="alert" className="bg-red-50 border border-red-100 text-red-600 px-4 py-3 rounded-xl text-sm flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    {error}
                  </div>
                )}

                <div className="space-y-2">
                  <label htmlFor="password" className="text-sm font-medium text-gray-700">
                    New Password
                  </label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
                    <Input
                      id="password"
                      autoComplete="new-password"
                      type={showPassword ? 'text' : 'password'}
                      placeholder="Enter new password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      disabled={loading}
                      minLength={6}
                      className="h-12 pl-10 pr-10 rounded-xl border-gray-200 focus:border-red-500 focus:ring-red-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                    >
                      {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  <label htmlFor="confirmPassword" className="text-sm font-medium text-gray-700">
                    Confirm Password
                  </label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
                    <Input
                      id="confirmPassword"
                      autoComplete="new-password"
                      type={showConfirmPassword ? 'text' : 'password'}
                      placeholder="Confirm new password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      required
                      disabled={loading}
                      minLength={6}
                      className="h-12 pl-10 pr-10 rounded-xl border-gray-200 focus:border-red-500 focus:ring-red-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                    >
                      {showConfirmPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                    </button>
                  </div>
                </div>

                <Button
                  type="submit"
                  className="w-full h-12 bg-red-600 hover:bg-red-700 text-white font-medium rounded-xl shadow-sm"
                  disabled={loading}
                >
                  {loading ? (
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      Updating Password...
                    </div>
                  ) : (
                    'Update Password'
                  )}
                </Button>

                <p className="text-center text-sm text-gray-600">
                  Not your account?{' '}
                  <button
                    type="button"
                    onClick={async () => {
                      await forgetLink()
                      enter('/auth/login')
                    }}
                    className="text-red-600 hover:text-red-700 cursor-pointer"
                  >
                    Go to sign in
                  </button>
                </p>
              </form>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}
