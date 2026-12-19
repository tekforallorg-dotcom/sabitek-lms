/**
 * Class-list accounts: pupils who have no email address of their own.
 *
 * A school uploads a class list and Sabitek makes one account per pupil. The
 * pupil signs in with a name built from their own name and the school:
 *
 *     amina.bello@gss-wuse
 *
 * Underneath, the sign-in service needs something shaped like an email, so the
 * account is stored as `amina.bello@gss-wuse.class.sabitek.app`. No mailbox
 * exists there and nothing may ever be sent to it (see `isClassEmail`).
 *
 * Every pupil still has their own account, so each lesson, quiz and certificate
 * is recorded against that one pupil.
 */

/** Everything under this domain is a class-list account. Nothing else uses it. */
export const CLASS_EMAIL_DOMAIN = 'class.sabitek.app'

const MAX_NAME_PART = 24
const MAX_SCHOOL_PART = 40

/** Lower-case letters and digits only: accents dropped, everything else removed. */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/**
 * `amina.bello` from "Amina" and "Bello". Spaces, hyphens and apostrophes inside
 * a name are dropped ("Mary Jane" + "O'Neil" gives `maryjane.oneil`). A name
 * with no Latin letters at all falls back to `pupil`.
 */
export function signInNameBase(firstName: string, lastName: string): string {
  const first = plain(firstName).slice(0, MAX_NAME_PART)
  const last = plain(lastName).slice(0, MAX_NAME_PART)
  if (first && last) return `${first}.${last}`
  return first || last || 'pupil'
}

/** The school's part of the sign-in name, from the institution's slug. */
export function schoolPart(institutionSlug: string): string {
  const part = institutionSlug
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SCHOOL_PART)
    .replace(/-+$/g, '')
  return part || 'school'
}

/** The stored email for a pupil. `number` above 1 is added for a second pupil with the same name. */
export function classEmail(base: string, number: number, school: string): string {
  return `${base}${number > 1 ? number : ''}@${school}.${CLASS_EMAIL_DOMAIN}`
}

/** True for a class-list account's stored email. Never send mail to one. */
export function isClassEmail(email: string | null | undefined): boolean {
  return !!email && email.trim().toLowerCase().endsWith(`.${CLASS_EMAIL_DOMAIN}`)
}

/** What the pupil sees and types: `amina.bello@gss-wuse`. Other emails are returned unchanged. */
export function displaySignInName(email: string): string {
  const lower = email.trim().toLowerCase()
  return isClassEmail(lower) ? lower.slice(0, -(CLASS_EMAIL_DOMAIN.length + 1)) : email
}

/**
 * Turn what was typed into the sign-in box into the stored email. A school
 * sign-in name has no dot after the @ (`amina.bello@gss-wuse`), which no real
 * email address can look like, so the two never get confused.
 */
export function completeSignInName(typed: string): string {
  const text = typed.trim()
  if (/^[^@\s]+@[a-z0-9-]+$/i.test(text)) return `${text.toLowerCase()}.${CLASS_EMAIL_DOMAIN}`
  return text
}

export interface ClassListRow {
  firstName: string
  lastName: string
}

export const MAX_CLASS_LIST_ROWS = 300
const MAX_NAME_LENGTH = 60

function tidy(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH)
}

/**
 * Read a pasted or uploaded class list. One pupil per line, in any of:
 *
 *     Amina Bello
 *     Amina,Bello            (also tab or semicolon)
 *     first name,last name   (a header row is recognised and skipped;
 *     Bello,Amina             a header saying "last" first swaps the columns)
 *
 * With no separator, the first word is the first name and the rest the last name.
 */
export function parseClassList(text: string): { rows: ClassListRow[]; unreadable: string[]; tooMany: boolean } {
  const lines = text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  const rows: ClassListRow[] = []
  const unreadable: string[] = []
  let lastNameFirst = false
  let tooMany = false

  lines.forEach((line, index) => {
    const cells = line.split(/[,;\t]/).map((cell) => tidy(cell.replace(/^"|"$/g, '')))
    const hasColumns = cells.length > 1

    if (index === 0 && hasColumns && /name|surname/i.test(line) && cells.every((cell) => /name|surname|^s\/?n$|^no\.?$/i.test(cell))) {
      lastNameFirst = /last|surname|family/i.test(cells[0])
      return
    }

    let firstName: string
    let lastName: string
    if (hasColumns) {
      const filled = cells.filter(Boolean)
      ;[firstName, lastName] = lastNameFirst ? [filled[1] ?? '', filled[0] ?? ''] : [filled[0] ?? '', filled[1] ?? '']
    } else {
      const words = tidy(line).split(' ')
      firstName = words[0] ?? ''
      lastName = words.slice(1).join(' ')
    }

    if (!firstName || !/\p{L}/u.test(firstName + lastName)) {
      unreadable.push(line.slice(0, 80))
      return
    }
    if (rows.length >= MAX_CLASS_LIST_ROWS) {
      tooMany = true
      return
    }
    rows.push({ firstName, lastName })
  })

  return { rows, unreadable, tooMany }
}

