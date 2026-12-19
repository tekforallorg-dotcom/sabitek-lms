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
const SEPARATORS: readonly string[] = [',', ';', '\t']

interface TextRecord {
  text: string
  /** Its quote marks do not add up. It is reported to the teacher and creates nothing. */
  malformed: boolean
}

/**
 * The text as records, the way a spreadsheet file means them: a new line ends
 * a record unless it is inside a quoted cell ("12 Allen Road\nIkeja" is one
 * address, not a second pupil).
 *
 * Quoting is read strictly, as spreadsheets write it: a quote opens a cell
 * only at the start of the cell, and the quote that closes it is followed by a
 * separator or the end of the record. When that does not hold (the closing
 * quote has text after it, or never comes), the opening quote was a stray
 * character: it is read as an ordinary character, the record ends at the end
 * of its own line as usual, and the record is marked malformed. A stray quote
 * therefore never swallows the next pupil, and never splits an earlier,
 * properly quoted cell.
 */
function toRecords(text: string): TextRecord[] {
  const out: TextRecord[] = []
  let record = ''
  let malformed = false
  let quoted = false
  /** Nothing but spaces since the last separator or the start of the record. */
  let atCellStart = true
  /** Where the open quoted cell began, in the text and in `record`, to go back to if it turns out not to be one. */
  let openAt = -1
  let openLength = 0
  /** Positions of quotes found to be stray: read as ordinary characters the second time round. */
  const stray = new Set<number>()
  const end = () => {
    out.push({ text: record, malformed })
    record = ''
    malformed = false
    atCellStart = true
  }
  /** The quoted cell that began at `openAt` was not one. Go back to its quote and read on from there as ordinary text. */
  const undo = (): number => {
    stray.add(openAt)
    record = record.slice(0, openLength)
    malformed = true
    quoted = false
    atCellStart = true
    return openAt
  }

  let i = 0
  for (;;) {
    if (i >= text.length) {
      // The text ended inside a quoted cell: the quote never closed.
      if (!quoted) break
      i = undo()
      continue
    }
    const ch = text[i]
    if (quoted) {
      if (ch !== '"') {
        record += ch
        i++
      } else if (text[i + 1] === '"') {
        record += '""'
        i += 2
      } else {
        // The closing quote: it must be followed by a separator or the end of the record.
        let next = i + 1
        while (text[next] === ' ') next++
        const after = text[next]
        if (after === undefined || after === '\n' || after === '\r' || SEPARATORS.includes(after)) {
          record += ch
          quoted = false
          atCellStart = false
          i++
        } else i = undo()
      }
      continue
    }
    if (ch === '\n') end()
    else if (ch === '"' && atCellStart && !stray.has(i)) {
      quoted = true
      openAt = i
      openLength = record.length
      record += ch
      atCellStart = false
    } else if (ch !== '\r') {
      record += ch
      if (SEPARATORS.includes(ch)) atCellStart = true
      else if (ch !== ' ') atCellStart = false
    }
    i++
  }
  end()
  return out.filter((one) => one.text.trim() !== '')
}

/**
 * One record as cells, trimmed. Quotes keep a separator (or a new line) inside
 * a cell. `separators` says what separates cells in this record.
 */
