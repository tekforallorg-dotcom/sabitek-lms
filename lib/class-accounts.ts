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

/**
 * True for a class-list account's stored email. Never send mail to one. The
 * whole domain is reserved, with or without a school in front of it; the
 * database uses the same rule (is_class_email in 20261219_class_accounts.sql).
 */
export function isClassEmail(email: string | null | undefined): boolean {
  return !!email && /@([a-z0-9-]+\.)*class\.sabitek\.app$/.test(email.trim().toLowerCase())
}

/** What the pupil sees and types: `amina.bello@gss-wuse`. Other emails are returned unchanged. */
export function displaySignInName(email: string): string {
  const lower = email.trim().toLowerCase()
  return isClassEmail(lower) ? lower.slice(0, -(CLASS_EMAIL_DOMAIN.length + 1)) : email
}

/**
 * Turn what was typed into the sign-in box into the stored email. A school
 * sign-in name has no dot after the @ (`amina.bello@gss-wuse`), which no
 * address on the public internet looks like, so the two do not get confused.
 * (An address on a private network with a one-word host, `person@intranet`,
 * would be read as a school sign-in name. Sabitek accounts are made with
 * public addresses, so none exists.)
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

type Separator = ',' | ';' | '\t'

/**
 * One line of a CSV or pasted table as cells. Quotes keep a separator inside a
 * cell. `separators` says what separates cells on this line.
 */
function splitCells(line: string, separators: readonly Separator[]): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell.trim() === '') quoted = true
    else if ((separators as readonly string[]).includes(ch)) {
      cells.push(cell)
      cell = ''
    } else cell += ch
  }
  cells.push(cell)
  return cells.map((value) => value.replace(/\s+/g, ' ').trim())
}

/**
 * What separates the cells of one line. A line with a tab in it came from a
 * spreadsheet: only tabs separate, and a comma is part of a cell ("12 Allen
 * Road, Ikeja"). Otherwise commas and semicolons do.
 */
function separatorsOf(line: string): readonly Separator[] {
  return line.includes('\t') ? ['\t'] : [',', ';']
}

/**
 * Name headings, matched against the WHOLE cell. "Other names" is a name
 * column; "Mother Phone" is not, though it contains "other".
 *
 * A heading with the word "name" in it (or "Surname") is enough to make its
 * line a heading row. The bare words ("First", "Last", "Other") are read as
 * headings beside one of those, or as the pair "First" and "Last" together.
 */
