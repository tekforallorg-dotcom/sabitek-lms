'use client'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useWhichPage } from '@/adaptive/which-page'
import { mainButton, plainLink, Title } from '@/adaptive/ui/parts'
import ConnectionProblem from '@/components/ui/ConnectionProblem'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { toast } from '@/components/ui/toast'
import { useAuth } from '@/hooks/useAuth'
import { answerOf, askServer } from '@/lib/ask-server'
import { initials } from '@/lib/instructor-home/plain'
import { fetchMyMembership } from '@/lib/my-membership'
import { roleName, STAFF_ROLES, type StaffRole } from '@/lib/permissions'
import { supabase } from '@/lib/supabase'
import TeamMemberActions from './TeamMemberActions'

interface Member {
  id: string
  role: string
  user: { id: string; full_name: string; email: string }
}
interface Invite {
  id: string
  role: string
  email: string | null
  status: string
  invite_url: string
}

const WHAT_THEY_DO: Record<StaffRole, string> = {
  institution_admin: 'Runs everything: the team, settings, programmes and reports',
  program_manager: 'Looks after programmes, cohorts, learners and reports',
  facilitator: 'Runs the cohorts they are put on: adds, approves and helps learners',
  instructor: 'Writes courses, and sees the learners on their own courses',
  viewer: 'Sees totals in the reports, and no names',
}
const ROLES = STAFF_ROLES.map((value) => ({ value, label: roleName(value), hint: WHAT_THEY_DO[value] }))
const field = 'min-h-12 w-full rounded-xl border border-gray-300 bg-white px-4 text-base text-gray-900 focus:border-red-600 focus:outline-none focus:ring-1 focus:ring-red-600'

/** One of our routes, as the person who is signed in. Throws with our own words when it says no. */
async function send<T>(path: string, method: string, body?: object): Promise<T> {
  const { data } = await supabase.auth.getSession()
  if (!data.session) throw new Error('Please sign in again.')
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
    body: body && JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(typeof json.error === 'string' ? json.error : 'That did not work. Please try again.')
  return (json.data ?? json) as T
}

