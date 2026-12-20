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

/**
 * A row number in a cell of its own: `1`, `12.`, `3)`, `01`, `007`. Up to four
 * digits, or up to three when it starts with 0 (`0803` is the start of a phone
 * number, not a row number).
 */
const SERIAL_CELL = /^(?:[1-9]\d{0,3}|0\d{1,2})[.)]?$/
/** A bullet in a cell of its own, as a word processor pastes a bulleted list. A dash is not one: it means "nothing here". */
const BULLET_CELL = /^[•·▪◦●○■]$/
/**
 * A list marker at the start of a cell, in front of a name: a row number
 * ("1 Amina", "1. Amina", "1.Amina", "1) Amina"), a bullet, or a dash or star
 * and a space. Something must follow it.
 */
const INLINE_MARKER = /^(?:\d{1,4}(?:[.)] *| +)|[•·▪◦●○■] *|[-*–—] +)(?=\S)/
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/**
 * Words a heading is made of. A cell made ONLY of these is a heading cell:
 * "First Name", "Surname", "Pupil's Name", "Name in full", "FirstName
 * (required)", "S/N", "Boys", "Parent's Name", "Group 1", and the title over a
 * list: "Class List", "Primary Five". A cell with any other word in it is not:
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
    'address phone mobile tel telephone contact email number numbers no nos num id code ' +
    'parent parents guardian guardians mother father sponsor ' +
    'sn sno # serial admission adm reg registration roll ' +
    'required optional remark remarks status ' +
    'list register attendance school term session teacher ' +
    'jss sss js ss kg primary basic nursery junior senior secondary one two three four five six'
  ).split(' ')
)
/**
 * Heading words that are also people's names: "Christian", "Junior", "Reg"
 * (Reginald). Alone, each is a pupil. A cell with one of these in it is a
 * heading only if every other word in it is unmistakably about a list or a
 * class: "Christian Name", "Junior Secondary School". "Christian Parent",
 * "Christian House" and "Reg House" are pupils.
 *
 * "Reg" is also how a registration is headed, so with it a word that says so
 * will do as well: "Reg No", "Reg. Number", "Admission/Reg No", "Reg #",
 * "Reg. Date".
 */
const HEADING_WORDS_THAT_ARE_NAMES = new Set(['christian', 'junior', 'given', 'reg'])
/** What makes "Reg" a registration heading and not Reginald. */
const REGISTRATION_WORDS = new Set('no nos num number numbers id code # admission adm registration serial roll date'.split(' '))
const UNMISTAKABLE_HEADING_WORDS = new Set(
  (
    'name names surname surnames forename forenames firstname firstnames lastname lastnames middlename middlenames ' +
    'fullname fullnames othername othernames givenname familyname ' +
    'list register attendance school secondary primary nursery basic class classes section'
  ).split(' ')
)
/** Heading words that are about the pupil's name. A heading cell with one of these marks a table whatever sits beside it. */
const NAME_HEADING_WORDS = new Set(
  (
    'name names surname surnames forename forenames firstname firstnames lastname lastnames middlename middlenames ' +
    'fullname fullnames othername othernames givenname familyname pupil pupils student students learner learners serial'
  ).split(' ')
)
/** A class and its arm: "JSS1A", "SS 2 B", "Primary 5", "Basic IV", "Class A", "5A". */
const CLASS_LABEL =
  /^(?:(?:jss?|sss?|js|ss|pry|primary|basic|nursery|kg|grade|year|form|class|std|standard)\.?\s*(?:(?:\d{1,2}|i{1,3}|iv|v|vi)\s*[a-z]?|[a-z])|\d{1,2}\s*[a-z])$/i

/**
 * The words of a cell as headings are compared: lower case, no possessive, no
 * digits, brackets or other marks, and "S/N" and "S/No." read as "serial".
 * Letters stay whole letters with their accents: "Noé" is not the heading
 * "no", and "Åge" is not the heading "age".
 */
