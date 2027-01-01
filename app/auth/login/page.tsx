'use client'
import { completeSignInName } from '@/lib/class-accounts'
import { useState, useEffect } from 'react'
import { endReset } from '@/lib/leave'
import { rememberReturnPath } from '@/lib/post-auth-redirect'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import Link from 'next/link'
import { useAuth } from '@/hooks/useAuth'
import { supabase } from '@/lib/supabase'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  AuthShell,
  AuthCard,
  AuthDivider,
  authInputClass,
  authPrimaryBtnClass,
} from '@/components/auth/AuthShell'
import { Mail, Lock, ArrowRight, Building2, Award, Users, AlertCircle } from 'lucide-react'

const loginSchema = z.object({
  // An email address, or a school sign-in name such as amina.bello@gss-wuse.
  email: z
    .string()
    .min(1, 'Enter your email or school sign-in name')
    .refine((typed) => z.string().email().safeParse(completeSignInName(typed)).success, {
      message: 'Enter an email address, or a school sign-in name like amina.bello@your-school',
    }),
  password: z.string().min(1, 'Password is required').min(6, 'Password must be at least 6 characters'),
})

type LoginInput = z.infer<typeof loginSchema>

export default function LoginPage() {
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [publicSignupOpen, setPublicSignupOpen] = useState(false)
  const { signIn } = useAuth()

  // Pages that need an account link here with ?redirect=/where/they/were.
  // Remember it so sign-in can send the person back there.
  // Sent here because the account was closed (middleware.ts): say so, and end
  // what is left of the session on this computer.
  const [closed, setClosed] = useState(false)
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has('closed')) return
    setClosed(true)
    endReset()
    void supabase.auth.signOut({ scope: 'local' })
  }, [])

  useEffect(() => {
    rememberReturnPath(new URLSearchParams(window.location.search).get('redirect'))
  }, [])

  // Ask the gate endpoint whether public signup is open, so the footer
  // link matches reality. Fail closed = show "Request Access".
  useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const res = await fetch('/api/auth/signup-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        })
        const json = await res.json()
        const decision = json.data || json
        if (!cancelled) {
          setPublicSignupOpen(decision?.allowed === true && decision?.reason === 'public_open')
        }
      } catch {
        if (!cancelled) setPublicSignupOpen(false)
      }
    }
    run()
    return () => { cancelled = true }
  }, [])

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
  })

  const onSubmit = async (data: LoginInput) => {
    setIsLoading(true)
    setError(null)

    const result = await signIn(completeSignInName(data.email), data.password)

    if (result.error) {
      setError(result.error.message)
    }
    if (result.error || result.stayed) setIsLoading(false)
    // Signed in: the button stays busy until the next page is there.
  }

  return (
    <AuthShell
      eyebrow="Welcome back"
      titleTop="Sign in to"
      titleAccent="your workspace."
      description="Your institution workspace, built for educators, administrators, and learners."
      features={[
        { icon: Building2, title: 'Institutions & NGOs', desc: 'Run programs and cohorts at scale' },
        { icon: Award, title: 'Training Centers', desc: 'Publish structured tracks and credentials' },
        { icon: Users, title: 'Verified Instructors', desc: 'Approved subject experts, teaching with rigor' },
      ]}
      mobileSubtitle="Sign in to your workspace"
      footer={
        <>
          By signing in, you agree to our{' '}
          <Link href="/terms" className="text-red-500 hover:text-red-600">
            Terms of Service
          </Link>{' '}
          and{' '}
          <Link href="/privacy" className="text-red-500 hover:text-red-600">
            Privacy Policy
          </Link>
        </>
      }
    >
      <AuthCard
        title="Sign"
        titleAccent="in"
        description="Enter your email and password"
      >
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
          {closed && !error && (
            <p role="alert" className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-base text-gray-900">
              This account is closed. If that is a mistake, ask your school to open it again.
            </p>
          )}
          {error && (
            <div role="alert" className="bg-red-50 text-red-600 p-4 rounded-xl text-sm border border-red-100 flex items-start gap-3">
              <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-1" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-2">
            <label htmlFor="email" className="text-sm font-medium text-gray-700">Email or school sign-in name</label>
            <div className="relative">
              <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-gray-400" />
              <Input
                {...register('email')}
                id="email"
                aria-invalid={!!errors.email}
                aria-describedby={errors.email ? 'email-error' : undefined}
                type="text"
                inputMode="email"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="name@example.com or amina.bello@your-school"
                className={authInputClass}
              />
            </div>
            {errors.email && <p id="email-error" role="alert" className="text-red-500 text-sm">{errors.email.message}</p>}
          </div>

          <div className="space-y-2">
            <label htmlFor="password" className="text-sm font-medium text-gray-700">Password</label>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-gray-400" />
              <Input
                {...register('password')}
                id="password"
                aria-invalid={!!errors.password}
                aria-describedby={errors.password ? 'password-error' : undefined}
                type="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                className={authInputClass}
              />
            </div>
            {errors.password && <p id="password-error" role="alert" className="text-red-500 text-sm">{errors.password.message}</p>}
          </div>

          <div className="flex items-center justify-end">
            <Link
              href="/auth/forgot-password"
              className="text-sm text-red-500 hover:text-red-600 font-medium"
            >
              Forgot password?
            </Link>
          </div>

          <Button type="submit" disabled={isLoading} className={authPrimaryBtnClass}>
            {isLoading ? (
              <span className="flex items-center justify-center gap-2">
                <span className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                Signing in...
              </span>
            ) : (
              <span className="flex items-center justify-center gap-2">
                Sign In
                <ArrowRight className="w-4 h-4 transition-transform" />
              </span>
            )}
          </Button>

          <AuthDivider />

          <div className="text-center">
            {publicSignupOpen ? (
              <p className="text-sm text-gray-600">
                Don&apos;t have an account?{' '}
                <Link href="/auth/register" className="text-red-500 hover:text-red-600 font-medium">
                  Sign up for free
                </Link>
              </p>
            ) : (
              <p className="text-sm text-gray-600">
                New to Sabitek?{' '}
                <Link href="/request-access" className="text-red-500 hover:text-red-600 font-medium">
                  Get Started
                </Link>
              </p>
            )}
          </div>
        </form>
      </AuthCard>
    </AuthShell>
  )
}