/** Who works here, what each of them does, and asking somebody new. Managers read it; an admin changes it. */
export default function TeamPage() {
  const { user } = useAuth()
  const which = useWhichPage()
  const router = useRouter()
  // Part of the new pages: where those are off, the team is on the old dashboard.
  const off = which === 'old' || which === 'perhaps'
  useEffect(() => {
    if (off) router.replace('/institution/dashboard')
  }, [off, router])
  const [place, setPlace] = useState<{ id: string; admin: boolean } | null>(null)
  const [members, setMembers] = useState<Member[] | null>(null)
  const [invites, setInvites] = useState<Invite[]>([])
  const [failed, setFailed] = useState(false)
  const [asking, setAsking] = useState(false)
  const userId = user?.id

  const open = useCallback(async () => {
    setFailed(false)
    const { data } = await supabase.auth.getSession()
    if (!data.session) return setFailed(true)
    const mine = await answerOf<{ role: string; institution_id: string }>(() => fetchMyMembership(data.session!.access_token))
    if (mine.kind !== 'ok') return setFailed(true)
    const { institution_id: id, role } = mine.data
    const admin = role === 'institution_admin'
    setPlace({ id, admin })
    const [team, asked] = await Promise.all([
      askServer<{ members?: Member[] }>(`/api/institutions/${id}/members`),
      admin ? askServer<{ invites?: Invite[] }>(`/api/institutions/${id}/invites`) : null,
    ])
    if (team.kind !== 'ok') return setFailed(true)
    setMembers(team.data.members ?? [])
    if (asked?.kind === 'ok') setInvites((asked.data.invites ?? []).filter(({ status }) => status === 'ACTIVE'))
  }, [])

  useEffect(() => {
    if (userId && which === 'new') open()
  }, [userId, open, which])

  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link)
      toast.success('Link copied')
    } catch {
      toast.error(`Here is the link: ${link}`)
    }
  }
  const takeBack = async (invite: Invite) => {
    try {
      await send(`/api/institutions/${place!.id}/invites/${invite.id}`, 'DELETE')
      setInvites((all) => all.filter(({ id }) => id !== invite.id))
      toast.success('The invitation no longer works')
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  if (failed) return <ConnectionProblem title="We could not open your team." onRetry={open} />
  if (off || !place || !members) return <SabiPageLoader text="Opening your team..." />

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="mx-auto max-w-4xl px-4 pb-24 pt-8 sm:px-6 sm:pt-10 lg:px-8">
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <Title as="h1" size="text-4xl sm:text-5xl">Your team</Title>
          {place.admin && <button type="button" className={mainButton} onClick={() => setAsking(true)}>Invite somebody</button>}
        </div>

        {members.length === 0 ? (
          <p className="rounded-xl border border-gray-200 bg-white px-5 py-6 text-base text-gray-600 sm:px-8">Nobody is on your team yet.</p>
        ) : (
          <ul className="divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white">
            {members.map((member) => (
              <li key={member.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-8">
                <div className="flex min-w-0 items-center gap-4">
                  <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gray-200 text-base font-medium text-gray-900">{initials(member.user.full_name ?? '')}</span>
                  <div className="min-w-0">
                    <p className="break-words text-lg font-medium text-gray-900">{member.user.full_name || 'No name yet'}{member.user.id === userId && ' (you)'}</p>
                    <p className="break-all text-base text-gray-600">{member.user.email}</p>
                  </div>
                </div>
                {place.admin && member.user.id !== userId ? (
                  <TeamMemberActions
                    institutionId={place.id}
                    member={member}
                    roles={ROLES}
                    onChange={(role) => setMembers((team) => (role ? team!.map((one) => (one.id === member.id ? { ...one, role } : one)) : team!.filter(({ id }) => id !== member.id)))}
                  />
                ) : (
                  <span className="text-base text-gray-600">{roleName(member.role)}</span>
                )}
              </li>
            ))}
          </ul>
        )}

        {invites.length > 0 && (
          <section aria-labelledby="invited" className="mt-10">
            <div className="mb-4"><Title id="invited">Not accepted yet</Title></div>
            <ul className="divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white">
              {invites.map((invite) => (
                <li key={invite.id} className="flex flex-wrap items-center justify-between gap-x-6 px-5 py-4 sm:px-8">
                  <div className="min-w-0">
                    <p className="break-all text-lg font-medium text-gray-900">{invite.email || 'Anybody with the link'}</p>
                    <p className="text-base text-gray-600">{roleName(invite.role)}</p>
                  </div>
                  <div className="flex gap-6">
                    <button type="button" className={plainLink} onClick={() => copy(invite.invite_url)}>Copy link</button>
                    <button type="button" className={plainLink} onClick={() => takeBack(invite)}>Cancel<span className="sr-only"> the invitation for {invite.email}</span></button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
      {asking && <AskSomebody institutionId={place.id} copy={copy} onClose={() => setAsking(false)} onAsked={(invite) => setInvites((all) => [invite, ...all.filter(({ id }) => id !== invite.id)])} />}
    </div>
  )
}

function AskSomebody({ institutionId, copy, onAsked, onClose }: { institutionId: string; copy: (link: string) => void; onAsked: (invite: Invite) => void; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<StaffRole>('instructor')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [sent, setSent] = useState<{ link: string; byEmail: boolean } | null>(null)

  useEffect(() => {
    const dialog = box.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setProblem(null)
    try {
      const answer = await send<{ invite?: Invite; email_sent?: boolean }>(`/api/institutions/${institutionId}/invites`, 'POST', { role, email: email.trim() })
      if (answer.invite) onAsked(answer.invite)
      setSent({ link: answer.invite?.invite_url ?? '', byEmail: !!answer.email_sent })
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog ref={box} aria-labelledby="ask-somebody" onCancel={onClose} className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-xl border border-gray-200 bg-white p-0 backdrop:bg-black/50">
      <div className="px-5 py-6 sm:px-8 sm:py-8">
        <div className="mb-6 flex items-baseline justify-between gap-6">
          <Title id="ask-somebody">{sent ? 'Invitation ready' : 'Invite somebody'}</Title>
          <button type="button" className={plainLink} onClick={onClose}>Close</button>
        </div>
        {sent ? (
          <div role="status">
            <p className="text-base text-gray-900">{sent.byEmail ? `We sent it to ${email.trim()}.` : 'The email did not go out. Copy the link and send it to them yourself.'}</p>
            <p className="mt-2 text-base text-gray-600">Only {email.trim()} can use it.{role === 'facilitator' && ' Once they accept, open each cohort they will run and tick their name.'}</p>
            <button type="button" className={`${mainButton} mt-6`} onClick={() => copy(sent.link)}>Copy link</button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-5">
            <div>
              <label htmlFor="their-email" className="mb-2 block text-base font-medium text-gray-900">Their email address</label>
              <input id="their-email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} className={field} />
            </div>
            <div>
              <label htmlFor="their-role" className="mb-2 block text-base font-medium text-gray-900">What they will do</label>
              <select id="their-role" value={role} onChange={(event) => setRole(event.target.value as StaffRole)} className={field}>
                {ROLES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
              <p className="mt-2 text-base text-gray-600">{WHAT_THEY_DO[role]}.</p>
            </div>
            {problem && <p role="alert" className="text-base text-red-700">{problem}</p>}
            <button type="submit" disabled={busy} className={mainButton}>{busy ? 'Sending...' : 'Send invitation'}</button>
          </form>
        )}
      </div>
    </dialog>
  )
}