function headingWords(cell: string): string[] {
  return cell
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/'s\b/g, '')
    .replace(/\(s\)/g, 's')
    .replace(/\bs\s*\/\s*no?\b/g, ' serial ')
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}#]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
}
const isHeadingCell = (cell: string) => {
  if (CLASS_LABEL.test(oneLine(cell))) return true
  const words = headingWords(cell)
  if (words.length === 0) return false
  if (words.some((word) => HEADING_WORDS_THAT_ARE_NAMES.has(word))) {
    // "Senior" beside "Junior" says nothing either way ("Junior/Senior Secondary School", and a
    // pupil called Junior Senior): the other words decide.
    const others = words.filter((word) => !HEADING_WORDS_THAT_ARE_NAMES.has(word) && word !== 'senior')
    if (others.length === 0) return false
    if (others.every((word) => UNMISTAKABLE_HEADING_WORDS.has(word))) return true
    // "Reg No", "Admission Reg Number": every other word is a heading word, and one of them says
    // it is a number. "Reg House" has no such word and is a pupil.
    return (
      words.includes('reg') &&
      others.every((word) => HEADING_WORDS.has(word)) &&
      others.some((word) => REGISTRATION_WORDS.has(word))
    )
  }
  return words.every((word) => HEADING_WORDS.has(word))
}

const isUnmistakableHeadingCell = (cell: string) => {
  const words = headingWords(cell)
  return words.length > 0 && words.every((word) => UNMISTAKABLE_HEADING_WORDS.has(word))
}
const DOTTED_SERIAL = /^s\s*\.\s*no?\.?$/i

/**
 * Are these the cells of a heading row? Either every cell is a heading cell
 * ("First, Last", "Boys, Girls", "JSS1A, JSS1B"), or one cell is a heading cell
 * about the pupil's name ("Pupil Name" beside anything at all). Empty cells do
 * not count.
 */
function isHeadingRow(all: string[]): boolean {
  const cells = all.filter(Boolean)
  if (cells.length === 0) return false
  if (cells.every(isHeadingCell)) return true
  // "S.N" with a full stop is a serial-number heading only in front of other headings ("S.N, Boys,
  // Girls"). Anywhere else it is a pupil's initials: "Okafor, S.N.". Beside ONE other cell it could
  // be a pupil's initials and surname ("S.N., House"), so that cell must be unmistakably a heading.
  if (cells.length > 2 && DOTTED_SERIAL.test(cells[0]) && cells.slice(1).every(isHeadingCell)) return true
  if (cells.length === 2 && DOTTED_SERIAL.test(cells[0]) && isUnmistakableHeadingCell(cells[1])) return true
  return cells.some((cell) => isHeadingCell(cell) && headingWords(cell).some((word) => NAME_HEADING_WORDS.has(word)))
}

/**
 * The cells of a line without the row number or bullet in front of them: a
 * cell of its own if there is one, otherwise a marker at the start of the
 * first cell. Never both, and never across cells: in "1<tab><tab>Lawal" the
 * number is taken and the empty cell after it stays.
 */
function withoutMarker(cells: string[]): string[] {
  if (cells.length > 1 && (SERIAL_CELL.test(cells[0]) || BULLET_CELL.test(cells[0]))) return cells.slice(1)
  return [(cells[0] ?? '').replace(INLINE_MARKER, ''), ...cells.slice(1)]
}

/**
 * A name is letters, with spaces, hyphens, apostrophes and full stops between
 * them, and nothing else. It may start with an apostrophe ('Tunde).
 */
const isName = (part: string) => /^['’‘ʼ]?\p{L}[\p{L}\p{M} .'’‘ʼ-]*$/u.test(part)
/** What a sex column holds. As a whole cell beside a name it is not the pupil's other name. */
const SEX_CELL = /^(male|female|boy|girl)$/i

