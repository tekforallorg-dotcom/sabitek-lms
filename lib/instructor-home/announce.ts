import type { HomeSelected } from './types'

/** What the announcement route says, and how the page puts it. Shared by both and by the tests. */

export interface Reach {
  /** Everybody the message is for: the learners the results page counts. */
  people: number
  /** Of these, the ones with an email address. The others see it in Sabitek only. */
  withEmail: number
}

export interface Delivery {
  people: number
  /** Emails that the mail service has taken, now or the last time the same message was sent. */
  byEmail: number
  /** Has no email address, and has it in Sabitek. */
  inSabitek: number
  /** Emails that did not go out. Sending again tries these, and only these. */
  failed: number
  /** Nobody can say whether these went out. They are not sent again. */
  unknown: number
  /** Not reached yet: there was no time. Sending again goes on from here. */
  left: number
  /** Of those who have it, by email or in Sabitek: how many had it before this time. */
  before: number
}

export const LONGEST_MESSAGE = 2000

type Words = HomeSelected['words']
const count = (n: number, { one, many }: Words) => `${n} ${n === 1 ? one : many}`

/** Above the field. `reach` is null until it is known, and then nothing is promised about emails. */
export function goesTo(reach: Reach | null): string {
  const replies = ' Replies come to your email.'
  if (!reach) return 'It goes to everybody on this course.'
  const without = reach.people - reach.withEmail
  if (without === 0) return `It goes to everybody on this course, by email and in Sabitek.${replies}`
  if (reach.withEmail === 0) return 'It goes to everybody on this course, in Sabitek. Nobody here has an email address.'
  return `It goes to everybody on this course: ${reach.withEmail} by email and in Sabitek, and ${without} in Sabitek only, because ${without === 1 ? 'that one has' : 'they have'} no email address.${replies}`
}

/** Before it goes: who gets it, and how. */
export function asksFirst({ people, withEmail }: Reach, words: Words): string {
  const without = people - withEmail
  const how =
    without === 0
      ? `${people === 1 ? 'It goes' : 'They get it'} by email and in Sabitek.`
      : withEmail === 0
        ? 'It is shown in Sabitek only, because there is no email address for them.'
        : `${withEmail} ${withEmail === 1 ? 'gets' : 'get'} it by email. ${without} ${without === 1 ? 'sees' : 'see'} it in Sabitek only, because we have no email address for them.`
  return `Send this to ${count(people, words)} now? ${how}`
}

/** After it went: how many have it, and what did not go as it should. `again`: there is something left to send. */
export function tells({ people, byEmail, inSabitek, failed, unknown, left, before }: Delivery, words: Words): { says: string; good: boolean; again: boolean } {
  const have = byEmail + inSabitek
  const now = have - before
  const all = count(people, words)
  const how = inSabitek === 0 ? ' by email' : byEmail === 0 ? ' in Sabitek' : `: ${byEmail} by email, ${inSabitek} in Sabitek only`
  const sent =
    have === 0
      ? 'No message has gone out yet.'
      : before === 0
        ? `Sent to ${have} of ${all}${how}.`
        : now === 0
          ? have === people
            ? 'They already had this very message today, so it was not sent again.'
            : `Nobody new has it. ${have} of ${all} had it already.`
          : `Sent to ${now} more now. ${before} had it already, so ${have} of ${all} have it${how}.`
  const says = [
    sent,
    left > 0 && `${left} ${left === 1 ? 'is' : 'are'} still to go.`,
    failed > 0 && `${failed} ${failed === 1 ? 'message' : 'messages'} did not go out.`,
    unknown > 0 && `We cannot tell if ${unknown} ${unknown === 1 ? 'email' : 'emails'} went out, so ${unknown === 1 ? 'it is' : 'they are'} not sent a second time.`,
    left + failed > 0 && 'Send it again to reach the rest. Nobody gets it twice.',
  ]
  return { says: says.filter(Boolean).join(' '), good: left + failed + unknown === 0, again: left + failed > 0 }
}
