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
  /** How many of them had this very message before. */
  before: number
}

export const LONGEST_MESSAGE = 2000
const SEEN_IN_SABITEK = 100

type Words = HomeSelected['words']
const count = (n: number, { one, many }: Words) => `${n} ${n === 1 ? one : many}`

/** Before it goes: who gets it, and how. */
export function asksFirst({ people, withEmail }: Reach, words: Words, message = ''): string {
  const without = people - withEmail
  const how =
    without === 0
      ? `${people === 1 ? 'It goes' : 'They get it'} by email and in Sabitek.`
      : withEmail === 0
        ? 'It is shown in Sabitek only, because there is no email address for them.'
        : `${withEmail} ${withEmail === 1 ? 'gets' : 'get'} it by email. ${without} ${without === 1 ? 'sees' : 'see'} it in Sabitek only, because we have no email address for them.`
  // The bell shows two lines of a notice.
  const cut = without > 0 && message.length > SEEN_IN_SABITEK ? ' In Sabitek only the beginning of it is shown.' : ''
  return `Send this to ${count(people, words)} now? ${how}${cut}`
}

/** After it went: how many have it, and what did not go as it should. `again`: there is something left to send. */
export function tells({ people, byEmail, inSabitek, failed, unknown, left, before }: Delivery, words: Words): { says: string; good: boolean; again: boolean } {
  const have = byEmail + inSabitek
  if (before === people && have === people) {
    return { says: 'They already had this very message today, so it was not sent again.', good: true, again: false }
  }
  const says = [
    have === 0
      ? 'No message has gone out yet.'
      : `Sent to ${have} of ${count(people, words)}${inSabitek === 0 ? ' by email' : byEmail === 0 ? ' in Sabitek' : `: ${byEmail} by email, ${inSabitek} in Sabitek only`}.`,
    left > 0 && `${left} ${left === 1 ? 'is' : 'are'} still to go.`,
    failed > 0 && `${failed} ${failed === 1 ? 'email' : 'emails'} did not go out.`,
    unknown > 0 && `We cannot tell if ${unknown} ${unknown === 1 ? 'email' : 'emails'} went out, so ${unknown === 1 ? 'it is' : 'they are'} not sent a second time.`,
    left + failed > 0 && 'Send it again to reach the rest. Nobody gets it twice.',
  ]
  return { says: says.filter(Boolean).join(' '), good: left + failed + unknown === 0, again: left + failed > 0 }
}
