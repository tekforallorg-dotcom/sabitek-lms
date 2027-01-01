import { createHmac, randomUUID } from 'node:crypto'
import { isClassEmail } from '@/lib/class-accounts'
import { EMAILS_AT_ONCE, sendCourseAnnouncementEmails } from '@/lib/email'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Delivery, Reach } from './announce'
import { addressesOf, courseFor, HomeError, type CourseRow, type Viewer } from './load.server'

/**
 * One message from an instructor to everybody on a course.
 *
 * Everybody is everybody the results page counts: enrolled, not deleted, and
 * not the instructor. There is no limit to how many. There used to be one of
 * 500, because each email was its own request, one after another, within the
 * time one request of ours may take. Now a hundred go in one, and when time
 * runs out the page is told how many are left and sends again.
 *
 * Sending again never writes to anybody twice. Each person's notice in Sabitek
 * has an id made from the message and the person, so the database lets it be
 * written once, and whoever writes it is the one who sends the email. What came
 * of the email is kept on the notice. The id is made with a secret: nobody who
 * knows the message can work it out, and put something else in its place first.
 */

/** Kept in the notice's `entity_type`. */
const STATE = {
  noMailbox: 'announcement_in_sabitek',
  /** Given to the mail service, or about to be. Without word of it, it stays so: it may have gone out. */
  sending: 'announcement_email_sending',
  sent: 'announcement_email_sent',
  failed: 'announcement_email_failed',
} as const

/** No new request to the mail service is begun after this long. The route may take a minute. */
const TIME = 35_000
const DAY = 86_400_000

interface Person {
  id: string
  email: string | null
  firstName: string
}

const mailbox = (email: string | null | undefined) => (email?.trim() && !isClassEmail(email) ? email.trim() : null)

async function peopleOn(course: CourseRow): Promise<Person[]> {
  const people = new Map<string, Person>()
  for (const { user_id, users } of await addressesOf(course)) {
    const name = (users.full_name ?? '').trim()
    people.set(user_id, { id: user_id, email: mailbox(users.email), firstName: name && !name.includes('@') ? name.split(/\s+/)[0] : 'there' })
  }
  return [...people.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
}

export async function reachOf(viewer: Viewer, courseId: string): Promise<Reach> {
  const people = await peopleOn(await courseFor(viewer, courseId))
  return { people: people.length, withEmail: people.filter((person) => person.email).length }
}

/** An id that is the same for the same message, day and person, and for nothing else. */
function noticeId(message: string, person: string): string {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set')
  const hash = createHmac('sha256', secret).update(`announcement:${message}:${person}`).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

export async function announce(
  viewer: Viewer,
  { courseId, message, day }: { courseId: string; message: string; day: string },
  now = Date.now
): Promise<Delivery> {
  const until = now() + TIME
  const course = await courseFor(viewer, courseId)
  const [people, me] = await Promise.all([
    peopleOn(course),
    supabaseAdmin.from('users').select('full_name, email').eq('id', viewer.userId).maybeSingle(),
  ])
  if (me.error) throw new Error(me.error.message)
  if (people.length === 0) throw new HomeError('Nobody has joined this course yet.', 400)

  const mark = JSON.stringify([course.id, day, message])
  const delivery: Delivery = { people: people.length, byEmail: 0, inSabitek: 0, failed: 0, unknown: 0, left: 0, before: 0 }

  for (let from = 0; from < people.length; from += EMAILS_AT_ONCE) {
    const some = people.slice(from, from + EMAILS_AT_ONCE)
    if (now() > until) {
      delivery.left = people.length - from
      break
    }
    try {
      await handTo(some)
    } catch (error) {
      console.error('announcement stopped:', error)
      // Nothing at all has happened: a fault, and said as one.
      if (from === 0) throw error
      delivery.left = people.length - from
      break
    }
  }
  return delivery

  async function handTo(some: Person[]) {
    const notices = new Map(some.map((person) => [noticeId(mark, person.id), person]))
    const ids = [...notices.keys()]
    const held = await supabaseAdmin.from('notifications').select('id, user_id, entity_type').in('id', ids)
    if (held.error) throw new Error(held.error.message)

    const mine: string[] = []
    const failedBefore: string[] = []
    for (const { id, user_id, entity_type } of held.data) {
      if (user_id !== notices.get(id)!.id) {
        // It should not be possible. Whatever it is, this person does not have the message.
        console.error('announcement: the notice', id, 'belongs to somebody else')
        delivery.failed++
      } else if (entity_type === STATE.sent || entity_type === STATE.noMailbox) {
        delivery.before++
        if (entity_type === STATE.sent) delivery.byEmail++
        else delivery.inSabitek++
      } else if (entity_type === STATE.failed) failedBefore.push(id)
      else delivery.unknown++
    }
    if (failedBefore.length > 0) {
      // Taken by one request only, if two ask at the same moment.
      const taken = await supabaseAdmin
        .from('notifications')
        .update({ entity_type: STATE.sending })
        .in('id', failedBefore)
        .eq('entity_type', STATE.failed)
        .select('id')
      if (taken.error) throw new Error(taken.error.message)
      mine.push(...taken.data.map(({ id }) => id))
      delivery.unknown += failedBefore.length - mine.length
    }

    const known = new Set(held.data.map(({ id }) => id))
    const fresh = ids.filter((id) => !known.has(id))
    if (fresh.length > 0) {
      const written = await supabaseAdmin
        .from('notifications')
        .upsert(
          fresh.map((id) => ({
            id,
            user_id: notices.get(id)!.id,
            type: 'announcement',
            title: `Announcement: ${course.title}`,
            body: message,
            href: '/dashboard',
            entity_type: notices.get(id)!.email ? STATE.sending : STATE.noMailbox,
          })),
          { onConflict: 'id', ignoreDuplicates: true }
        )
        .select('id')
      if (written.error) throw new Error(written.error.message)
      for (const { id } of written.data) {
        if (notices.get(id)!.email) mine.push(id)
        else delivery.inSabitek++
      }
      // Written by another request between our look and our turn: it is the one that sends.
      delivery.unknown += fresh.length - written.data.length
    }
    if (mine.length === 0) return

    const outcomes = await sendCourseAnnouncementEmails({
      // A new one each time: what is ours now has not gone out under another.
      key: `announcement-${randomUUID()}`,
      people: mine.map((id) => ({ to: notices.get(id)!.email!, firstName: notices.get(id)!.firstName })),
      courseTitle: course.title,
      instructorName: me.data?.full_name || 'Your instructor',
      message,
      replyTo: mailbox(me.data?.email) ?? undefined,
    })
    const whose = (outcome: string) => mine.filter((_, i) => outcomes[i] === outcome)
    for (const [state, done] of [[STATE.sent, whose('sent')], [STATE.failed, whose('failed')]] as const) {
      if (done.length === 0) continue
      const { error } = await supabaseAdmin.from('notifications').update({ entity_type: state }).in('id', done)
      // It stays "sending": said to be unknown next time, and not sent again.
      if (error) console.error('announcement outcome not kept:', error.message)
    }
    delivery.byEmail += whose('sent').length
    delivery.failed += whose('failed').length
    delivery.unknown += whose('unknown').length
  }
}

/** The day a message was first sent, as the page has it. Today, unless it was just before midnight. */
export function dayOfMessage(day: unknown, now = Date.now()): string {
  const today = new Date(now).toISOString().slice(0, 10)
  if (day === undefined) return today
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || Math.abs(Date.parse(day) - Date.parse(today)) > DAY) {
    throw new HomeError('Reload the page, then send it again.', 400)
  }
  return day
}
