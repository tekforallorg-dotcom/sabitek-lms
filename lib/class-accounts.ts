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

/** A row number at the start of a line: `1`, `12.`, `3)`. Up to four digits, not starting with 0. */
const SERIAL_CELL = /^[1-9]\d{0,3}[.)]?$/
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/**
 * Words a heading is made of. A cell made ONLY of these is a heading cell:
 * "First Name", "Surname", "Pupil's Name", "Name in full", "FirstName
 * (required)", "S/N", "Boys", "Parent's Name", and the title over a list:
 * "Class List", "Primary Five". A cell with any other word in it is not:
 * "Marie Parent" is a pupil, because "Marie" is not a heading word.
 */
const HEADING_WORDS = new Set(
  (
    'name names surname surnames forename forenames firstname firstnames lastname lastnames middlename middlenames ' +
    'fullname fullnames othername othernames givenname familyname ' +
    'first last middle other given family full christian initial initials ' +
    'pupil pupils student students learner learners child children candidate candidates ' +
    'of the in and or for to ' +
    'class classes arm stream form grade year level set group section house ' +
    'sex gender boy boys girl girls male female age dob date birth ' +
    'address phone mobile tel telephone contact email number no num id code ' +
    'parent parents guardian guardians mother father sponsor ' +
    'sn sno # serial admission adm reg registration roll ' +
    'required optional remark remarks status ' +
    'list register attendance school term session teacher ' +
    'jss sss js ss kg primary basic nursery junior senior secondary one two three four five six'
  ).split(' ')
)
/** Heading words that are also people's names. On its own, one of these is a pupil: "Christian", "Junior". */
const HEADING_WORDS_THAT_ARE_NAMES = new Set(['christian', 'junior'])
/** Heading words that are about the pupil's name. A heading cell with one of these marks a table whatever sits beside it. */
const NAME_HEADING_WORDS = new Set(
  (
    'name names surname surnames forename forenames firstname firstnames lastname lastnames middlename middlenames ' +
    'fullname fullnames othername othernames givenname familyname pupil pupils student students learner learners serial'
  ).split(' ')
)

/**
 * The words of a cell as headings are compared: lower case, no possessive, no
 * brackets or other marks, and "S/N", "S/No.", "S.N" all read as "serial".
 */