const FIRST_NAME_HEADING = /^(first|given|fore|christian)( ?names?)?$/i
const OTHER_NAMES_HEADING = /^(other|middle)( ?names?)?$/i
const LAST_NAME_HEADING = /^((last|family)( ?names?)?|sur ?names?)$/i
const FULL_NAME_HEADING = /^(((pupil|student|learner)'?s? ?)?(full ?)?names?|names? of (the )?(pupil|student|learner)s?)$/i
const isNameHeading = (cell: string) =>
  FIRST_NAME_HEADING.test(cell) || OTHER_NAMES_HEADING.test(cell) || LAST_NAME_HEADING.test(cell) || FULL_NAME_HEADING.test(cell)
/** A heading that could not be anything but a name heading: it says "name". */
const isClearNameHeading = (cell: string) => isNameHeading(cell) && /name/i.test(cell)
/** A line is a heading row when a cell says "name", or when it has both a first-name and a last-name heading. */
const isHeadingRow = (cells: string[]) =>
  cells.some(isClearNameHeading) || (cells.some((cell) => FIRST_NAME_HEADING.test(cell)) && cells.some((cell) => LAST_NAME_HEADING.test(cell)))
/** A row number at the start of a line: `1`, `12.`, `3)`. Up to four digits, not starting with 0: `0803` is the start of a phone number. */
const SERIAL_CELL = /^[1-9]\d{0,3}[.)]?$/
/** A name has a letter in it. A phone number, a date or a row number does not. */
const hasLetter = (text: string) => /\p{L}/u.test(text)

export interface ParsedClassList {
  rows: ClassListRow[]
  /** Lines that could not be read as a pupil. Nothing is created for them. */
  unreadable: string[]
  /** The heading row names two columns as the same kind of name, so nothing was read. */
  unclearHeadings: boolean
  /** Names longer than 60 characters, shown as they will be used. */
  shortened: string[]
  tooMany: boolean
}

/**
 * Read a pasted or uploaded class list, one pupil per line.
 *
 * Without a header row:
 *
 *     Amina Bello            first word is the first name, the rest the last name
 *     Amina,Bello            (also tab or semicolon; "Bello, Jr" in quotes keeps its comma)
 *     1,Amina,Bello          a row number in front is ignored
 *
 * With a header row, the columns are taken by their headings, wherever they
 * are, and other columns (S/N, sex, class) are ignored:
 *
 *     S/N,Surname,Other names,Sex
 *     1,Bello,Amina,F
 *
 * A line with more than two name cells and no header to say which is which is
 * reported as unreadable instead of being guessed at.
 */
export function parseClassList(text: string): ParsedClassList {
  // Lines are not trimmed as a whole: in a pasted spreadsheet a line can begin with an empty
  // cell (a blank row number), and trimming it away would shift every column. Cells are trimmed.
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim() !== '')

  const rows: ClassListRow[] = []
  const unreadable: string[] = []
  const shortened: string[] = []
  let tooMany = false

  // Which columns hold the names, when the first line is a heading row: a line with at
  // least one cell that is exactly a name heading. Other columns may be called anything.
  let columns: { first: number; last: number; full: number } | null = null
  let start = 0
  let unclearHeadings = false
  // With a heading row, its separator is the register's: every line is split the same way, and a
  // line with more cells than there are headings has a stray separator in it and is not guessed at.
  let headed: { separators: readonly Separator[]; width: number } | null = null
  if (lines.length > 0) {
    const cells = splitCells(lines[0], separatorsOf(lines[0]))
    if (isHeadingRow(cells)) {
      headed = { separators: separatorsOf(lines[0]), width: cells.length }
      start = 1
      const where = (heading: RegExp) => cells.map((cell, index) => (heading.test(cell) ? index : -1)).filter((index) => index >= 0)
      const firsts = where(FIRST_NAME_HEADING)
      const others = where(OTHER_NAMES_HEADING)
      const lasts = where(LAST_NAME_HEADING)
      const fulls = where(FULL_NAME_HEADING)
      if (firsts.length > 1 || lasts.length > 1 || fulls.length > 1) {
        // Two columns headed as the same kind of name: which one is meant cannot be known.
        unclearHeadings = true
      } else if (lasts.length === 1) {
        // A last-name column, and with it the first name: "First name" if there is one; else a
        // plain "Name" column (as in Name, Surname); else "Other names" (as in Surname, Other names).
        columns = { first: firsts[0] ?? fulls[0] ?? others[0] ?? -1, last: lasts[0], full: -1 }
      } else if (firsts.length === 1 && fulls.length === 1) {
        // "First name" and "Name" with no last-name column: is "Name" the last name, or the whole name?
        unclearHeadings = true
      } else if (firsts.length === 1) {
        columns = { first: firsts[0], last: -1, full: -1 }
      } else if (fulls.length === 1) {
        // One column with the whole name. A "Middle name" column beside it is not needed.
        columns = { first: -1, last: -1, full: fulls[0] }
      } else {
        // Only "Other names" or "Middle name": not enough to name a pupil.
        unclearHeadings = true
      }
    }
  }

  const fromWords = (value: string): [string, string] => {
    const words = value.replace(/^\d+[.)]?\s+/, '').split(' ')
    return [words[0] ?? '', words.slice(1).join(' ')]
  }

  for (const line of lines.slice(start)) {
    const cells = splitCells(line, headed ? headed.separators : separatorsOf(line))
    let firstName = ''
    let lastName = ''
    let readable = !unclearHeadings && !(headed && cells.length > headed.width)

    if (!readable) {
      // Nothing is read from a register whose headings are unclear.
    } else if (columns) {
      if (columns.first >= 0 || columns.last >= 0) {
        firstName = columns.first >= 0 ? (cells[columns.first] ?? '') : ''
        lastName = columns.last >= 0 ? (cells[columns.last] ?? '') : ''
        // Only one of the two columns exists, or one is blank on this line: use what is there.
        if (!firstName && lastName) [firstName, lastName] = fromWords(lastName)
      } else {
        ;[firstName, lastName] = fromWords(cells[columns.full] ?? '')
      }
    } else {
      // No header. A row number in front is not a name.
      const named = cells.length > 1 && SERIAL_CELL.test(cells[0]) ? cells.slice(1) : cells
      while (named.length > 1 && named[named.length - 1] === '') named.pop()
      if (named.length === 1) [firstName, lastName] = fromWords(named[0])
      else if (named.length === 2) [firstName, lastName] = named
      else readable = false
    }

    // Each part of a name must have a letter in it. A phone number in a name column is not a name.
    if (!readable || !firstName || !hasLetter(firstName) || (lastName !== '' && !hasLetter(lastName))) {
      unreadable.push(line.trim().slice(0, 80))
      continue
    }
    if (rows.length >= MAX_CLASS_LIST_ROWS) {
      tooMany = true
      continue
    }
    const row = { firstName: tidy(firstName), lastName: tidy(lastName) }
    if (firstName.length > MAX_NAME_LENGTH || lastName.length > MAX_NAME_LENGTH) shortened.push(fullName(row))
    rows.push(row)
  }

  return { rows, unreadable, unclearHeadings, shortened, tooMany }
}

/**
 * The name a pupil is listed under, used to spot a pupil who is already in the
 * class. Each part is at most 60 characters; the two together are not cut again.
 */
export function fullName(row: ClassListRow): string {
  return `${tidy(row.firstName)} ${tidy(row.lastName)}`.trim()
}

/** A name in the one form used to compare names: spaces tidied, lower-cased. Stored with each class account. */
export function nameKey(name: string): string {
  return name.replace(/\s+/g, ' ').trim().toLowerCase()
}

export function sameName(a: string, b: string): boolean {
  return nameKey(a) === nameKey(b)
}

/**
 * One cell of a CSV file that a teacher will open in a spreadsheet. A pupil
 * can edit their own display name, and a spreadsheet runs a cell that starts
 * with = + - or @ as a formula, in a file that holds other pupils' passwords.
 * Such a cell gets an apostrophe in front, which makes it plain text.
 */
export function csvCell(value: string): string {
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return `"${text.replace(/"/g, '""')}"`
}

/**
 * Words for starting passwords: short, common, easy to spell and to read aloud
 * in a classroom. 200 words; three of them plus three digits gives 7.2 billion
 * possibilities. Sign-in names can be worked out from a class register, so the
 * password is what stands between a guesser and a pupil's account. The sign-in
 * service limits tries per address; even with that limit raised for a school,
 * working through this many takes one address many years.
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
  return `${word()}-${word()}-${word()}-${100 + pick(900)}`
}