function splitCells(record: string, separators: readonly Separator[]): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < record.length; i++) {
    const ch = record[i]
    if (quoted) {
      if (ch === '"' && record[i + 1] === '"') {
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
  return cells.map((value) => value.trim())
}

/**
 * What separates the cells of a record with no heading row above it. A record
 * with a tab in it came from a spreadsheet: only tabs separate, and a comma is
 * part of a cell ("12 Allen Road, Ikeja"). Otherwise commas and semicolons do.
 */
function separatorsOf(record: string): readonly Separator[] {
  return record.includes('\t') ? ['\t'] : [',', ';']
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
/** The rest of the name, as in "Surname, Other names". */
const OTHER_NAMES_HEADING = /^other( ?names?)?$/i
/** A middle name. Never used in place of a first name: "Zainab Bello" is not Amina. */
const MIDDLE_NAME_HEADING = /^middle( ?names?)?$/i
const LAST_NAME_HEADING = /^((last|family)( ?names?)?|sur ?names?)$/i
/** The whole name in one column, said in so many words. */
const FULL_NAME_HEADING = /^(((pupil|student|learner)'?s? ?)?full ?names?|(pupil|student|learner)'?s? ?names?|names? of (the )?(pupil|student|learner)s?)$/i
/** Plain "Name": the whole name when it stands alone, the first name beside "Surname". */
const PLAIN_NAME_HEADING = /^names?$/i
/** A heading as it is compared: "Other Name (s)" is "Other Names", "Pupil’s Name" is "Pupil's Name", "First_Name*" is "First Name". */
const asHeading = (cell: string) =>
  cell
    .replace(/[‘’`´]/g, "'")
    .replace(/\s*\(s\)/gi, 's')
    .replace(/[_-]+/g, ' ')
    .replace(/[.:*]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
const isNameHeading = (cell: string) =>
  FIRST_NAME_HEADING.test(cell) ||
  OTHER_NAMES_HEADING.test(cell) ||
  MIDDLE_NAME_HEADING.test(cell) ||
  LAST_NAME_HEADING.test(cell) ||
  FULL_NAME_HEADING.test(cell) ||
  PLAIN_NAME_HEADING.test(cell)
/** A heading that could not be anything but a name heading: it says "name". */
const isClearNameHeading = (cell: string) => isNameHeading(cell) && /name/i.test(cell)
/** A record is a heading row when a cell says "name", or when it has both a first-name and a last-name heading. */
const isHeadingRow = (cells: string[]) =>
  cells.some(isClearNameHeading) || (cells.some((cell) => FIRST_NAME_HEADING.test(cell)) && cells.some((cell) => LAST_NAME_HEADING.test(cell)))
/**
 * A cell that talks about a pupil's name ("Pupil Name & Class", "Name in full")
 * whether or not it is a heading we know. Somebody else's name ("Father's
 * Name", "Name of Guardian", "School Name") is just another column.
 */
/** Whole headings that name somebody or something else: "Father's Name", "Name of Guardian", "School Name". */
const SOMEONE_ELSES_NAME =
  /^(((father|mother|parent|guardian|sponsor|teacher|school|class|house|next of kin|user)'?s? ?)names?|names? of (the )?(father|mother|parent|guardian|sponsor|teacher|school|class|house|next of kin))$/i
const mentionsName = (cell: string) => /\b(names?|surnames?|forenames?)\b/i.test(cell) && !SOMEONE_ELSES_NAME.test(cell)
/** Headings a class register has that are not names. Seeing these in a first line says "this is a heading row". */
const OTHER_HEADING = /^(s\/?n|no|#|number|serial( no| number)?|sex|gender|class|arm|age|dob|date of birth|house|address|phone( no| number)?|adm(ission)?( no| number)?|reg(istration)?( no| number)?)$/i
/** A row number at the start of a line: `1`, `12.`, `3)`. Up to four digits, not starting with 0: `0803` is the start of a phone number. */
const SERIAL_CELL = /^[1-9]\d{0,3}[.)]?$/
/** A name has a letter in it. A phone number, a date or a row number does not. */
const hasLetter = (text: string) => /\p{L}/u.test(text)
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

type Heading = { separators: readonly Separator[]; cells: string[] }

/**
 * Is this record a heading row, and if so, what separates the register's
 * cells? A file is separated by ONE thing: tabs if there are any; otherwise
 * commas or semicolons, whichever makes the record a heading row (a heading
 * can have the other inside it: "Address (Street, Town);First Name;Surname").
 * `unclear` when both do equally well, and when the record looks like a
 * heading row (it mentions a name, or has headings like "Class") but is not
 * one this reader understands: reading it as a pupil would be a guess.
 */
function readHeading(record: string): Heading | 'unclear' | null {
  const candidates: Separator[][] = record.includes('\t') ? [['\t']] : [[','], [';']]
  const all = candidates.map((separators) => ({ separators, cells: splitCells(record, separators).map(asHeading) }))
  const readings = all
    .filter((reading) => isHeadingRow(reading.cells))
    .map((reading) => ({ ...reading, score: reading.cells.filter(isNameHeading).length }))
  if (readings.length === 0) {
    const looksLikeOne = all.some((reading) => reading.cells.some((cell) => mentionsName(cell) || OTHER_HEADING.test(cell)))
    return looksLikeOne ? 'unclear' : null
  }
  if (readings.length === 1) return readings[0]
  // Neither a comma nor a semicolon in it: the two readings are the same one.
  if (readings[0].cells.length === 1 && readings[1].cells.length === 1) return readings[0]
  if (readings[0].score === readings[1].score) return 'unclear'
  return readings[0].score > readings[1].score ? readings[0] : readings[1]
}

/** Which columns hold the names, or null when the headings do not say so clearly. */
function nameColumns(cells: string[]): { first: number; last: number; full: number } | null {
  const where = (pattern: RegExp) => cells.map((cell, index) => (pattern.test(cell) ? index : -1)).filter((index) => index >= 0)
  const firsts = where(FIRST_NAME_HEADING)
  const others = where(OTHER_NAMES_HEADING)
  const lasts = where(LAST_NAME_HEADING)
  const fulls = where(FULL_NAME_HEADING)
  const plains = where(PLAIN_NAME_HEADING)
  // Every heading that mentions a name must be one this reader understands. "Name in full",
  // "Pupil Name & Class": not understood means not guessed at.
  if (cells.some((cell) => mentionsName(cell) && !isNameHeading(cell))) return null
  // Two columns headed as the same kind of name: which one is meant cannot be known.
  if (firsts.length > 1 || lasts.length > 1 || fulls.length > 1 || plains.length > 1 || others.length > 1) return null

  // A column that says it is the whole name is the whole name, whatever else is beside it
  // (a register often has Surname, Other names AND a worked-out Full name).
  if (fulls.length === 1) return { first: -1, last: -1, full: fulls[0] }
  if (lasts.length === 1) {
    // A last-name column, and with it the first name: "First name" if there is one; else a plain
    // "Name" column (as in Name, Surname); else "Other names" (as in Surname, Other names). A
    // middle name is never taken for a first name, and a surname with nothing for the rest of
    // the name is not enough: every pupil of a family would come out as the same person.
    const first = firsts[0] ?? plains[0] ?? others[0] ?? -1
    return first < 0 ? null : { first, last: lasts[0], full: -1 }
  }
  // "First name" and "Name" with no last-name column: is "Name" the last name, or the whole name?
  if (firsts.length === 1) return plains.length === 1 ? null : { first: firsts[0], last: -1, full: -1 }
  if (plains.length === 1) return { first: -1, last: -1, full: plains[0] }
  // Only "Other names" or "Middle name": not enough to name a pupil.
  return null
}

export interface ParsedClassList {
  rows: ClassListRow[]
  /** Lines that could not be read as a pupil. Nothing is created for them. */
  unreadable: string[]
  /** The headings do not say clearly which columns hold the names, so nothing was read. */
  unclearHeadings: boolean
  /** Names longer than 60 characters, shown as they will be used. */
  shortened: string[]
  tooMany: boolean
}

/**
 * Read a pasted or uploaded class list, one pupil per line.
 *
 * Without a heading row:
 *
 *     Amina Bello            first word is the first name, the rest the last name
 *     Amina,Bello            (also tab or semicolon; "Bello, Jr" in quotes keeps its comma)
 *     1,Amina,Bello          a row number in front is ignored
 *
 * With a heading row, the columns are taken by their headings, wherever they
 * are, and other columns (S/N, sex, class, address) are ignored:
 *
 *     S/N,Surname,Other Name(s),Sex
 *     1,Bello,Amina,F
 *
 * The reader does not guess. A line it cannot place (more than two unlabelled
 * name cells, more cells than there are headings, a name with no letter in it
 * or running over two lines, no first name, quote marks that do not add up) is
 * reported and creates nothing. Headings that do not say clearly where the
 * names are (one that mentions a name but is not understood, two of the same
 * kind, a second heading row that differs from the first) stop the whole
 * register from being read.
 */
export function parseClassList(text: string): ParsedClassList {
  const records = toRecords(text.replace(/^\uFEFF/, ''))

  const rows: ClassListRow[] = []
  const unreadable: string[] = []
  const shortened: string[] = []
  let tooMany = false

  // Which columns hold the names, when the first record is a heading row.
  let columns: { first: number; last: number; full: number } | null = null
  let start = 0
  let unclearHeadings = false
  // With a heading row, its separator is the register's: every record is split the same way, and a
  // record with more cells than there are headings has a stray separator in it and is not guessed at.
  let headed: Heading | null = null
  const heading = records.length > 0 && !records[0].malformed ? readHeading(records[0].text) : null
  if (heading === 'unclear') {
    unclearHeadings = true
    start = 1
  } else if (heading) {
    headed = heading
    start = 1
    columns = nameColumns(heading.cells)
    if (!columns) unclearHeadings = true
  }

  // A heading row further down (two class exports joined together). The same one again is
  // passed over. A different one means the columns have moved: nothing more can be trusted.
  if (!unclearHeadings) {
    for (const record of records.slice(start)) {
      if (record.malformed) continue
      const cells = splitCells(record.text, headed ? headed.separators : separatorsOf(record.text)).map(asHeading)
      if (!isHeadingRow(cells)) continue
      if (!headed || cells.join('\n') !== headed.cells.join('\n')) unclearHeadings = true
    }
  }

  const fromWords = (value: string): [string, string] => {
    const words = oneLine(value).replace(/^\d+[.)]?\s+/, '').split(' ')
    return [words[0] ?? '', words.slice(1).join(' ')]
  }

  for (const record of records.slice(start)) {
    const cells = splitCells(record.text, headed ? headed.separators : separatorsOf(record.text))
    // The heading row again: not a pupil.
    if (headed && !record.malformed && cells.map(asHeading).join('\n') === headed.cells.join('\n')) continue

    let firstName = ''
    let lastName = ''
    let readable = !unclearHeadings && !record.malformed && !(headed && cells.length > headed.cells.length)

    if (!readable) {
      // Nothing is read from a register whose headings are unclear, or from a record that is not sound.
    } else if (columns) {
      if (columns.full >= 0) {
        const whole = cells[columns.full] ?? ''
        // Two names typed into one cell, one under the other, are two pupils: not read as one.
        if (/\n/.test(whole)) readable = false
        else [firstName, lastName] = fromWords(whole)
      } else {
        firstName = columns.first >= 0 ? (cells[columns.first] ?? '') : ''
        lastName = columns.last >= 0 ? (cells[columns.last] ?? '') : ''
      }
    } else if (/\n/.test(record.text)) {
      // No headings to say which cell is which, and a cell that runs over two lines: not guessed at.
      readable = false
    } else {
      // No heading row. A row number in front is not a name.
      const named = cells.length > 1 && SERIAL_CELL.test(cells[0]) ? cells.slice(1) : cells
      while (named.length > 1 && named[named.length - 1] === '') named.pop()
      if (named.length === 1) [firstName, lastName] = fromWords(named[0])
      else if (named.length === 2) [firstName, lastName] = named
      else readable = false
    }

    // Each part of a name must have a letter in it (a phone number in a name column is not a name),
    // and a name does not run over two lines.
    if (
      !readable ||
      !firstName ||
      !hasLetter(firstName) ||
      (lastName !== '' && !hasLetter(lastName)) ||
      /\n/.test(firstName) ||
      /\n/.test(lastName)
    ) {
      unreadable.push(oneLine(record.text).slice(0, 80))
      continue
    }
    if (rows.length >= MAX_CLASS_LIST_ROWS) {
      tooMany = true
      continue
    }
    const row = { firstName: tidy(firstName), lastName: tidy(lastName) }
    if (oneLine(firstName).length > MAX_NAME_LENGTH || oneLine(lastName).length > MAX_NAME_LENGTH) shortened.push(fullName(row))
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