function headingWords(cell: string): string[] {
  return cell
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/'s\b/g, '')
    .replace(/\(s\)/g, 's')
    .replace(/\bs\s*[./]\s*no?\b/g, ' serial ')
    .replace(/[^a-z#]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
}
const isHeadingCell = (cell: string) => {
  const words = headingWords(cell)
  if (words.length === 1 && HEADING_WORDS_THAT_ARE_NAMES.has(words[0])) return false
  return words.length > 0 && words.every((word) => HEADING_WORDS.has(word))
}

/**
 * Is this line a heading row? Either every cell is a heading cell ("First,
 * Last", "Boys, Girls", "Surname, Other names"), or one cell is a heading cell
 * about the pupil's name ("Pupil Name" beside anything at all).
 */
function isHeadingRow(line: string): boolean {
  const cells = line
    .replace(/"/g, '')
    .split(/[\t,;]/)
    .map(oneLine)
    .filter(Boolean)
  if (cells.length === 0) return false
  if (cells.every(isHeadingCell)) return true
  return cells.some((cell) => isHeadingCell(cell) && headingWords(cell).some((word) => NAME_HEADING_WORDS.has(word)))
}

/**
 * A name is letters, with spaces, hyphens, apostrophes and full stops between
 * them, and nothing else. It may start with an apostrophe ('Tunde).
 */
const isName = (part: string) => /^['’]?\p{L}[\p{L}\p{M} .'’-]*$/u.test(part)
/** What a sex column holds. As a whole cell beside a name it is not the pupil's other name. */
const SEX_CELL = /^(m|f|male|female|boy|girl)$/i
/** A list marker in front of a name: a bullet or a dash, then a space. */
const BULLET = /^\s*[•·▪◦●○■*–—-]\s+/

export type UnreadReason =
  /** More than two cells: the reader takes names only and will not pick columns out of a register. */
  | 'columns'
  /** It is a heading row. */
  | 'heading'
  /** A part of the name has something in it that is not part of a name: a digit, an @, a bracket. */
  | 'not_a_name'
  /** Quote marks, or both commas and semicolons: a spreadsheet file's punctuation, not a name. */
  | 'punctuation'
  /** No first name. */
  | 'no_first_name'

export interface UnreadLine {
  line: string
  reason: UnreadReason
}

export interface ParsedClassList {
  rows: ClassListRow[]
  /** Lines that were not read as a pupil, and why. Nothing is created for them. */
  unread: UnreadLine[]
  /**
   * The text is a table or a spreadsheet file, not a list of names: it has a
   * heading row in it, or quote marks. NOTHING is read from it. In a table, two
   * cells side by side can be a pupil and their parent, or a name and a town;
   * in a file, a quoted cell can run over several lines. The reader cannot
   * tell, so it does not try.
   */
  looksLikeRegister: boolean
  /** Names longer than 60 characters, shown as they will be used. */
  shortened: string[]
  tooMany: boolean
}

/**
 * Read a list of pupils' names, one pupil per line:
 *
 *     Amina Bello            first word is the first name, the rest the last name
 *     Amina,Bello            two cells: first name, last name (comma, semicolon or tab)
 *     1,Amina,Bello          a row number in front is ignored
 *
 * With `lastNameFirst`, the first word or cell is the last name instead.
 *
 * It reads NAMES ONLY, on purpose. It does not take a school register apart:
 * no heading rows, no picking the name columns out of several, no quoted
 * cells. Working out which columns of somebody's spreadsheet hold the names is
 * guesswork, and a wrong guess makes an account for the wrong pupil. From a
 * spreadsheet, the teacher copies the name cells and pastes those.
 *
 * A heading row anywhere in the text, or a quote mark anywhere, means it is a
 * table or a file, and then nothing at all is read from it (`looksLikeRegister`).
 *
 * Otherwise every line is either a name or it is not read, and each line that
 * is not read is given back with the reason:
 *
 *  - more than two cells (after a row number);
 *  - a part with anything in it that is not part of a name (JSS2, a phone
 *    number, an email address), or a cell that is only M, F, Male, Female, Boy
 *    or Girl;
 *  - commas and semicolons together;
 *  - no first name.
 */
export function parseClassList(text: string, options: { lastNameFirst?: boolean } = {}): ParsedClassList {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim() !== '')

  const rows: ClassListRow[] = []
  const unread: UnreadLine[] = []
  const shortened: string[] = []
  let tooMany = false
  let looksLikeRegister = false
  const notRead = (line: string, reason: UnreadReason) => unread.push({ line: oneLine(line).slice(0, 80), reason })

  for (const written of lines) {
    const line = written.replace(BULLET, '')
    // Headings are looked for first, so a heading in quote marks is still seen as one.
    if (isHeadingRow(line)) {
      looksLikeRegister = true
      notRead(line, 'heading')
      continue
    }
    if (line.includes('"')) {
      // A quoted cell can run over several lines, and the lines in between look like names.
      looksLikeRegister = true
      notRead(line, 'punctuation')
      continue
    }

    // What separates the cells of this line: tabs if it has any (it came from a spreadsheet);
    // otherwise commas, or semicolons, never both.
    let cells: string[]
    if (line.includes('\t')) cells = line.split('\t')
    else if (line.includes(',') && line.includes(';')) {
      notRead(line, 'punctuation')
      continue
    } else cells = line.split(line.includes(';') ? ';' : ',')
    cells = cells.map(oneLine)

    // A row number in front is not a name; neither are empty cells after the first two.
    if (cells.length > 1 && SERIAL_CELL.test(cells[0])) cells = cells.slice(1)
    while (cells.length > 2 && cells[cells.length - 1] === '') cells.pop()
    if (cells.length > 2) {
      notRead(line, 'columns')
      continue
    }

    let firstName: string
    let lastName: string
    if (cells.length === 2) {
      // Two cells are first name and last name as written, the other way round for a surname-first
      // list. An empty cell stays empty: "Yusuf," in a surname-first list has no first name.
      if (cells.some((cell) => SEX_CELL.test(cell))) {
        notRead(line, 'not_a_name')
        continue
      }
      ;[firstName, lastName] = options.lastNameFirst ? [cells[1], cells[0]] : [cells[0], cells[1]]
    } else {
      // A row number written in front of the name: "1 Amina", "1. Amina", "1.Amina", "1) Amina".
      const words = cells[0].replace(/^\d{1,4}(?:[.)]\s*|\s+)/, '').split(' ')
      // One word only is the first name either way.
      if (words.length === 1) [firstName, lastName] = [words[0] ?? '', '']
      else if (options.lastNameFirst) [firstName, lastName] = [words.slice(1).join(' '), words[0]]
      else [firstName, lastName] = [words[0], words.slice(1).join(' ')]
    }

    if (!firstName) {
      notRead(line, lastName && !isName(lastName) ? 'not_a_name' : 'no_first_name')
      continue
    }
    if (!isName(firstName) || (lastName !== '' && !isName(lastName))) {
      notRead(line, 'not_a_name')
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

  // A table or a file, not a list of names. Nothing is read from it.
  if (looksLikeRegister) return { rows: [], unread, looksLikeRegister, shortened: [], tooMany: false }
  return { rows, unread, looksLikeRegister, shortened, tooMany }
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