export type UnreadReason =
  /** More than two cells: the reader takes names only and will not pick columns out of a register. */
  | 'columns'
  /** It is a heading row, or a row of two cells with a number in both: part of a table. */
  | 'heading'
  /** A quote mark: the text is a spreadsheet file. */
  | 'quote'
  /** A part of the name has something in it that is not part of a name: a digit, an @, a bracket. */
  | 'not_a_name'
  /** Both commas and semicolons. */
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
   * cells side by side can be a pupil and their parent, or two pupils in two
   * classes; in a file, a quoted cell can run over several lines. The reader
   * cannot tell, so it does not try. The lines that gave it away are the
   * `unread` lines with the reason `heading` or `quote`.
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
 *     1. Amina Bello         a row number or a bullet in front is ignored
 *     1,Amina,Bello
 *
 * With `lastNameFirst`, the first word or cell is the last name instead.
 *
 * It reads NAMES ONLY, on purpose. It does not take a school register apart:
 * no heading rows, no picking the name columns out of several, no quoted
 * cells. Working out which columns of somebody's spreadsheet hold the names is
 * guesswork, and a wrong guess makes an account for the wrong pupil. From a
 * spreadsheet, the teacher copies the name cells and pastes those.
 *
 * A heading row anywhere in the text, a row of two cells with a number in
 * both, or a quote mark anywhere, means it is a table or a file, and then
 * nothing at all is read from it (`looksLikeRegister`).
 *
 * Otherwise it works in two steps.
 *
 * 1. Each line is split into cells, and a row number or bullet in front is
 *    taken off: a cell of its own first ("1,Amina,Bello", "1.,Bello Amina"),
 *    otherwise a marker at the start of the first cell ("1. Bello, Amina").
 *    A marker is only ever taken from inside one cell, so an empty cell or a
 *    dash where a name should be ("1<tab><tab>Lawal", "-<tab>Yusuf") stays
 *    what it is.
 * 2. The list has two columns if any line has something in a second cell
 *    (",Amina" counts). In a two-column list cells are read by position, and an empty cell
 *    is an empty cell: "Abdul Rahman," in a surname-first list has no first
 *    name. In a one-column list, an empty cell after the name is only a stray
 *    separator and the name is read as one text. An empty FIRST cell is always
 *    an empty first cell.
 *
 * Every line is then either a name or it is not read, and each line that is
 * not read is given back with the reason:
 *
 *  - more than two cells (after a row number);
 *  - a part with anything in it that is not part of a name (JSS2, a phone
 *    number, an email address), or a cell that is only Male, Female, Boy or
 *    Girl;
 *  - commas and semicolons together;
 *  - no first name.
 */