/** The name a pupil is listed under, used to spot a pupil who is already in the class. */
export function fullName(row: ClassListRow): string {
  return tidy(`${row.firstName} ${row.lastName}`)
}

export function sameName(a: string, b: string): boolean {
  return tidy(a).toLowerCase() === tidy(b).toLowerCase()
}

/**
 * Words for starting passwords: short, common, easy to spell and to read aloud
 * in a classroom. 200 words, two of them plus three digits gives 36 million
 * possibilities, and the sign-in service limits how fast anyone can guess.
 */
export const PASSWORD_WORDS = [
  'apple', 'arrow', 'baker', 'banana', 'basket', 'beach', 'bell', 'berry', 'bird', 'blue',
  'boat', 'book', 'bottle', 'box', 'bread', 'bridge', 'bright', 'brush', 'bucket', 'butter',
  'button', 'cabin', 'camel', 'candle', 'canoe', 'card', 'carpet', 'carrot', 'castle', 'chair',
  'chalk', 'cherry', 'circle', 'city', 'clock', 'cloud', 'coast', 'cocoa', 'coin', 'comet',
  'coral', 'corn', 'cotton', 'crayon', 'cup', 'daisy', 'dance', 'desert', 'desk', 'dolphin',
  'door', 'dream', 'drum', 'eagle', 'earth', 'engine', 'evening', 'falcon', 'farm', 'feather',
  'fence', 'field', 'finger', 'fish', 'flag', 'flower', 'flute', 'forest', 'fountain', 'fox',
  'friend', 'frog', 'garden', 'gate', 'giraffe', 'glass', 'globe', 'gold', 'grape', 'grass',
  'green', 'guitar', 'hammer', 'harbor', 'hat', 'hill', 'honey', 'horse', 'house', 'island',
  'jacket', 'jungle', 'kettle', 'key', 'kite', 'kitten', 'ladder', 'lake', 'lamp', 'leaf',
  'lemon', 'letter', 'light', 'lion', 'lizard', 'mango', 'map', 'maple', 'market', 'meadow',
  'melon', 'mirror', 'monkey', 'moon', 'morning', 'mountain', 'music', 'needle', 'nest', 'number',
  'ocean', 'olive', 'onion', 'orange', 'orbit', 'paddle', 'page', 'paint', 'palm', 'panda',
  'paper', 'parrot', 'path', 'peach', 'pearl', 'pencil', 'pepper', 'piano', 'picture', 'pillow',
  'planet', 'plate', 'pocket', 'pond', 'pumpkin', 'puzzle', 'rabbit', 'radio', 'rain', 'rainbow',
  'ribbon', 'rice', 'river', 'road', 'robot', 'rocket', 'roof', 'rope', 'rose', 'saddle',
  'sail', 'sand', 'school', 'sea', 'shadow', 'sheep', 'shell', 'ship', 'silver', 'sky',
  'smile', 'snow', 'spoon', 'spring', 'square', 'star', 'stone', 'storm', 'street', 'sugar',
  'summer', 'sun', 'table', 'tiger', 'tomato', 'tower', 'train', 'tree', 'tulip', 'turtle',
  'valley', 'village', 'violin', 'wagon', 'water', 'whale', 'wheel', 'window', 'yellow', 'zebra',
] as const

/**
 * A starting password such as `mango-river-482`. `pick(n)` must return a whole
 * number from 0 up to but not including n, from a secure source.
 */
export function startingPassword(pick: (n: number) => number): string {
  const word = () => PASSWORD_WORDS[pick(PASSWORD_WORDS.length)]
  return `${word()}-${word()}-${100 + pick(900)}`
}