export function parseClassList(text: string, options: { lastNameFirst?: boolean } = {}): ParsedClassList {
  const lines = text
    // One way of writing each letter, so the same name pasted from two places is the same text.
    .normalize('NFC')
    // Invisible characters a copied text can carry, and the hyphens a word processor writes.
    .replace(/[\uFEFF\u200B\u2060]/g, '')
    .replace(/[\u2010\u2011]/g, '-')
    .split(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/)
    .filter((line) => line.trim() !== '')

  const rows: ClassListRow[] = []
  // Lines not read, with where each stood in the text, so they are given back in the order written.
  const left: Array<UnreadLine & { at: number }> = []
  const shortened: string[] = []
  let tooMany = false
  let looksLikeRegister = false
  const notRead = (at: number, line: string, reason: UnreadReason) => left.push({ at, line: oneLine(line).slice(0, 80), reason })

  // Step 1: what each line is made of. Nothing is read as a name yet.
  const candidates: Array<{ at: number; written: string; cells: string[] }> = []
  for (const [at, written] of lines.entries()) {
    // Headings are looked for first, in the line as written and with a row number taken off, and
    // without its quote marks, so a numbered or quoted heading is still seen as one.
    const loose = written.replace(/"/g, '').split(/[\t,;]/).map(oneLine)
    if (isHeadingRow(loose) || isHeadingRow(withoutMarker(loose))) {
      looksLikeRegister = true
      notRead(at, written, 'heading')
      continue
    }
    if (written.includes('"')) {
      // A quoted cell can run over several lines, and the lines in between look like names.
      looksLikeRegister = true
      notRead(at, written, 'quote')
      continue
    }

    // What separates the cells of this line: tabs if it has any (it came from a spreadsheet);
    // otherwise commas, or semicolons, never both.
    const bySeparator = (part: string) =>
      part.includes(',') && part.includes(';') ? null : part.split(part.includes(';') ? ';' : ',').map(oneLine)
    let cells: string[] | null
    if (written.includes('\t')) {
      const tabbed = written.split('\t').map(oneLine)
      cells = withoutMarker(tabbed)
      // A numbered list from a word processor: the number, a tab, then the whole name in one cell
      // with its own comma ("1.<tab>Bello, Amina"). The name is split on its comma; no second marker
      // is looked for.
      if (cells.length === 1 && tabbed.length === 2) cells = bySeparator(cells[0])
    } else {
      const separated = bySeparator(written)
      cells = separated && withoutMarker(separated)
    }
    if (!cells) {
      notRead(at, written, 'punctuation')
      continue
    }

    // Empty cells after the first two are nothing; a third cell with something in it is a column.
    while (cells.length > 2 && cells[cells.length - 1] === '') cells.pop()
    if (cells.length > 2) {
      notRead(at, written, 'columns')
      continue
    }
    candidates.push({ at, written, cells })
  }

  // Step 2: the shape of the list, then the names.
  const twoColumns = candidates.some(({ cells }) => cells.length === 2 && cells[1] !== '')

  for (const { at, written, cells } of candidates) {
    const [one, two] = cells.length === 2 ? cells : [cells[0], null]
    let firstName: string
    let lastName: string
    if (two === null || (two === '' && !twoColumns)) {
      // One text: the whole name in one cell.
      const words = one.split(' ')
      // One word only is the first name either way.
      if (words.length === 1) [firstName, lastName] = [words[0] ?? '', '']
      else if (options.lastNameFirst) [firstName, lastName] = [words.slice(1).join(' '), words[0]]
      else [firstName, lastName] = [words[0], words.slice(1).join(' ')]
    } else {
      if (/\d/.test(one) && /\d/.test(two)) {
        // Two cells with a number in both ("2A,2B", two phone numbers): a row of a table.
        looksLikeRegister = true
        notRead(at, written, 'heading')
        continue
      }
      if (SEX_CELL.test(one) || SEX_CELL.test(two)) {
        notRead(at, written, 'not_a_name')
        continue
      }
      // Two cells by position: first name and last name as written, the other way round for a
      // surname-first list. An empty cell stays empty.
      ;[firstName, lastName] = options.lastNameFirst ? [two, one] : [one, two]
    }

    if (!firstName) {
      notRead(at, written, lastName && !isName(lastName) ? 'not_a_name' : 'no_first_name')
      continue
    }
    if (!isName(firstName) || (lastName !== '' && !isName(lastName))) {
      notRead(at, written, 'not_a_name')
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

  const unread = left.sort((a, b) => a.at - b.at).map(({ line, reason }) => ({ line, reason }))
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
  return (
    name
      // The same letters written two ways (one "é", or "e" and an accent mark) are the same name.
      .normalize('NFC')
      // So are the same name with a straight or a curly apostrophe, or one kind of hyphen or another:
      // a spreadsheet writes O'Neil, a phone writes O’Neil.
      .replace(/[’‘ʼ`´]/g, "'")
      .replace(/[\u2010\u2011\u2012\u2013\u2014]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      // The two letters whose lower case is not the same in every engine: a dotted capital I leaves a
      // combining dot behind in JavaScript, and a capital sigma at the end of a word becomes a final
      // sigma. The database's class_name_key does the same two things, so the two always agree.
      .replace(/\u0307/g, '')
      .replace(/\u03c2/g, '\u03c3')
  )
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
