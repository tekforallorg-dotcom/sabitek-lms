import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  CLASS_EMAIL_DOMAIN,
  MAX_CLASS_LIST_ROWS,
  PASSWORD_WORDS,
  classEmail,
  completeSignInName,
  csvCell,
  displaySignInName,
  fullName,
  isClassEmail,
  nameKey,
  parseClassList,
  sameName,
  schoolPart,
  signInNameBase,
  startingPassword,
} from '@/lib/class-accounts'

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8')

// The mail client refuses to load without a key. Nothing in these tests sends mail.
vi.hoisted(() => {
  process.env.RESEND_API_KEY ||= 're_test_not_a_real_key'
  // Replacement passwords are worked out with the service key. This one is made up.
  process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-key-not-a-real-one'
})

describe('sign-in names', () => {
  it('builds first.last from a pupil name', () => {
    expect(signInNameBase('Amina', 'Bello')).toBe('amina.bello')
    expect(signInNameBase('  Chinedu ', 'OKAFOR')).toBe('chinedu.okafor')
    // Spaces, hyphens and apostrophes inside a name are dropped; accents too.
    expect(signInNameBase('Mary Jane', "O'Neil-Smith")).toBe('maryjane.oneilsmith')
    expect(signInNameBase('Ọlá', 'Adébáyò')).toBe('ola.adebayo')
    // One name only.
    expect(signInNameBase('Fatima', '')).toBe('fatima')
    expect(signInNameBase('', 'Yusuf')).toBe('yusuf')
    // No Latin letters at all.
    expect(signInNameBase('学', '校')).toBe('pupil')
    // Very long names are cut, never rejected.
    expect(signInNameBase('a'.repeat(80), 'b'.repeat(80))).toBe(`${'a'.repeat(24)}.${'b'.repeat(24)}`)
  })

  it("builds the school's part from the institution's slug", () => {
    expect(schoolPart('gss-wuse')).toBe('gss-wuse')
    expect(schoolPart('GSS Wuse (Abuja)')).toBe('gss-wuse-abuja')
    expect(schoolPart('--école_fédérale--')).toBe('ecole-federale')
    expect(schoolPart('')).toBe('school')
    expect(schoolPart('x'.repeat(60) + '-')).toBe('x'.repeat(40))
  })

  it('stores the account under a domain nothing else uses, numbering a second pupil with the same name', () => {
    expect(classEmail('amina.bello', 1, 'gss-wuse')).toBe('amina.bello@gss-wuse.class.sabitek.app')
    expect(classEmail('amina.bello', 2, 'gss-wuse')).toBe('amina.bello2@gss-wuse.class.sabitek.app')
    expect(CLASS_EMAIL_DOMAIN).toBe('class.sabitek.app')
  })

  it('every name it can build is a valid email for the sign-in service', () => {
    const email = z.string().email()
    for (const [first, last] of [['Amina', 'Bello'], ['学', '校'], ['Mary Jane', "O'Neil"], ['a'.repeat(80), 'b'.repeat(80)], ['X', '']]) {
      for (const slug of ['gss-wuse', 'GSS Wuse (Abuja)', '', 'x'.repeat(60)]) {
        const address = classEmail(signInNameBase(first, last), 3, schoolPart(slug))
        expect(email.safeParse(address).success, address).toBe(true)
        expect(isClassEmail(address)).toBe(true)
      }
    }
  })

  it('recognises a class-list account, and only that', () => {
    expect(isClassEmail('amina.bello@gss-wuse.class.sabitek.app')).toBe(true)
    expect(isClassEmail(' Amina.Bello@GSS-Wuse.Class.Sabitek.App ')).toBe(true)
    expect(isClassEmail('teacher@gss-wuse.sch.ng')).toBe(false)
    expect(isClassEmail('noreply@sabitek.app')).toBe(false)
    // The whole domain is reserved, with or without a school in front of it.
    expect(isClassEmail('someone@class.sabitek.app')).toBe(true)
    expect(isClassEmail('someone@a.b.class.sabitek.app')).toBe(true)
    // A lookalike is an ordinary address.
    expect(isClassEmail('someone@gss.class.sabitek.app.evil.com')).toBe(false)
    expect(isClassEmail('someone@notclass.sabitek.app')).toBe(false)
    expect(isClassEmail(null)).toBe(false)
    expect(isClassEmail('')).toBe(false)
  })

  it('shows the short name, and leaves real emails alone', () => {
    expect(displaySignInName('amina.bello@gss-wuse.class.sabitek.app')).toBe('amina.bello@gss-wuse')
    expect(displaySignInName('teacher@gss-wuse.sch.ng')).toBe('teacher@gss-wuse.sch.ng')
  })

  it('completes what a pupil types, and never touches a real email', () => {
    expect(completeSignInName('amina.bello@gss-wuse')).toBe('amina.bello@gss-wuse.class.sabitek.app')
    expect(completeSignInName('  Amina.Bello@GSS-Wuse ')).toBe('amina.bello@gss-wuse.class.sabitek.app')
    // The full form works too.
    expect(completeSignInName('amina.bello@gss-wuse.class.sabitek.app')).toBe('amina.bello@gss-wuse.class.sabitek.app')
    // A real email has a dot after the @ and is returned as typed.
    expect(completeSignInName('Jane.Umeh@Example.com')).toBe('Jane.Umeh@Example.com')
    expect(completeSignInName('teacher@gss-wuse.sch.ng')).toBe('teacher@gss-wuse.sch.ng')
    // Not something we can complete: left for the email check to refuse.
    expect(completeSignInName('amina')).toBe('amina')
    expect(completeSignInName('a@b@c')).toBe('a@b@c')
    expect(completeSignInName('amina bello@gss')).toBe('amina bello@gss')
    // Completing is the reverse of showing.
    expect(completeSignInName(displaySignInName('amina.bello2@gss-wuse.class.sabitek.app'))).toBe(
      'amina.bello2@gss-wuse.class.sabitek.app'
    )
  })
})

describe('reading a class list', () => {
  const names = (text: string, lastNameFirst = false) => parseClassList(text, { lastNameFirst }).rows.map(fullName)
  const notRead = (text: string) => parseClassList(text).unread

  it('reads one pupil per line, first name then the rest', () => {
    const { rows, unread } = parseClassList('Amina Bello\n  Chinedu   Okafor  \n\nMary Jane Smith\nFatima')
    expect(rows).toEqual([
      { firstName: 'Amina', lastName: 'Bello' },
      { firstName: 'Chinedu', lastName: 'Okafor' },
      { firstName: 'Mary', lastName: 'Jane Smith' },
      { firstName: 'Fatima', lastName: '' },
    ])
    expect(unread).toEqual([])
    // Whatever ends the lines: Windows, Unix, or an old Mac file.
    expect(names('Amina Bello\r\nChinedu Okafor\rFatima Yusuf\n')).toEqual(['Amina Bello', 'Chinedu Okafor', 'Fatima Yusuf'])
    expect(names('\uFEFFAmina Bello')).toEqual(['Amina Bello'])
  })

  it('reads two cells, first name and last name, separated by comma, semicolon or tab', () => {
    expect(parseClassList('Amina,Bello\r\nChinedu;Okafor\nFatima\tYusuf\nMary Jane , O\'Neil-Smith').rows).toEqual([
      { firstName: 'Amina', lastName: 'Bello' },
      { firstName: 'Chinedu', lastName: 'Okafor' },
      { firstName: 'Fatima', lastName: 'Yusuf' },
      { firstName: 'Mary Jane', lastName: "O'Neil-Smith" },
    ])
    // A pupil with one name, written with an empty second cell.
    expect(parseClassList('Fatima,').rows).toEqual([{ firstName: 'Fatima', lastName: '' }])
    // Names with hyphens, apostrophes (straight or curly), full stops and accents are names.
    expect(names("Mary-Jane O'Neil\nChukwu’emeka Obi\nA. B. Ade\nỌlá Adébáyò\n'Tunde Bakare")).toEqual([
      "Mary-Jane O'Neil",
      'Chukwu’emeka Obi',
      'A. B. Ade',
      'Ọlá Adébáyò',
      "'Tunde Bakare",
    ])
    // A list typed with numbers or bullets in front of the names.
    expect(names('1. Amina Bello\n2.Chinedu Okafor\n3) Fatima Yusuf\n04 Musa Ade\n- Ngozi Eze\n•\tTunde\tBakare\n* Ada Obi')).toEqual([
      'Amina Bello',
      'Chinedu Okafor',
      'Fatima Yusuf',
      'Musa Ade',
      'Ngozi Eze',
      'Tunde Bakare',
      'Ada Obi',
    ])
  })

  it('ignores a row number in front of a name', () => {
    expect(names('1,Amina,Bello\n2.\tChinedu\tOkafor\n3) Fatima Yusuf\n4. Mary Jane')).toEqual([
      'Amina Bello',
      'Chinedu Okafor',
      'Fatima Yusuf',
      'Mary Jane',
    ])
  })

  it('reads a list written surname first when told so', () => {
    expect(parseClassList('Bello Amina\nOkafor,Chinedu\nYusuf\tFatima\nSmith Mary Jane\nAde', { lastNameFirst: true }).rows).toEqual([
      { firstName: 'Amina', lastName: 'Bello' },
      { firstName: 'Chinedu', lastName: 'Okafor' },
      { firstName: 'Fatima', lastName: 'Yusuf' },
      { firstName: 'Mary Jane', lastName: 'Smith' },
      { firstName: 'Ade', lastName: '' },
    ])
    // A surname with an empty first-name cell beside it has no first name: it is not made into "Yusuf".
    const missing = parseClassList('Bello,Amina\nYusuf,\nOkafor,Chinedu', { lastNameFirst: true })
    expect(missing.rows.map(fullName)).toEqual(['Amina Bello', 'Chinedu Okafor'])
    expect(missing.unread).toEqual([{ line: 'Yusuf,', reason: 'no_first_name' }])
    // The other way round, an empty last-name cell is a pupil with one name.
    expect(names(',Amina', true)).toEqual(['Amina'])
    expect(names('Amina,')).toEqual(['Amina'])
    // In a list with two columns an empty cell is an empty cell, however many words the other one has.
    const compound = parseClassList('Bello,Amina\nAbdul Rahman,\nOkafor,Chinedu', { lastNameFirst: true })
    expect(compound.rows.map(fullName)).toEqual(['Amina Bello', 'Chinedu Okafor'])
    expect(compound.unread).toEqual([{ line: 'Abdul Rahman,', reason: 'no_first_name' }])
    expect(parseClassList('Amina,Bello\n,Yusuf\nMary Jane,').rows).toEqual([
      { firstName: 'Amina', lastName: 'Bello' },
      { firstName: 'Mary Jane', lastName: '' },
    ])
    // A row number in a cell of its own, with its full stop, in front of one cell of full names.
    for (const text of ['1.,Bello Amina\n2.,Yusuf Fatima', '1.;Bello Amina\n2);Yusuf Fatima', '1.\tBello Amina\n2\tYusuf Fatima']) {
      expect(names(text, true), text).toEqual(['Amina Bello', 'Fatima Yusuf'])
      expect(names(text), text).toEqual(['Bello Amina', 'Yusuf Fatima'])
    }
    // Every row has one cell missing: the filled second cell in ",Amina" shows there are two columns.
    const gaps = parseClassList('Abdul Rahman,\n,Amina\nYusuf,', { lastNameFirst: true })
    expect(gaps.rows).toEqual([{ firstName: 'Amina', lastName: '' }])
    expect(gaps.unread).toEqual([
      { line: 'Abdul Rahman,', reason: 'no_first_name' },
      { line: 'Yusuf,', reason: 'no_first_name' },
    ])
    // Numbered lists as a word processor pastes them: a number, a tab, the name.
    expect(names('01\tAmina Bello\n02\tChinedu Okafor\n010\tAda Obi')).toEqual(['Amina Bello', 'Chinedu Okafor', 'Ada Obi'])
    expect(names('1.\tBello, Amina\n2.\tYusuf, Fatima\n•\tSmith; Mary Jane', true)).toEqual(['Amina Bello', 'Fatima Yusuf', 'Mary Jane Smith'])
    // No second marker is taken off, and an empty cell after the number stays empty.
    expect(parseClassList('1\t2. Amina Bello\n3\t\tLawal').unread).toEqual([
      { line: '1 2. Amina Bello', reason: 'not_a_name' },
      { line: '3 Lawal', reason: 'no_first_name' },
    ])
    // A numbered list with commas, surname first.
    expect(names('1. Bello, Amina\n2. Yusuf, Fatima\n3) Smith, Mary Jane', true)).toEqual(['Amina Bello', 'Fatima Yusuf', 'Mary Jane Smith'])
    // One column of full names with an empty cell after each is read as one column of full names.
    expect(parseClassList('Amina Bello\t\nChinedu Okafor,').rows).toEqual([
      { firstName: 'Amina', lastName: 'Bello' },
      { firstName: 'Chinedu', lastName: 'Okafor' },
    ])
    expect(parseClassList('Bello Amina\t', { lastNameFirst: true }).rows).toEqual([{ firstName: 'Amina', lastName: 'Bello' }])
    // Line breaks of every kind separate pupils.
    expect(names('Amina Bello\u2028Chinedu Okafor\u2029Fatima Yusuf\rAda Obi\r\nMusa Ade')).toHaveLength(5)
  })

  it('takes names only: it does not take a register apart, and says so line by line', () => {
    // More than two cells: the reader will not pick the name columns out of a register.
    expect(notRead('1,Bello,Amina,F\nAmina\tBello\tJSS One')).toEqual([
      { line: '1,Bello,Amina,F', reason: 'columns' },
      { line: 'Amina Bello JSS One', reason: 'columns' },
    ])
    // A heading row, however it is written, is never a pupil; and a heading row anywhere means the text is
    // a table, not a list of names, so nothing is read from it. In a table, two cells side by side might be
    // a pupil and a parent.
    for (const heading of [
      'First Name,Surname',
      'Surname\tOther Name(s)',
      'FirstName (required);LastName',
      'Full Name',
      'Names',
      'Pupil’s Name,Class',
      'Pupil\tParent\'s Name',
      'Student,Class',
      'Name in full',
      'NAME OF PUPIL',
      // Each of these is a heading for one reason only.
      'S/N',
      'S/No.',
      'S.N\tBoys\tGirls',
      'S.No.,First,Last',
      'Surname/Last Name',
      'Pupil Name,Favourite Colour',
      'First,Last',
      'Last,First',
      'Boys,Girls',
      'Sex\tAge',
      'S/No\tBoys\tGirls',
      '"Pupil Name","Parent Name"',
      'Other Name(s)',
      'FirstName (required)',
      "Parent's Name",
      // Classes side by side: the pupils under them are in two classes, not one pupil with two names.
      'JSS1A,JSS1B',
      'JSS1A',
      '5A',
      '1 A\t1 B',
      'JSS 1A',
      'Primary 5\tPrimary 6',
      'SS II;SS III',
      'Class A,Class B',
      '5A,5B',
      'Group 1,Group 2',
      // The title over a list, and a heading over each half of it.
      'Class List',
      'PRIMARY FIVE',
      'Junior Secondary School',
      'List of pupils in JSS two',
      'Boys',
    ]) {
      expect(notRead(heading), heading).toEqual([{ line: heading.replace(/\t/g, ' '), reason: 'heading' }])
      for (const text of [`${heading}\nAmina Bello\nChinedu Okafor`, `Amina Bello\n${heading}\nChinedu Okafor`]) {
        const parsed = parseClassList(text)
        expect(parsed.rows, text).toEqual([])
        expect(parsed.looksLikeRegister, text).toBe(true)
      }
    }
    // A heading word inside a pupil's own name does not make a heading: the cell has another word in it.
    expect(names('Marie Parent\nFirst Okafor\nGiven,Ade\nNamena Bello\nClassic Ade\nBlessing Class')).toEqual([
      'Marie Parent',
      'First Okafor',
      'Given Ade',
      'Namena Bello',
      'Classic Ade',
      'Blessing Class',
    ])
    // Nor does a name whose letters, without their accents, would spell a heading word.
    expect(names('Léa\nNoé\nHugo')).toEqual(['Léa', 'Noé', 'Hugo'])
    expect(names('Lars\nÅge\nIngrid')).toEqual(['Lars', 'Åge', 'Ingrid'])
    // The same name written two ways (one "é", or "e" and an accent mark) is one name: it reads to the
    // same text and has the same key, so a second paste from another source is seen as the same pupil.
    expect(parseClassList('Jose\u0301 Silva').rows).toEqual(parseClassList('Jos\u00e9 Silva').rows)
    expect(parseClassList('Jose\u0301 Silva').rows[0].firstName).toHaveLength(4)
    expect(nameKey('Jose\u0301 Silva')).toBe(nameKey('Jos\u00e9 Silva'))
    // And so is a name with a straight apostrophe or a curly one, or one kind of hyphen or another.
    expect(nameKey('Mary O\u2019Neil')).toBe(nameKey("Mary O'Neil"))
    expect(nameKey('Mary O\u2018Neil')).toBe(nameKey("Mary O'Neil"))
    expect(nameKey('Mary\u2011Jane Obi')).toBe(nameKey('Mary-Jane Obi'))
    expect(nameKey("Mary O'Neil")).not.toBe(nameKey('Mary ONeil'))
    // Nor does a heading word that is a person's name, standing alone.
    expect(names('Christian\nJunior\nChristian,Okafor\nChristian Junior\nAmina Bello')).toEqual([
      'Christian',
      'Junior',
      'Christian Okafor',
      'Christian Junior',
      'Amina Bello',
    ])
    // Initials in the first cell and a surname that can also be a heading word: two pupils, not a table.
    expect(names('Ada,Obi\nS.N.,House\nJames,Green\nS.N.,Parent')).toEqual(['Ada Obi', 'S.N. House', 'James Green', 'S.N. Parent'])
    // Beside a cell that is unmistakably a heading, "S.N." is still the serial-number heading.
    expect(parseClassList('S.N.,Full Name\nAda,Obi').looksLikeRegister).toBe(true)
    // A full name may be made of nothing but words that can also be headings.
    expect(names('Ada Obi\nChristian Parent\nJames Green\nChristian House\nJunior Level')).toEqual([
      'Ada Obi',
      'Christian Parent',
      'James Green',
      'Christian House',
      'Junior Level',
    ])
    // With a person's name in it, a heading needs words that are unmistakably about a list or a class.
    for (const heading of ['Christian Name', 'Given Names', 'Junior Secondary School', 'Junior Class']) {
      expect(parseClassList(`Ada Obi\n${heading}\nJames Green`).looksLikeRegister, heading).toBe(true)
    }
    // "Reg" is Reginald: alone, or beside a surname that is also a heading word, he is a pupil, and
    // the rest of the list is read.
    expect(names('Ada\nReg\nTobi')).toEqual(['Ada', 'Reg', 'Tobi'])
    expect(names('Ada Obi\nReg House\nReg,Parent\nJames Green')).toEqual(['Ada Obi', 'Reg House', 'Reg Parent', 'James Green'])
    // A registration heading says what it is, and is still a heading wherever it stands. So are the
    // headings over the two halves of a senior class.
    for (const heading of ['Reg No', 'Reg. No.', 'REG NUMBER', 'Reg #', 'Reg. Date', 'Admission/Reg No', 'Name,Reg', 'S/N,Reg,Class', 'Senior Secondary School', 'Senior Boys,Senior Girls', 'Senior']) {
      expect(parseClassList(`Ada Obi\n${heading}\nJames Green`).looksLikeRegister, heading).toBe(true)
    }
    // "Senior" beside a word that can be a name leaves the other words to decide.
    expect(parseClassList('Primary School,Junior/Senior Secondary School\nAmina,Musa\nDavid,Emmanuel')).toMatchObject({ rows: [], looksLikeRegister: true })
    expect(names('Junior Senior\nReg Senior\nAda Obi')).toEqual(['Junior Senior', 'Reg Senior', 'Ada Obi'])
    // The classes-side-by-side text Astra gave: four pupils in two classes, read as none.
    expect(parseClassList('JSS1A,JSS1B\nAmina,Musa\nDavid,Emmanuel').rows).toEqual([])
    expect(parseClassList('Amina Bello\nChinedu,JSS2').looksLikeRegister).toBe(false)
    // A class, a phone number or an admission number in a name cell: the line is not a name.
    expect(notRead('Chinedu,JSS2\nAmina,08012345678\n0803,Bello\nFatima Yusuf 2B\n12345\n---\n,,')).toEqual([
      { line: 'Chinedu,JSS2', reason: 'not_a_name' },
      { line: 'Amina,08012345678', reason: 'not_a_name' },
      { line: '0803,Bello', reason: 'not_a_name' },
      { line: 'Fatima Yusuf 2B', reason: 'not_a_name' },
      { line: '12345', reason: 'not_a_name' },
      { line: '---', reason: 'not_a_name' },
      { line: ',,', reason: 'no_first_name' },
    ])
    // Other things a spreadsheet cell can hold that are not names.
    expect(notRead('Amina Bello,amina@example.com\n#N/A\nAmina (Zainab) Bello\nAmina\tBello, Jr\nAmina,Bello;JSS')).toEqual([
      { line: 'Amina Bello,amina@example.com', reason: 'not_a_name' },
      { line: '#N/A', reason: 'not_a_name' },
      { line: 'Amina (Zainab) Bello', reason: 'not_a_name' },
      { line: 'Amina Bello, Jr', reason: 'not_a_name' },
      { line: 'Amina,Bello;JSS', reason: 'punctuation' },
    ])
    expect(notRead(',Bello')).toEqual([{ line: ',Bello', reason: 'no_first_name' }])
    // A sex column beside the names: the word is not the pupil's other name. A single letter is left
    // alone, because it may be an initial ("Bello, M").
    expect(notRead('Musa Bello\tMale\nboy;Chinedu Okafor')).toEqual([
      { line: 'Musa Bello Male', reason: 'not_a_name' },
      { line: 'boy;Chinedu Okafor', reason: 'not_a_name' },
    ])
    expect(names('M Bello\nF Okafor\nBello,M\nOkafor S.N.')).toEqual(['M Bello', 'F Okafor', 'Bello M', 'Okafor S.N.'])
    // Initials in a cell of their own are a name, not an "S.N" serial-number heading.
    expect(names('1. Bello, Amina\n2. Okafor, S.N.\nS.N.\tOkafor\nS.N. Ade', true)).toEqual([
      'Amina Bello',
      'S.N. Okafor',
      'Okafor S.N.',
      'Ade S.N.',
    ])
    // A dash, or nothing, where the first name should be is not a list marker: the line has no first name.
    const dashed = parseClassList('Amina\tBello\n-\tYusuf\n1\t\tLawal\nAda\tObi')
    expect(dashed.rows.map(fullName)).toEqual(['Amina Bello', 'Ada Obi'])
    expect(dashed.unread).toEqual([
      { line: '- Yusuf', reason: 'not_a_name' },
      { line: '1 Lawal', reason: 'no_first_name' },
    ])
    // Two cells with no name in either are a row of a table: nothing is read from the text.
    for (const text of ['08031234567,08031234568\nAmina,Musa', 'Amina,Musa\nRoom 1;Room 2']) {
      const parsed = parseClassList(text)
      expect(parsed.rows, text).toEqual([])
      expect(parsed.looksLikeRegister, text).toBe(true)
    }
    // Two cells that are not names for another reason are one line not read, not a table.
    const brackets = parseClassList('Amina (Mimi),Bello (Jr)\nAda,Obi')
    expect(brackets.rows.map(fullName)).toEqual(['Ada Obi'])
    expect(brackets.looksLikeRegister).toBe(false)
    // The hyphens a word processor writes are hyphens.
    expect(names('Amina\tBello\nMary\u2011Jane\tOkafor\u2010Obi\nMusa\tAli')).toEqual(['Amina Bello', 'Mary-Jane Okafor-Obi', 'Musa Ali'])
    // The reason for a quote mark is kept even when the mark is far along the line.
    const farQuote = `${'Amina '.repeat(20)}"Mimi" Bello`
    expect(notRead(farQuote)).toEqual([{ line: farQuote.slice(0, 80), reason: 'quote' }])
    // Quote marks anywhere mean a spreadsheet file, where a cell can run over several lines and the lines
    // in between look like names ("Ikeja"). Nothing is read from it.
    for (const text of ['Amina Bello,"12 Allen Road\nIkeja\nLagos"', '"Amina","Bello"\nChinedu Okafor', 'Amina "Mimi" Bello\nChinedu Okafor']) {
      const parsed = parseClassList(text)
      expect(parsed.rows, text).toEqual([])
      expect(parsed.looksLikeRegister, text).toBe(true)
    }
  })

  it('every register Astra showed being misread now creates nothing it should not', () => {
    // Each of these once produced a wrong pupil without a word. Now the only pupils read are real names
    // standing alone on a line, and everything else is listed as not read.
    const cases: Array<[string, string[]]> = [
      ['Mother Phone,First Name,Surname\n08012345678,Amina,Bello', []],
      ['Address\tFirst Name\tSurname\tParent Phone\n12 Allen Road, Ikeja\tAmina\tBello\t08031234567', []],
      ['Address (Street, Town);First Name;Surname;Class\n12 Allen Road;Amina;Bello;JSS1', []],
      ['S/N,Surname,Other Name(s),Sex,Class\n1,Bello,Amina Zainab,F,JSS1', []],
      ['First Name,Surname,Address\nAmina,Bello,"12 Allen Road\nIkeja"', []],
      ['Full Name,Class\n"Amina Bello\nMusa Bello",JSS1', []],
      ['Pupil’s Name,Class\nAmina Bello,JS1\nChinedu Okafor,JS2', []],
      ['Surname,First Name (s),Middle Name\nBello,Amina,Zainab', []],
      ['Surname,Other Name(s),Full Name\nBello,Amina,Amina Bello', []],
      ['Name,Address\nAmina Bello,"Ikeja\nChinedu Okafor,"Wuse"\nFatima Yusuf,Kano', []],
      ['First Name,Surname,Class\nAmina,Bello,JS1\nFirst Name,Surname,Class\nChinedu,Okafor,JS2', []],
      ['Name,Class\nAmina Bello,JSS1\nClass,Name in full\nJSS2,Chinedu Okafor', []],
      ['Pupil\tParent\'s Name\nAmina Bello\tMusa Bello\nChinedu Okafor\tAda Okafor', []],
      ['Surname,FirstName (required),Other Names\nBello,Amina,Zainab', []],
      ['First Name,Surname,Class\nAmina,Bello,JSS1\nChinedu,JSS2', []],
      ['First Name,Surname,Parent/Guardian Name\nAmina,Bello,Musa Bello', []],
    ]
    for (const [register, expected] of cases) {
      const parsed = parseClassList(register)
      expect(parsed.rows.map(fullName), register).toEqual(expected)
      // Every one of them has a heading row, so every one is refused whole, and the teacher is told.
      expect(parsed.looksLikeRegister, register).toBe(true)
    }
    // What is left that no reader can tell apart: a list with NO headings where two cells of letters sit
    // side by side ("Fatima Yusuf, Kano"). Those are a first and a last name as far as the text says.
    // The teacher is shown every name, and the sign-in name it gives, before anything is created.
    expect(names('Fatima Yusuf,Kano')).toEqual(['Fatima Yusuf Kano'])
  })

  it('says when a name was too long and was cut', () => {
    const long = 'A'.repeat(70)
    const { rows, shortened } = parseClassList(`${long},Bello\nAmina,Bello`)
    expect(rows[0]).toEqual({ firstName: 'A'.repeat(60), lastName: 'Bello' })
    expect(shortened).toHaveLength(1)
    expect(parseClassList('Amina Bello').shortened).toEqual([])
  })

  it('stops at the limit and says so', () => {
    const many = Array.from({ length: MAX_CLASS_LIST_ROWS + 5 }, (_, i) => `Pupil${'x'.repeat(i % 7)} Bello`).join('\n')
    const { rows, tooMany, unread } = parseClassList(many.replace(/Pupil/g, 'Ade'))
    expect(unread).toEqual([])
    expect(rows).toHaveLength(MAX_CLASS_LIST_ROWS)
    expect(tooMany).toBe(true)
    expect(parseClassList('Amina Bello').tooMany).toBe(false)
  })

  it('compares names without caring about case or spacing', () => {
    expect(fullName({ firstName: ' Amina ', lastName: 'Bello' })).toBe('Amina Bello')
    expect(fullName({ firstName: 'Fatima', lastName: '' })).toBe('Fatima')
    expect(sameName('Amina  Bello', 'amina bello')).toBe(true)
    expect(sameName('Amina Bello', 'Amina Bella')).toBe(false)
    expect(nameKey('  Amina   BELLO ')).toBe('amina bello')
    // Each part may be 60 characters; putting them together does not cut the last name short.
    const long = { firstName: 'A'.repeat(60), lastName: 'B'.repeat(60) }
    expect(fullName(long)).toBe(`${'A'.repeat(60)} ${'B'.repeat(60)}`)
    expect(nameKey(fullName(long))).toHaveLength(121)
  })

  it('writes spreadsheet cells that cannot be run as formulas', () => {
    expect(csvCell('Amina Bello')).toBe('"Amina Bello"')
    expect(csvCell('Mary "MJ" Smith')).toBe('"Mary ""MJ"" Smith"')
    // A pupil can edit their own display name. These would run in a spreadsheet that also holds passwords.
    for (const name of ['=HYPERLINK("http://x","y")', '+1+1', '-2+3', '@SUM(A1)', '\tcmd', '\rcmd']) {
      expect(csvCell(name).startsWith(`"'`), name).toBe(true)
    }
  })
})

describe('starting passwords', () => {
  it('has 200 different plain words', () => {
    expect(PASSWORD_WORDS).toHaveLength(200)
    expect(new Set(PASSWORD_WORDS).size).toBe(200)
    for (const word of PASSWORD_WORDS) expect(word).toMatch(/^[a-z]{3,8}$/)
  })

  it('makes word-word-word-number from the source of randomness it is given', () => {
    const picks = [0, 199, 7, 0]
    expect(startingPassword(() => picks.shift()!)).toBe(`${PASSWORD_WORDS[0]}-${PASSWORD_WORDS[199]}-${PASSWORD_WORDS[7]}-100`)
    expect(startingPassword((n) => n - 1)).toBe(`${PASSWORD_WORDS[199]}-${PASSWORD_WORDS[199]}-${PASSWORD_WORDS[199]}-999`)
    // 200 x 200 x 200 x 900: over seven billion.
    expect(PASSWORD_WORDS.length ** 3 * 900).toBe(7_200_000_000)
    expect(startingPassword(() => 0).length).toBeGreaterThanOrEqual(14)
  })

  it('the server draws them from a secure source', () => {
    const server = source('lib/class-accounts.server.ts')
    expect(server).toContain('startingPassword((n) => randomInt(n))')
    expect(server).not.toContain('Math.random')
  })
})

// ── The routes, against a pretend database ──
//
// The pretend database keeps the behaviours the real one has that matter here:
// the sign-up gate (an account is refused without a pass for its address), the
// link from a profile to its account (an account cannot be deleted while its
// profile exists), cascades from a profile, at most 1,000 rows per request, and
// the enrolment function's answers. The function itself, the gate and the
// triggers are tested against a real Postgres in tests/class-accounts-db.test.ts.

type Row = Record<string, unknown>
interface AuthUser {
  id: string
  email: string
  password: string
  app_metadata: Row
  user_metadata: Row
  last_sign_in_at: string | null
}

const db = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Row[]>,
    authUsers: [] as AuthUser[],
    sessions: {} as Record<string, string>,
    publicSignup: false,
    failEnroll: false,
    failPass: false,
    failAccountDelete: false,
    /** The account is made, but the answer is an error (it was lost on the way back). */
    loseCreateAnswer: false,
    /** The pupil is enrolled, but the answer is an error. */
    loseEnrollAnswer: false,
    /** Looking a class record up by its account alone fails. */
    failRecordLookup: false,
    /** The sign-in service answers every "who is this?" with a fault of its own. */
    authDown: false,
    createUserCalls: 0,
    /** The sign-in service refuses to change a password. */
    failPasswordUpdate: false,
    nextId: 1,
    /** How far the database's clock is ahead of the real one, in milliseconds. */
    clockAhead: 0,
    /** Runs just before the database is asked to enrol an account: a test can hold one request here. */
    beforeEnroll: null as null | ((args: Row) => Promise<void>),
  }
  const uuid = () => `00000000-0000-4000-8000-${String(state.nextId++).padStart(12, '0')}`
  const isClass = (email: string) => /@([a-z0-9-]+\.)*class\.sabitek\.app$/.test(email.toLowerCase())
  const SEATS = ['active', 'pending_approval', 'invited']

  class Query {
    private filters: Array<(row: Row) => boolean> = []
    private action: 'select' | 'insert' | 'upsert' | 'delete' = 'select'
    private payload: Row[] = []
    private window: [number, number] | null = null
    private max: number | null = null
    private columns: string[] = []
    constructor(private table: string) {}
    select() {
      return this
    }
    eq(column: string, value: unknown) {
      this.columns.push(column)
      this.filters.push((row) => row[column] === value)
      return this
    }
    in(column: string, values: unknown[]) {
      this.filters.push((row) => values.includes(row[column]))
      return this
    }
    like(column: string, pattern: string) {
      const expression = new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`)
      this.filters.push((row) => expression.test(String(row[column] ?? '')))
      return this
    }
    order() {
      return this
    }
    limit(count: number) {
      this.max = count
      return this
    }
    range(from: number, to: number) {
      this.window = [from, to]
      return this
    }
    insert(rows: Row | Row[]) {
      this.action = 'insert'
      this.payload = Array.isArray(rows) ? rows : [rows]
      return this
    }
    upsert(rows: Row | Row[]) {
      this.action = 'upsert'
      this.payload = Array.isArray(rows) ? rows : [rows]
      return this
    }
    delete() {
      this.action = 'delete'
      return this
    }
    private run(): { data: Row[] | null; error: { message: string } | null } {
      const rows = (state.tables[this.table] ||= [])
      if (this.action === 'insert') {
        if (this.table === 'signup_passes' && state.failPass) return { data: null, error: { message: 'pass not written' } }
        // A pass is one row per account id: the table's primary key.
        if (this.table === 'signup_passes' && this.payload.some((row) => rows.some((existing) => existing.user_id === row.user_id))) {
          return { data: null, error: { message: 'duplicate key value violates unique constraint "signup_passes_pkey"' } }
        }
        for (const row of this.payload) rows.push(this.table === 'signup_passes' ? row : { id: uuid(), ...row })
        return { data: null, error: null }
      }
      if (this.action === 'upsert') {
        for (const row of this.payload) {
          const at = rows.findIndex((existing) => existing.email === row.email)
          if (at >= 0) rows[at] = row
          else rows.push(row)
        }
        return { data: null, error: null }
      }
      if (this.table === 'class_accounts' && state.failRecordLookup && this.columns.join() === 'user_id') {
        return { data: null, error: { message: 'lookup failed' } }
      }
      const matching = rows.filter((row) => this.filters.every((f) => f(row)))
      if (this.action === 'delete') {
        state.tables[this.table] = rows.filter((row) => !matching.includes(row))
        if (this.table === 'users') {
          // What the database does when a profile goes: its class record, seat and staff rows go with it.
          const gone = new Set(matching.map((row) => row.id))
          for (const table of ['class_accounts', 'cohort_members', 'institution_members']) {
            state.tables[table] = (state.tables[table] || []).filter((row) => !gone.has(row.user_id))
          }
        }
        return { data: null, error: null }
      }
      // The data API returns at most 1,000 rows unless a range asks for a page.
      const [from, to] = this.window ?? [0, (this.max ?? 1000) - 1]
      return { data: matching.slice(from, Math.min(to, from + 999) + 1), error: null }
    }
    maybeSingle() {
      const result = this.run()
      return Promise.resolve({ data: result.data?.[0] ?? null, error: result.error })
    }
    single() {
      const result = this.run()
      const row = result.data?.[0] ?? null
      return Promise.resolve({ data: row, error: row ? null : { code: 'PGRST116', message: 'no rows' } })
    }
    then<T>(resolve: (value: { data: Row[] | null; error: { message: string } | null }) => T) {
      return Promise.resolve(this.run()).then(resolve)
    }
  }

  /** What the database function enroll_class_account answers. */
  function enroll(args: Row): string {
    const tables = state.tables
    const cohort = tables.cohorts.find((c) => c.id === args.p_cohort_id)
    const program = cohort && tables.programs.find((p) => p.id === cohort.program_id)
    if (!cohort || !program || program.institution_id !== args.p_institution_id) return 'no_cohort'
    const records = (tables.class_accounts ||= [])
    if (records.some((r) => r.institution_id === args.p_institution_id && r.import_key === args.p_import_key)) return 'same_key'
    // An account belongs to one pupil; one that holds a seat anywhere is in use.
    if (records.some((r) => r.user_id === args.p_user_id) || tables.cohort_members.some((m) => m.user_id === args.p_user_id)) return 'taken'
    // "This is a different pupil" covers the PEOPLE of that name the teacher was shown.
    const same = sameNamePeople(args.p_institution_id, args.p_cohort_id, args.p_name_key)
    if (same.count > 0 && args.p_same_name_seen !== same.mark) return 'same_name'

    if (cohort.seat_limit !== null && cohort.seat_limit !== undefined) {
      const used = tables.cohort_members.filter((m) => m.cohort_id === args.p_cohort_id && SEATS.includes(m.status as string)).length
      if (used >= (cohort.seat_limit as number)) return 'class_full'
    }
    tables.cohort_members.push({
      id: uuid(),
      cohort_id: args.p_cohort_id,
      user_id: args.p_user_id,
      status: 'active',
      sponsorship: args.p_sponsorship ?? 'institution_sponsored',
      invited_by: args.p_actor,
      joined_at: new Date().toISOString(),
    })
    records.push({
      user_id: args.p_user_id,
      institution_id: args.p_institution_id,
      cohort_id: args.p_cohort_id,
      import_key: args.p_import_key,
      name_key: args.p_name_key,
      created_by: args.p_actor,
      // The starting password counts as an attempt from the moment of enrolment.
      password_attempt: args.p_password_attempt ?? null,
      password_attempt_at: args.p_password_attempt ? Date.now() + state.clockAhead : null,
      password_attempt_changes: 0,
      password_attempt_generation: 0,
      // How often the password has changed since, and the count at which it is known (0: as made).
      password_changes: 0,
      password_known_change: args.p_password_attempt ? 0 : null,
    })
    return 'enrolled'
  }

  /**
   * The app's own name rule, as the database's class_name_key applies it to a profile's name. That
   * the two rules agree is tested against the real SQL in class-accounts-db.test.ts.
   */
  const keyOf = (name: unknown) => nameKey(String(name ?? ''))

  /** As the database function class_same_name: who, how many, and a mark for exactly those people. */
  function sameNamePeople(institutionId: unknown, cohortId: unknown, key: unknown): { count: number; mark: string; ids: string[] } {
    const tables = state.tables
    const nameOf = (id: unknown) => keyOf((tables.users || []).find((u) => u.id === id)?.full_name)
    const people = new Set<string>()
    for (const r of tables.class_accounts || []) {
      if (r.institution_id === institutionId && (r.name_key === key || nameOf(r.user_id) === key)) people.add(String(r.user_id))
    }
    for (const m of tables.cohort_members || []) {
      if (m.cohort_id === cohortId && SEATS.includes(m.status as string) && nameOf(m.user_id) === key) people.add(String(m.user_id))
    }
    const ids = [...people].sort()
    // A short mark that stands for exactly these people (the database uses md5 of their ids).
    let hash = 2166136261
    for (const ch of ids.join(',')) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0
    return { count: ids.length, mark: ids.length ? `mark-${ids.length}-${hash.toString(16)}` : '', ids }
  }

  const supabaseAdmin = {
    from: (table: string) => new Query(table),
    rpc: async (name: string, args: Row) => {
      if (name === 'remove_unenrolled_class_account') {
        // As the database function: one step, and only a class account that holds no seat and has no record.
        const tables = state.tables
        const profile = (tables.users || []).find((u) => u.id === args.p_user_id)
        if (!profile) return { data: 'missing', error: null }
        if (!isClass(String(profile.email))) return { data: 'not_class_account', error: null }
        const held =
          (tables.cohort_members || []).some((m) => m.user_id === args.p_user_id) ||
          (tables.class_accounts || []).some((r) => r.user_id === args.p_user_id)
        if (held) return { data: 'enrolled', error: null }
        tables.users = tables.users.filter((u) => u.id !== args.p_user_id)
        return { data: 'removed', error: null }
      }
      if (name === 'account_id_for_email') {
        const wanted = String(args.p_email).trim().toLowerCase()
        return { data: state.authUsers.find((u) => u.email === wanted)?.id ?? null, error: null }
      }
      if (name === 'begin_class_password_attempt') {
        // As the database function: one attempt in hand per pupil, for as long as it could be running.
        const record = (state.tables.class_accounts || []).find((r) => r.user_id === args.p_user_id)
        if (!record) return { data: { missing: true }, error: null }
        const now = Date.now() + state.clockAhead
        const until = Number(record.password_attempt_at ?? 0) + Number(args.p_window_seconds) * 1000
        if (record.password_attempt && record.password_attempt !== args.p_attempt && until > now) {
          return { data: { wait: Math.max(1, Math.ceil((until - now) / 1000)) }, error: null }
        }
        record.password_attempt = args.p_attempt
        record.password_attempt_at = now
        record.password_attempt_changes = record.password_changes
        // Each request that is granted gets a number of its own, even under the same attempt.
        record.password_attempt_generation = Number(record.password_attempt_generation ?? 0) + 1
        return { data: { generation: record.password_attempt_generation }, error: null }
      }
      if (name === 'confirm_class_password_attempt') {
        // A request may claim the password only if it is the latest to have begun and the password
        // changed exactly once since it began. Then the count of changes is the password's revision.
        const record = (state.tables.class_accounts || []).find((r) => r.user_id === args.p_user_id && r.password_attempt === args.p_attempt)
        if (
          !record ||
          record.password_attempt_generation !== args.p_generation ||
          record.password_changes !== Number(record.password_attempt_changes) + 1
        ) {
          return { data: null, error: null }
        }
        record.password_known_change = record.password_changes
        return { data: record.password_changes, error: null }
      }
      if (name === 'class_same_name') {
        return { data: sameNamePeople(args.p_institution_id, args.p_cohort_id, args.p_name_key), error: null }
      }
      if (name === 'add_class_account_to_cohort') {
        const tables = state.tables
        const cohort = tables.cohorts.find((c) => c.id === args.p_cohort_id)
        const program = cohort && tables.programs.find((x) => x.id === cohort.program_id)
        if (!cohort || !program || program.institution_id !== args.p_institution_id) return { data: 'no_cohort', error: null }
        if (!(tables.class_accounts || []).some((r) => r.user_id === args.p_user_id && r.institution_id === args.p_institution_id)) {
          return { data: 'not_class_account', error: null }
        }
        const seat = tables.cohort_members.find((m) => m.cohort_id === args.p_cohort_id && m.user_id === args.p_user_id)
        if (seat && SEATS.includes(seat.status as string)) return { data: 'already_member', error: null }
        if (seat && seat.status === 'completed') return { data: 'completed', error: null }
        if (cohort.seat_limit !== null && cohort.seat_limit !== undefined) {
          const used = tables.cohort_members.filter((m) => m.cohort_id === args.p_cohort_id && SEATS.includes(m.status as string)).length
          if (used >= (cohort.seat_limit as number)) return { data: 'class_full', error: null }
        }
        if (seat) seat.status = 'active'
        else tables.cohort_members.push({ id: uuid(), cohort_id: args.p_cohort_id, user_id: args.p_user_id, status: 'active', invited_by: args.p_actor })
        return { data: 'added', error: null }
      }
      if (name !== 'enroll_class_account') return { data: null, error: { message: `unknown function ${name}` } }
      if (state.beforeEnroll) await state.beforeEnroll(args)
      if (state.failEnroll) return { data: null, error: { message: 'enrol failed' } }
      const outcome = enroll(args)
      if (state.loseEnrollAnswer) return { data: null, error: { message: 'connection lost' } }
      return { data: outcome, error: null }
    },
    auth: {
      getUser: async (token: string) => {
        if (state.authDown) return { data: { user: null }, error: { status: 503, message: 'Service Unavailable' } }
        const id = state.sessions[token]
        const account = state.authUsers.find((u) => u.id === id)
        return id
          ? { data: { user: { id, email: account?.email } }, error: null }
          : { data: { user: null }, error: { status: 401 } }
      },
      admin: {
        createUser: async (input: { id?: string; email: string; password: string; app_metadata: Row; user_metadata: Row }) => {
          state.createUserCalls++
          const email = input.email.toLowerCase()
          if (state.authUsers.some((u) => u.email === email)) {
            return {
              data: { user: null },
              error: { status: 422, code: 'email_exists', message: 'A user with this email address has already been registered' },
            }
          }
          // An id belongs to one account: the table's primary key.
          if (input.id && state.authUsers.some((u) => u.id === input.id)) {
            return { data: { user: null }, error: { status: 500, code: 'unexpected_failure', message: 'Database error creating new user' } }
          }
          // The sign-up gate. It runs before the app metadata is written, so that is not what it looks at.
          const passes = (state.tables.signup_passes ||= [])
          // A pass names the address and the id the account will have. Both must match.
          const pass = passes.find(
            (p) => p.email === email && p.user_id === input.id && new Date(p.expires_at as string) > new Date()
          )
          const allowed = isClass(email) ? pass?.purpose === 'class_account' : !!pass || state.publicSignup
          if (pass) state.tables.signup_passes = passes.filter((p) => p !== pass)
          if (!allowed) {
            // A refused insert rolls back, and the pass with it.
            if (pass) state.tables.signup_passes.push(pass)
            return { data: { user: null }, error: { status: 500, code: 'unexpected_failure', message: 'Database error creating new user' } }
          }
          const user: AuthUser = {
            id: input.id ?? uuid(),
            email,
            password: input.password,
            app_metadata: input.app_metadata,
            user_metadata: input.user_metadata,
            last_sign_in_at: null,
          }
          state.authUsers.push(user)
          // What the database trigger does for every new account.
          ;(state.tables.users ||= []).push({
            id: user.id,
            email,
            full_name: input.user_metadata.full_name,
            role: 'learner',
            is_super_admin: false,
            platform_role: null,
            status: 'active',
          })
          if (state.loseCreateAnswer) return { data: { user: null }, error: { status: 0, message: 'connection lost' } }
          return { data: { user }, error: null }
        },
        getUserById: async (id: string) => {
          const user = state.authUsers.find((u) => u.id === id)
          return user ? { data: { user }, error: null } : { data: { user: null }, error: { status: 404 } }
        },
        updateUserById: async (id: string, change: { password: string }) => {
          const user = state.authUsers.find((u) => u.id === id)
          if (!user) return { data: { user: null }, error: { message: 'not found' } }
          if (state.failPasswordUpdate) return { data: { user: null }, error: { message: 'update refused' } }
          user.password = change.password
          // What the database trigger does whenever a password changes: it counts the change.
          for (const record of state.tables.class_accounts || []) {
            if (record.user_id === id) record.password_changes = Number(record.password_changes ?? 0) + 1
          }
          return { data: { user }, error: null }
        },
        deleteUser: async (id: string) => {
          // The profile refers to the account with no cascade: the account cannot go first.
          if ((state.tables.users || []).some((u) => u.id === id)) {
            return { data: null, error: { message: 'update or delete on table "users" violates foreign key constraint "users_id_fkey"' } }
          }
          if (state.failAccountDelete) return { data: null, error: { message: 'delete failed' } }
          state.authUsers = state.authUsers.filter((u) => u.id !== id)
          return { data: null, error: null }
        },
      },
    },
  }
  return { state, supabaseAdmin, uuid }
})

vi.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: db.supabaseAdmin, supabaseAdminUntyped: db.supabaseAdmin }))

const SCHOOL = 'inst-school'
const OTHER_SCHOOL = 'inst-other'
const PENDING_SCHOOL = 'inst-pending'
const COHORT = 'cohort-1'
const SECOND_COHORT = 'cohort-2'
const THIRD_COHORT = 'cohort-3'
const OTHER_COHORT = 'cohort-other'
const PENDING_COHORT = 'cohort-pending'

/** A signed-in person: a profile, a session token, and optionally a role at a school. */
function person(
  name: string,
  membership?: { institution: string; role: string; status?: string },
  profile: { superAdmin?: boolean; status?: string } = {}
) {
  const id = db.uuid()
  db.state.tables.users.push({
    id,
    email: `${name}@example.com`,
    full_name: name,
    role: 'learner',
    is_super_admin: profile.superAdmin === true,
    platform_role: null,
    status: profile.status ?? 'active',
  })
  db.state.authUsers.push({ id, email: `${name}@example.com`, password: 'x', app_metadata: {}, user_metadata: {}, last_sign_in_at: null })
  db.state.sessions[`token-${name}`] = id
  if (membership?.role === 'facilitator') db.state.tables.cohort_facilitators.push({ cohort_id: COHORT, user_id: id })
  if (membership) {
    db.state.tables.institution_members.push({
      id: db.uuid(),
      institution_id: membership.institution,
      user_id: id,
      role: membership.role,
      status: membership.status ?? 'active',
    })
  }
  return { id, token: `token-${name}` }
}

beforeEach(() => {
  db.state.nextId = 1
  db.state.publicSignup = false
  db.state.failEnroll = false
  db.state.failPass = false
  db.state.failAccountDelete = false
  db.state.loseCreateAnswer = false
  db.state.loseEnrollAnswer = false
  db.state.failRecordLookup = false
  db.state.authDown = false
  db.state.createUserCalls = 0
  db.state.clockAhead = 0
  db.state.failPasswordUpdate = false
  db.state.beforeEnroll = null
  db.state.authUsers = []
  db.state.sessions = {}
  db.state.tables = {
    users: [],
    institution_members: [],
    cohort_facilitators: [],
    institution_invites: [],
    audit_logs: [],
    cohort_members: [],
    class_accounts: [],
    signup_passes: [],
    institutions: [
      { id: SCHOOL, name: 'GSS Wuse', slug: 'gss-wuse', status: 'approved' },
      { id: OTHER_SCHOOL, name: 'Other School', slug: 'other-school', status: 'approved' },
      { id: PENDING_SCHOOL, name: 'Pending School', slug: 'pending-school', status: 'pending' },
    ],
    programs: [
      { id: 'program-1', institution_id: SCHOOL },
      { id: 'program-other', institution_id: OTHER_SCHOOL },
      { id: 'program-pending', institution_id: PENDING_SCHOOL },
    ],
    cohorts: [
      { id: COHORT, name: 'JSS 1A', status: 'active', seat_limit: null, default_sponsorship: 'institution_sponsored', program_id: 'program-1' },
      { id: SECOND_COHORT, name: 'JSS 1B', status: 'active', seat_limit: null, default_sponsorship: null, program_id: 'program-1' },
      { id: THIRD_COHORT, name: 'JSS 1C', status: 'active', seat_limit: null, default_sponsorship: null, program_id: 'program-1' },
      { id: OTHER_COHORT, name: 'Other class', status: 'active', seat_limit: null, default_sponsorship: null, program_id: 'program-other' },
      { id: PENDING_COHORT, name: 'Pending class', status: 'active', seat_limit: null, default_sponsorship: null, program_id: 'program-pending' },
    ],
  }
})

let keyCounter = 0
const newKey = () => `11111111-1111-4111-8111-${String(++keyCounter).padStart(12, '0')}`
/** Pupils as the page sends them: a name and a key each. */
const pupils = (...names: string[]) =>
  names.map((n) => ({ first_name: n.split(' ')[0], last_name: n.split(' ').slice(1).join(' '), key: newKey() }))

async function createList(token: string | null, body: unknown, cohort = COHORT) {
  const { POST } = await import('@/app/api/cohorts/[id]/class-list/route')
  return POST(
    new NextRequest(`https://www.sabitek.app/api/cohorts/${cohort}/class-list`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: cohort }) }
  )
}
async function readList(token: string, cohort = COHORT) {
  const { GET } = await import('@/app/api/cohorts/[id]/class-list/route')
  return GET(
    new NextRequest(`https://www.sabitek.app/api/cohorts/${cohort}/class-list`, { headers: { authorization: `Bearer ${token}` } }),
    { params: Promise.resolve({ id: cohort }) }
  )
}
async function newPassword(token: string | null, userId: string, cohort = COHORT, attempt: string | null = newKey()) {
  const { POST } = await import('@/app/api/cohorts/[id]/class-list/[userId]/password/route')
  return POST(
    new NextRequest(`https://www.sabitek.app/api/cohorts/${cohort}/class-list/${userId}/password`, {
      method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(attempt ? { body: JSON.stringify({ attempt }) } : {}),
    }),
    { params: Promise.resolve({ id: cohort, userId }) }
  )
}

const admin = () => person('admin', { institution: SCHOOL, role: 'institution_admin' })
const teacher = () => person('teacher', { institution: SCHOOL, role: 'facilitator' })
const PASSWORD = /^[a-z]{3,8}-[a-z]{3,8}-[a-z]{3,8}-\d{3}$/
const accountOf = (email: string) => db.state.authUsers.find((u) => u.email === email)
const classAccounts = () => db.state.authUsers.filter((u) => u.email.endsWith('.class.sabitek.app'))

describe('creating a class list', () => {
  it('an organisation admin makes one account per pupil, in the cohort, with a sign-in name and a starting password', async () => {
    const boss = admin()
    const sent = pupils('Amina Bello', 'Chinedu Okafor')
    const res = await createList(boss.token, { pupils: sent })
    expect(res.status).toBe(201)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const { results, created } = await res.json()
    expect(created).toBe(2)
    expect(results.map((r: Row) => [r.status, r.sign_in_name, r.key])).toEqual([
      ['created', 'amina.bello@gss-wuse', sent[0].key],
      ['created', 'chinedu.okafor@gss-wuse', sent[1].key],
    ])
    // The account's id is the one the pass named.
    expect(results[0].user_id).toMatch(/^[0-9a-f-]{36}$/)
    for (const row of results) expect(row.password).toMatch(PASSWORD)
    expect(results[0].password).not.toBe(results[1].password)

    const account = accountOf('amina.bello@gss-wuse.class.sabitek.app')!
    expect(account.password).toBe(results[0].password)
    // The server's mark. The pupil's own metadata carries a name and nothing that could raise their role.
    expect(account.app_metadata).toEqual({ provisioned_by: 'server', class_account: true, institution_id: SCHOOL })
    expect(account.user_metadata).toEqual({ full_name: 'Amina Bello' })
    expect(db.state.tables.users.find((u) => u.id === account.id)).toMatchObject({ role: 'learner', is_super_admin: false })

    expect(db.state.tables.cohort_members.find((m) => m.user_id === account.id)).toMatchObject({
      cohort_id: COHORT,
      status: 'active',
      sponsorship: 'institution_sponsored',
      invited_by: boss.id,
    })
    expect(db.state.tables.class_accounts.find((r) => r.user_id === account.id)).toEqual({
      user_id: account.id,
      institution_id: SCHOOL,
      cohort_id: COHORT,
      import_key: sent[0].key,
      name_key: 'amina bello',
      created_by: boss.id,
      // The starting password counts as an attempt in hand from the enrolment, and is known at revision 0.
      password_attempt: expect.stringMatching(/^[0-9a-f-]{36}$/),
      password_attempt_at: expect.any(Number),
      password_attempt_changes: 0,
      password_attempt_generation: 0,
      password_changes: 0,
      password_known_change: 0,
    })
    // Each pass was used up.
    expect(db.state.tables.signup_passes).toEqual([])
    // Who did it is recorded; no password is.
    const log = db.state.tables.audit_logs
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ actor_user_id: boss.id, action: 'class_list.accounts_created', entity_id: COHORT })
    expect(JSON.stringify(log)).not.toContain(results[0].password)
  })

  it('the sign-in service refuses an account that has no pass, so the route writes one first', async () => {
    // The pretend sign-up gate, as the real one: the server mark alone opens nothing.
    const refused = await db.supabaseAdmin.auth.admin.createUser({
      email: 'direct@gss-wuse.class.sabitek.app',
      password: 'x',
      app_metadata: { provisioned_by: 'server', class_account: true },
      user_metadata: {},
    })
    expect(refused.error?.message).toBe('Database error creating new user')
    // A pass for the address opens nothing for a request that does not carry the id it names
    // (an ordinary sign-up cannot choose its id), and a pass of another kind does not open a school sign-in name.
    const passId = '22222222-2222-4222-8222-222222222222'
    const pass = (purpose: string) =>
      (db.state.tables.signup_passes = [
        { email: 'direct@gss-wuse.class.sabitek.app', user_id: passId, purpose, expires_at: new Date(Date.now() + 60_000).toISOString() },
      ])
    const attempt = (id?: string) =>
      db.supabaseAdmin.auth.admin.createUser({ id, email: 'direct@gss-wuse.class.sabitek.app', password: 'x', app_metadata: {}, user_metadata: {} })
    pass('class_account')
    expect((await attempt()).error?.message).toBe('Database error creating new user')
    expect((await attempt('33333333-3333-4333-8333-333333333333')).error?.message).toBe('Database error creating new user')
    pass('institution_application')
    expect((await attempt(passId)).error?.message).toBe('Database error creating new user')
    pass('class_account')
    expect((await attempt(passId)).data.user?.id).toBe(passId)
    db.state.authUsers = db.state.authUsers.filter((u) => u.id !== passId)
    db.state.tables.users = db.state.tables.users.filter((u) => u.id !== passId)

    // If the pass cannot be written, nothing is attempted and nothing is left.
    const boss = admin()
    db.state.failPass = true
    db.state.createUserCalls = 0
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await createList(boss.token, { pupils: pupils('Amina Bello') })
    quiet.mockRestore()
    expect((await res.json()).results[0].status).toBe('failed')
    expect(db.state.createUserCalls).toBe(0)
    expect(classAccounts()).toEqual([])

    const server = source('lib/class-accounts.server.ts')
    const pass1 = server.indexOf("await issueSignupPass(email, 'class_account')")
    expect(pass1).toBeGreaterThan(-1)
    expect(pass1).toBeLessThan(server.indexOf('auth.admin.createUser('))
    expect(server).toContain('id: userId,')
  })

  it('a program manager and a platform admin may too', async () => {
    const manager = person('manager', { institution: SCHOOL, role: 'program_manager' })
    const platform = person('platform', undefined, { superAdmin: true })
    expect((await createList(manager.token, { pupils: pupils('Amina Bello') })).status).toBe(201)
    expect((await createList(platform.token, { pupils: pupils('Chinedu Okafor') })).status).toBe(201)
  })

  it('nobody else may: signed out, a learner, a teacher, a suspended member, another school, or an admin suspended on the platform', async () => {
    const learner = person('learner')
    const staff = teacher()
    const suspended = person('suspended', { institution: SCHOOL, role: 'institution_admin', status: 'suspended' })
    const elsewhere = person('elsewhere', { institution: OTHER_SCHOOL, role: 'institution_admin' })
    // Their membership row still says active admin; the platform has suspended the person.
    const banned = person('banned', { institution: SCHOOL, role: 'institution_admin' }, { status: 'suspended' })
    const bannedPlatform = person('banned-platform', undefined, { superAdmin: true, status: 'suspended' })
    const body = { pupils: pupils('Amina Bello') }
    expect((await createList(null, body)).status).toBe(401)
    for (const who of [learner, staff, suspended, elsewhere, banned, bannedPlatform]) {
      expect((await createList(who.token, body)).status).toBe(403)
    }
    expect(classAccounts()).toEqual([])
  })

  it('refuses a cohort that does not exist, a school that is not approved (for a platform admin too), and a closed cohort', async () => {
    const boss = admin()
    const body = { pupils: pupils('Amina Bello') }
    expect((await createList(boss.token, body, 'no-such-cohort')).status).toBe(404)

    const pendingAdmin = person('pending-admin', { institution: PENDING_SCHOOL, role: 'institution_admin' })
    const platform = person('platform', undefined, { superAdmin: true })
    expect((await createList(pendingAdmin.token, body, PENDING_COHORT)).status).toBe(403)
    expect((await createList(platform.token, body, PENDING_COHORT)).status).toBe(403)

    db.state.tables.cohorts.find((c) => c.id === COHORT)!.status = 'closed'
    expect((await createList(boss.token, body)).status).toBe(400)
    expect(classAccounts()).toEqual([])
  })

  it('refuses a list it cannot read, an empty one, more than ten at a time, a pupil with no key, and one key used twice', async () => {
    const boss = admin()
    const [one, two] = pupils('Amina Bello', 'Chinedu Okafor')
    for (const body of [
      null,
      {},
      { pupils: [] },
      { pupils: pupils(...Array.from({ length: 11 }, (_, i) => `Pupil Number${i}`)) },
      { pupils: [{ first_name: '', last_name: 'Bello', key: one.key }] },
      { pupils: [{ first_name: 'Amina', last_name: 'Bello' }] },
      { pupils: [{ first_name: 'Amina', last_name: 'Bello', key: 'not-a-key' }] },
      { pupils: [one, { ...two, key: one.key }] },
    ]) {
      expect((await createList(boss.token, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect(classAccounts()).toEqual([])
  })

  it('sending the same pupils again makes nobody twice and changes nobody\'s password', async () => {
    const boss = admin()
    const sent = pupils('Amina Bello', 'Chinedu Okafor')
    const first = (await (await createList(boss.token, { pupils: sent })).json()).results

    // The page, which never saw the answer, sends the same pupils again.
    const again = await createList(boss.token, { pupils: sent })
    expect(again.status).toBe(200)
    const { results, created } = await again.json()
    expect(created).toBe(0)
    expect(classAccounts()).toHaveLength(2)
    expect(db.state.tables.cohort_members).toHaveLength(2)
    expect(results).toEqual([
      { ...sent[0], status: 'already_created', user_id: first[0].user_id, sign_in_name: 'amina.bello@gss-wuse' },
      { ...sent[1], status: 'already_created', user_id: first[1].user_id, sign_in_name: 'chinedu.okafor@gss-wuse' },
    ])
    // No password is in the answer, and the ones first handed out still work.
    expect(JSON.stringify(results)).not.toContain('password')
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe(first[0].password)
    expect(accountOf('chinedu.okafor@gss-wuse.class.sabitek.app')!.password).toBe(first[1].password)
    // Nothing more was written to the record of who made what.
    expect(db.state.tables.audit_logs).toHaveLength(1)
  })

  it('a key is honoured only for exactly what it made: same person, same pupil, same cohort', async () => {
    const boss = admin()
    const [sent] = pupils('Amina Bello')
    await createList(boss.token, { pupils: [sent] })
    const password = accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password

    const manager = person('manager', { institution: SCHOOL, role: 'program_manager' })
    const tries = [
      // Another manager of the same school, holding the key.
      await createList(manager.token, { pupils: [sent] }),
      // The same person, the same key, another cohort of the school.
      await createList(boss.token, { pupils: [sent] }, SECOND_COHORT),
      // The same key with another pupil's name.
      await createList(boss.token, { pupils: [{ ...sent, first_name: 'Chinedu', last_name: 'Okafor' }] }),
    ]
    for (const res of tries) {
      const [row] = (await res.json()).results
      expect(row.status).toBe('failed')
      // Nothing about the account the key belongs to is given away.
      expect(row.user_id).toBeUndefined()
      expect(row.sign_in_name).toBeUndefined()
    }
    expect(classAccounts()).toHaveLength(1)
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe(password)
  })

  it('the same pupil sent by two requests at the same moment ends up as one account with one password, shown once', async () => {
    const boss = admin()
    const sent = pupils('Amina Bello')
    const [a, b] = await Promise.all([createList(boss.token, { pupils: sent }), createList(boss.token, { pupils: sent })])
    const answers = [(await a.json()).results[0], (await b.json()).results[0]]
    expect(classAccounts()).toHaveLength(1)
    expect(db.state.tables.cohort_members).toHaveLength(1)
    expect(db.state.tables.class_accounts).toHaveLength(1)
    const only = classAccounts()[0]
    expect(answers.map((r) => r.user_id)).toEqual([only.id, only.id])
    // Both requests were after the SAME account (its id comes from the pupil's key), so there was never a
    // second one to remove. One answer made it and carries its password. The other carries none: it says
    // the account exists, or, if the first had not finished, that it could not tell.
    const made = answers.find((r) => r.status === 'created')!
    expect(made.password).toBe(only.password)
    const other = answers.find((r) => r !== made)!
    expect(['already_created', 'failed']).toContain(other.status)
    expect(other.password).toBeUndefined()
    expect(db.state.tables.users.filter((u) => String(u.email).endsWith('.class.sabitek.app'))).toHaveLength(1)
    // Sending the pupil again says the account exists, and changes nothing.
    const again = (await (await createList(boss.token, { pupils: sent })).json()).results[0]
    expect(again).toMatchObject({ status: 'already_created', user_id: only.id })
    expect(classAccounts()).toHaveLength(1)
    expect(classAccounts()[0].password).toBe(made.password)
  })

  it('an answer lost on the way back does not cost a pupil their account', async () => {
    const boss = admin()
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})

    // The sign-in service made the account, but its answer never arrived. The request looks under the id
    // it chose (nobody else knows it), finds the account, and carries on with the password it sent.
    db.state.loseCreateAnswer = true
    const first = (await (await createList(boss.token, { pupils: pupils('Amina Bello') })).json()).results[0]
    db.state.loseCreateAnswer = false
    expect(first).toMatchObject({ status: 'created', sign_in_name: 'amina.bello@gss-wuse' })
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')).toMatchObject({ id: first.user_id, password: first.password })
    expect(db.state.tables.cohort_members.filter((m) => m.user_id === first.user_id)).toHaveLength(1)

    // The database enrolled the pupil, but its answer never arrived: the account is kept, not removed.
    db.state.loseEnrollAnswer = true
    const second = (await (await createList(boss.token, { pupils: pupils('Chinedu Okafor') })).json()).results[0]
    db.state.loseEnrollAnswer = false
    expect(second).toMatchObject({ status: 'created', sign_in_name: 'chinedu.okafor@gss-wuse' })
    expect(accountOf('chinedu.okafor@gss-wuse.class.sabitek.app')!.password).toBe(second.password)
    expect(db.state.tables.class_accounts.filter((r) => r.user_id === second.user_id)).toHaveLength(1)

    // The answer is lost and the record cannot be read either: the account is left alone and written down.
    db.state.loseEnrollAnswer = true
    db.state.failRecordLookup = true
    const third = (await (await createList(boss.token, { pupils: pupils('Fatima Yusuf') })).json()).results[0]
    quiet.mockRestore()
    // It was written down as uncertain. A second look, by the pupil's key, then found that the pupil
    // is enrolled after all: the teacher is told the account exists and can give it a new password.
    const kept = accountOf('fatima.yusuf@gss-wuse.class.sabitek.app')!
    expect(kept).toBeDefined()
    expect(third).toMatchObject({ status: 'already_created', user_id: kept.id })
    expect(third.password).toBeUndefined()
    expect(db.state.tables.audit_logs.find((l) => l.action === 'class_list.cleanup_failed')).toMatchObject({
      after: { institution_id: SCHOOL, user_ids: [kept.id] },
    })
  })

  it('does not make a second account for a name already in the class, unless told they are different pupils', async () => {
    const boss = admin()
    await createList(boss.token, { pupils: pupils('Amina Bello') })
    const second = pupils('amina  BELLO', 'Fatima Yusuf')
    const res = await createList(boss.token, { pupils: second })
    const { results } = await res.json()
    expect(results.map((r: Row) => [r.status, r.sign_in_name])).toEqual([
      ['already_in_class', 'amina.bello@gss-wuse'],
      ['created', 'fatima.yusuf@gss-wuse'],
    ])
    // The teacher says they are different pupils. Same key as before: it never made an account.
    expect(results[0].same_name_count).toBe(1)
    // "They are different pupils" must carry the mark of the people the teacher was shown.
    expect(results[0].same_name_mark).toEqual(expect.any(String))
    expect((await createList(boss.token, { pupils: [second[0]], allow_same_name: true })).status).toBe(400)
    const shownOne = results[0].same_name_mark
    const forced = await createList(boss.token, { pupils: [{ ...second[0], same_name_seen: shownOne }], allow_same_name: true })
    const made = (await forced.json()).results[0]
    expect(made).toMatchObject({ status: 'created', sign_in_name: 'amina.bello2@gss-wuse' })

    // A confirmation covers the people who were shown. The teacher reloads, sees ONE Amina still (the
    // page is behind), sends a third key and confirms against that one. There are two now: nothing is
    // made, and the teacher is shown them as they are.
    const [stale] = pupils('Amina Bello')
    const again = (await (await createList(boss.token, { pupils: [{ ...stale, same_name_seen: shownOne }], allow_same_name: true })).json()).results[0]
    expect(again).toMatchObject({ status: 'already_in_class', same_name_count: 2 })
    expect(again.same_name_mark).not.toBe(shownOne)
    expect(classAccounts().filter((a) => a.email.startsWith('amina.bello'))).toHaveLength(2)
    expect(db.state.tables.users.filter((u) => String(u.email).startsWith('amina.bello'))).toHaveLength(2)
    // Shown the two, and confirmed: a third Amina, on purpose.
    const third = (await (await createList(boss.token, { pupils: [{ ...stale, same_name_seen: again.same_name_mark }], allow_same_name: true })).json()).results[0]
    expect(third).toMatchObject({ status: 'created', sign_in_name: 'amina.bello3@gss-wuse' })
    // A member who joined with their own email and has the same name is noticed too.
    const emailMember = person('Zainab Musa')
    db.state.tables.users.find((u) => u.id === emailMember.id)!.full_name = 'Zainab Musa'
    db.state.tables.cohort_members.push({ id: db.uuid(), cohort_id: COHORT, user_id: emailMember.id, status: 'active' })
    const clash = (await (await createList(boss.token, { pupils: pupils('Zainab Musa') })).json()).results[0]
    expect(clash).toMatchObject({ status: 'already_in_class', sign_in_name: null })
  })

  it('the database has the last word on a same name: a pupil added by someone else a moment ago is not made twice', async () => {
    const boss = admin()
    // Nobody of this name when the request looks. Another request enrols one in the moment between
    // this request making its account and the database being asked to enrol it.
    let provisional: string | null = null
    const rival = db.uuid()
    const rivalEmail = 'amina.bello2@gss-wuse.class.sabitek.app'
    db.state.beforeEnroll = async (args) => {
      if (provisional) return
      provisional = String(args.p_user_id)
      // The account this request made exists at this point.
      expect(db.state.authUsers.some((u) => u.id === provisional && u.email === 'amina.bello@gss-wuse.class.sabitek.app')).toBe(true)
      // The other request's pupil, as the database would hold her: a sign-in account, a profile, a
      // class record and a seat in the other class.
      db.state.authUsers.push({ id: rival, email: rivalEmail, password: 'x', app_metadata: {}, user_metadata: {}, last_sign_in_at: null })
      db.state.tables.users.push({ id: rival, email: rivalEmail, full_name: 'Amina Bello' })
      db.state.tables.class_accounts.push({ user_id: rival, institution_id: SCHOOL, cohort_id: SECOND_COHORT, import_key: newKey(), name_key: 'amina bello' })
      db.state.tables.cohort_members.push({ id: db.uuid(), cohort_id: SECOND_COHORT, user_id: rival, status: 'active' })
    }
    const res = await createList(boss.token, { pupils: pupils('Amina Bello') })
    // The teacher is asked, and is shown that very pupil: who she is, and that she is in another class.
    expect((await res.json()).results[0]).toMatchObject({
      status: 'already_in_class',
      same_name_count: 1,
      matches: [{ user_id: rival, sign_in_name: 'amina.bello2@gss-wuse', in_this_class: false }],
    })
    // An account WAS made for the attempt, and it was removed again: profile, sign-in account and all.
    // The other pupil is untouched.
    expect(provisional).not.toBeNull()
    expect(db.state.authUsers.some((u) => u.id === provisional)).toBe(false)
    expect(classAccounts().map((u) => u.id)).toEqual([rival])
    expect(db.state.tables.class_accounts.map((r) => r.user_id)).toEqual([rival])
    expect(db.state.tables.users.filter((u) => String(u.email).endsWith('.class.sabitek.app')).map((u) => u.id)).toEqual([rival])
    expect(db.state.tables.cohort_members.map((m) => m.user_id)).toEqual([rival])
  })

  it('finds the next free number in one look, instead of trying names one by one', async () => {
    const boss = admin()
    for (const local of ['amina.bello', 'amina.bello2', 'amina.bello4', 'amina.bellow']) {
      db.state.tables.users.push({ id: db.uuid(), email: `${local}@gss-wuse.class.sabitek.app`, full_name: 'x' })
      db.state.authUsers.push({ id: db.uuid(), email: `${local}@gss-wuse.class.sabitek.app`, password: 'x', app_metadata: {}, user_metadata: {}, last_sign_in_at: null })
    }
    db.state.createUserCalls = 0
    const res = await createList(boss.token, { pupils: pupils('Amina Bello') }, SECOND_COHORT)
    expect((await res.json()).results[0]).toMatchObject({ status: 'created', sign_in_name: 'amina.bello3@gss-wuse' })
    expect(db.state.createUserCalls).toBe(1)
  })

  it('when a name is taken in the same moment, the next number is tried and the unused pass is withdrawn', async () => {
    const boss = admin()
    // The profile list has not caught up, but the account exists: the sign-in service says "already registered".
    db.state.authUsers.push({ id: db.uuid(), email: 'amina.bello@gss-wuse.class.sabitek.app', password: 'x', app_metadata: {}, user_metadata: {}, last_sign_in_at: null })
    const res = await createList(boss.token, { pupils: pupils('Amina Bello') })
    expect((await res.json()).results[0]).toMatchObject({ status: 'created', sign_in_name: 'amina.bello2@gss-wuse' })
    expect(db.state.tables.signup_passes).toEqual([])
  })

  it('the same name at two schools gives two unrelated accounts', async () => {
    const boss = admin()
    const otherBoss = person('other-admin', { institution: OTHER_SCHOOL, role: 'institution_admin' })
    const here = (await (await createList(boss.token, { pupils: pupils('Amina Bello') })).json()).results[0]
    const there = (await (await createList(otherBoss.token, { pupils: pupils('Amina Bello') }, OTHER_COHORT)).json()).results[0]
    expect(here.sign_in_name).toBe('amina.bello@gss-wuse')
    expect(there.sign_in_name).toBe('amina.bello@other-school')
    expect(here.user_id).not.toBe(there.user_id)
  })

  it('stops at the seat limit, counting everyone who already holds a seat', async () => {
    const boss = admin()
    db.state.tables.cohorts.find((c) => c.id === COHORT)!.seat_limit = 3
    const existing = person('already-here')
    db.state.tables.cohort_members.push({ id: db.uuid(), cohort_id: COHORT, user_id: existing.id, status: 'invited' })
    const res = await createList(boss.token, { pupils: pupils('Amina Bello', 'Chinedu Okafor', 'Fatima Yusuf') })
    const { results } = await res.json()
    expect(results.map((r: Row) => r.status)).toEqual(['created', 'created', 'class_full'])
    expect(classAccounts()).toHaveLength(2)
  })

  it('when someone else takes the last seat in the same moment, the pupil is told the class is full and no account is left', async () => {
    const boss = admin()
    const original = db.supabaseAdmin.rpc
    // The seat goes between this request reading the class and the database enrolling the pupil.
    db.supabaseAdmin.rpc = async (name: string, args: Row) =>
      name === 'enroll_class_account' ? { data: 'class_full', error: null } : original(name, args)
    try {
      const res = await createList(boss.token, { pupils: pupils('Amina Bello') })
      expect((await res.json()).results[0].status).toBe('class_full')
    } finally {
      db.supabaseAdmin.rpc = original
    }
    expect(classAccounts()).toEqual([])
    expect(db.state.tables.users.filter((u) => String(u.email).endsWith('.class.sabitek.app'))).toEqual([])
  })

  it('a definite "no" from the database removes the account again: profile first, then the account', async () => {
    const boss = admin()
    const original = db.supabaseAdmin.rpc
    db.supabaseAdmin.rpc = async (name: string, args: Row) =>
      name === 'enroll_class_account' ? { data: 'no_cohort', error: null } : original(name, args)
    let res
    try {
      res = await createList(boss.token, { pupils: pupils('Amina Bello') })
    } finally {
      db.supabaseAdmin.rpc = original
    }
    expect(res.status).toBe(200)
    expect((await res.json()).results[0].status).toBe('failed')
    // Nothing is left: no account, no profile, no seat, no record, nothing to tidy up.
    expect(classAccounts()).toEqual([])
    expect(db.state.tables.users.filter((u) => String(u.email).endsWith('.class.sabitek.app'))).toEqual([])
    expect(db.state.tables.cohort_members).toEqual([])
    expect(db.state.tables.audit_logs).toEqual([])
    // The name is free for the next attempt.
    const retry = await createList(boss.token, { pupils: pupils('Amina Bello') })
    expect((await retry.json()).results[0]).toMatchObject({ status: 'created', sign_in_name: 'amina.bello@gss-wuse' })
  })

  it('an account is not removed when something else has given it a seat, or when it cannot be removed: it is written down', async () => {
    const boss = admin()
    const original = db.supabaseAdmin.rpc
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // The database says "class full", but the account has a seat (another route put it in a cohort).
      db.supabaseAdmin.rpc = async (name: string, args: Row) => {
        if (name !== 'enroll_class_account') return original(name, args)
        db.state.tables.cohort_members.push({ id: db.uuid(), cohort_id: SECOND_COHORT, user_id: args.p_user_id, status: 'active' })
        return { data: 'class_full', error: null }
      }
      const seated = (await (await createList(boss.token, { pupils: pupils('Amina Bello') })).json()).results[0]
      expect(seated.status).toBe('class_full')
      expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')).toBeDefined()

      // The database says "class full" and the account cannot be deleted.
      db.supabaseAdmin.rpc = async (name: string, args: Row) =>
        name === 'enroll_class_account' ? { data: 'class_full', error: null } : original(name, args)
      db.state.failAccountDelete = true
      await createList(boss.token, { pupils: pupils('Chinedu Okafor') })
    } finally {
      db.supabaseAdmin.rpc = original
      quiet.mockRestore()
    }
    const left = [accountOf('amina.bello@gss-wuse.class.sabitek.app')!, accountOf('chinedu.okafor@gss-wuse.class.sabitek.app')!]
    expect(db.state.tables.audit_logs.map((l) => [l.action, (l.after as Row).user_ids])).toEqual([
      ['class_list.cleanup_failed', [left[0].id]],
      ['class_list.cleanup_failed', [left[1].id]],
    ])
  })

  it('when the database gives no answer at all, the account is left alone and written down, never removed on a guess', async () => {
    const boss = admin()
    const sent = pupils('Amina Bello', 'Chinedu Okafor')
    db.state.failEnroll = true
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await createList(boss.token, { pupils: sent })
    quiet.mockRestore()
    expect((await res.json()).results.map((r: Row) => r.status)).toEqual(['failed', 'failed'])
    // The enrolment may still have been finishing when the answer was lost. Both accounts are still there.
    const kept = classAccounts()
    expect(kept).toHaveLength(2)
    // Each was written down as it happened, so a failure further down the list could not lose the first.
    expect(db.state.tables.audit_logs.map((l) => [l.action, (l.after as Row).user_ids])).toEqual([
      ['class_list.cleanup_failed', [kept[0].id]],
      ['class_list.cleanup_failed', [kept[1].id]],
    ])

    // The teacher sends them again, and this time the database answers. Amina goes under the key she was
    // first sent with. For Chinedu the page had been reloaded, so he goes under a NEW key: the server
    // does not rely on what a browser remembers. Either way the SAME two accounts are enrolled: nobody
    // becomes "amina.bello2", and no account is left without a seat.
    db.state.failEnroll = false
    const unseen = kept.map((account) => account.password)
    const again = (await (await createList(boss.token, { pupils: [sent[0], { ...sent[1], key: newKey() }] })).json()).results
    expect(again.map((r: Row) => [r.status, r.sign_in_name, r.user_id])).toEqual([
      ['already_created', 'amina.bello@gss-wuse', kept[0].id],
      ['already_created', 'chinedu.okafor@gss-wuse', kept[1].id],
    ])
    expect(classAccounts()).toHaveLength(2)
    expect(db.state.tables.cohort_members.map((m) => m.user_id).sort()).toEqual([kept[0].id, kept[1].id].sort())
    // Their passwords were not touched, and none is handed out: nobody ever saw them. The page offers
    // the teacher a new password for each, through the password route.
    expect(again.every((r: Row) => r.password === undefined)).toBe(true)
    expect(classAccounts().map((account) => account.password)).toEqual(unseen)
    expect(db.state.tables.audit_logs.find((l) => l.action === 'class_list.accounts_finished')).toMatchObject({
      after: { institution_id: SCHOOL, count: 2, user_ids: [kept[0].id, kept[1].id] },
    })
    const fresh = await (await newPassword(boss.token, kept[0].id)).json()
    expect(fresh.sign_in_name).toBe('amina.bello@gss-wuse')
    expect(classAccounts()[0].password).toBe(fresh.password)
    // Sent a third time, each says what it is: an account that exists.
    const third = (await (await createList(boss.token, { pupils: [sent[0]] })).json()).results[0]
    expect(third).toMatchObject({ status: 'already_created', user_id: kept[0].id })
    expect(classAccounts()).toHaveLength(2)
  })

  it('only an unfinished class account of this school, with this pupil\'s name, is ever picked up', async () => {
    const boss = admin()
    const seed = (email: string, fullName: string, marks: Row) => {
      const id = db.uuid()
      db.state.authUsers.push({ id, email, password: 'theirs', app_metadata: marks, user_metadata: {}, last_sign_in_at: null })
      db.state.tables.users.push({ id, email, full_name: fullName, role: 'learner', is_super_admin: false, platform_role: null, status: 'active' })
      return id
    }
    const here = { class_account: true, institution_id: SCHOOL }
    // Each holds a sign-in name Amina Bello could be given, has no class record, and is NOT hers to take:
    const notMarked = seed('amina.bello@gss-wuse.class.sabitek.app', 'Amina Bello', {})
    const otherSchoolMark = seed('amina.bello2@gss-wuse.class.sabitek.app', 'Amina Bello', { class_account: true, institution_id: OTHER_SCHOOL })
    const otherName = seed('amina.bello3@gss-wuse.class.sabitek.app', "Amina B'ello", here)
    const row = (await (await createList(boss.token, { pupils: pupils('Amina Bello') })).json()).results[0]
    // A new account, under the next free name. The three are untouched.
    expect(row).toMatchObject({ status: 'created', sign_in_name: 'amina.bello4@gss-wuse' })
    for (const id of [notMarked, otherSchoolMark, otherName]) {
      expect(db.state.authUsers.find((u) => u.id === id)!.password).toBe('theirs')
      expect(db.state.tables.cohort_members.some((m) => m.user_id === id)).toBe(false)
      expect(db.state.tables.class_accounts.some((r) => r.user_id === id)).toBe(false)
    }
    // An account that IS enrolled (another pupil of the same name) is never picked up either.
    const [another] = pupils('Amina Bello')
    const shown = (await (await createList(boss.token, { pupils: [another] })).json()).results[0]
    expect(shown).toMatchObject({ status: 'already_in_class', same_name_count: 1 })
    const twin = (await (await createList(boss.token, { pupils: [{ ...another, same_name_seen: shown.same_name_mark }], allow_same_name: true })).json()).results[0]
    expect(twin).toMatchObject({ status: 'created', sign_in_name: 'amina.bello5@gss-wuse' })
    expect(twin.user_id).not.toBe(row.user_id)

    // An unfinished-looking account that holds a seat somewhere is in use: it is not picked up.
    const seated = seed('chinedu.okafor@gss-wuse.class.sabitek.app', 'Chinedu Okafor', here)
    db.state.tables.cohort_members.push({ id: db.uuid(), cohort_id: SECOND_COHORT, user_id: seated, status: 'active' })
    const chinedu = (await (await createList(boss.token, { pupils: pupils('Chinedu Okafor') })).json()).results[0]
    expect(chinedu).toMatchObject({ status: 'created', sign_in_name: 'chinedu.okafor2@gss-wuse' })
    expect(chinedu.user_id).not.toBe(seated)
    expect(db.state.authUsers.find((u) => u.id === seated)!.password).toBe('theirs')
    expect(db.state.tables.cohort_members.filter((m) => m.user_id === seated)).toHaveLength(1)
  })

  it('a starting password is safe until it is handed over, and the class says which password each pupil has now', async () => {
    const boss = admin()
    const staff = teacher()
    const made = (await (await createList(boss.token, { pupils: pupils('Amina Bello') })).json()).results[0]
    // The starting password is revision 0: the password has not changed since the account was made.
    expect(made.revision).toBe(0)
    /** The id the starting password was recorded under: not a secret, and not what marks a slip. */
    const startingAttempt = String(db.state.tables.class_accounts.find((r) => r.user_id === made.user_id)!.password_attempt)
    const current = async () => (await (await readList(staff.token)).json()).pupils[0].current_revision
    expect(await current()).toBe(0)

    // A colleague asks for a new password while the import that made the account may still be running
    // (the slip has not reached the teacher yet). Refused, with how long to wait; nothing is changed.
    const early = await newPassword(staff.token, made.user_id)
    expect(early.status).toBe(409)
    expect((await early.json()).wait_seconds).toBeGreaterThan(60)
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe(made.password)
    expect(await current()).toBe(0)

    db.state.clockAhead = 80_000
    // First it fails: the sign-in service refuses the change. The request had begun (the database has
    // its attempt in hand), but the password did not change, so the class still names revision 0 and
    // the teacher's slip is still good.
    db.state.failPasswordUpdate = true
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await newPassword(staff.token, made.user_id)).status).toBe(500)
    db.state.failPasswordUpdate = false
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe(made.password)
    expect(await current()).toBe(0)

    // Later the colleague does replace it. The server hands out the new revision with the password,
    // and the class names it, so a page still showing the first slip can tell it no longer works.
    db.state.clockAhead = 160_000
    const replaced = await (await newPassword(staff.token, made.user_id)).json()
    expect(replaced.revision).toBe(1)
    expect(await current()).toBe(1)

    // A request that replays the STARTING attempt's id (it is not a secret) gets a different password,
    // and a different revision: an attempt id cannot stand for two passwords on a slip.
    db.state.clockAhead = 240_000
    const replayed = await (await newPassword(staff.token, made.user_id, COHORT, startingAttempt)).json()
    expect(replayed.revision).toBe(2)
    expect(replayed.password).not.toBe(made.password)
    expect(db.state.tables.class_accounts.find((r) => r.user_id === made.user_id)!.password_known_change).toBe(2)

    // The pupil signs in and changes the password herself, in her profile. Nobody's slip is good now,
    // and the class says so: it names no revision for her.
    await db.supabaseAdmin.auth.admin.updateUserById(made.user_id, { password: 'something-she-chose' })
    expect(await current()).toBeNull()

    // The pupil changes her password in the very moment a teacher's replacement is going through:
    // the sign-in service takes the teacher's change, then hers, and only then does the server ask
    // the database to confirm. Two changes, not one: nothing is confirmed, and no password is handed out.
    db.state.clockAhead = 320_000
    const update = db.supabaseAdmin.auth.admin.updateUserById
    db.supabaseAdmin.auth.admin.updateUserById = async (id: string, change: { password: string }) => {
      const done = await update(id, change)
      await update(id, { password: 'hers-again' })
      return done
    }
    const crossed = await newPassword(staff.token, made.user_id)
    db.supabaseAdmin.auth.admin.updateUserById = update
    quiet.mockRestore()
    expect(crossed.status).toBe(500)
    expect(JSON.stringify(await crossed.json())).not.toMatch(/[a-z]+-[a-z]+-[a-z]+-\d{3}/)
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe('hers-again')
    expect(await current()).toBeNull()
  })

  it('the same register pasted into a second class does not give every pupil a second account', async () => {
    const boss = admin()
    const english = (await (await createList(boss.token, { pupils: pupils('Amina Bello', 'Chinedu Okafor') })).json()).results
    expect(english.map((r: Row) => r.status)).toEqual(['created', 'created'])

    // The same two names, pasted into another class of the school. Nothing is made: each has a school
    // account already, and the teacher is asked which it is.
    const second = pupils('Amina Bello', 'Chinedu Okafor')
    const asked = (await (await createList(boss.token, { pupils: second }, SECOND_COHORT)).json()).results
    expect(asked.map((r: Row) => [r.status, r.same_name_count, r.matches])).toEqual([
      ['already_in_class', 1, [{ user_id: english[0].user_id, sign_in_name: 'amina.bello@gss-wuse', in_this_class: false }]],
      ['already_in_class', 1, [{ user_id: english[1].user_id, sign_in_name: 'chinedu.okafor@gss-wuse', in_this_class: false }]],
    ])
    expect(classAccounts()).toHaveLength(2)

    // Amina is the same pupil: the account she has goes into the second class. Nothing is made, and
    // her password is not touched.
    const same = (await (await createList(boss.token, { pupils: [{ ...second[0], existing_user_id: english[0].user_id }] }, SECOND_COHORT)).json()).results[0]
    expect(same).toEqual({ ...second[0], status: 'added_existing', user_id: english[0].user_id, sign_in_name: 'amina.bello@gss-wuse' })
    expect(classAccounts()).toHaveLength(2)
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe(english[0].password)
    expect(db.state.tables.cohort_members.filter((m) => m.user_id === english[0].user_id).map((m) => m.cohort_id).sort()).toEqual([COHORT, SECOND_COHORT].sort())
    expect(db.state.tables.audit_logs.find((l) => l.action === 'class_list.existing_added')).toMatchObject({
      entity_id: SECOND_COHORT,
      after: { count: 1, user_ids: [english[0].user_id] },
    })
    // Said again, it changes nothing: she takes no second seat, and nothing more is written down.
    const again = (await (await createList(boss.token, { pupils: [{ ...pupils('Amina Bello')[0], existing_user_id: english[0].user_id }] }, SECOND_COHORT)).json()).results[0]
    expect(again.status).toBe('added_existing')
    expect(db.state.tables.cohort_members.filter((m) => m.user_id === english[0].user_id)).toHaveLength(2)
    expect(db.state.tables.audit_logs.filter((l) => l.action === 'class_list.existing_added')).toHaveLength(1)

    // Chinedu in the second class is a different pupil: a new account, on the teacher's word about the one shown.
    const other = (await (await createList(boss.token, { pupils: [{ ...second[1], same_name_seen: asked[1].same_name_mark }], allow_same_name: true }, SECOND_COHORT)).json()).results[0]
    expect(other).toMatchObject({ status: 'created', sign_in_name: 'chinedu.okafor2@gss-wuse' })
    expect(classAccounts()).toHaveLength(3)

    // A pupil who has corrected the spelling of her name in her profile is still found, and can still
    // be added as "the same pupil" under the name she has now.
    db.state.tables.users.find((u) => u.id === english[0].user_id)!.full_name = 'Amina Bello-Musa'
    const renamed = pupils('Amina Bello-Musa')
    const found = (await (await createList(boss.token, { pupils: renamed }, THIRD_COHORT)).json()).results[0]
    expect(found).toMatchObject({ status: 'already_in_class', same_name_count: 1, matches: [{ user_id: english[0].user_id, in_this_class: false }] })
    const addedRenamed = (await (await createList(boss.token, { pupils: [{ ...renamed[0], existing_user_id: english[0].user_id }] }, THIRD_COHORT)).json()).results[0]
    expect(addedRenamed.status).toBe('added_existing')
    db.state.tables.cohort_members = db.state.tables.cohort_members.filter((m) => m.cohort_id !== THIRD_COHORT)

    // "The same pupil" cannot be used to put some OTHER pupil into the class under this name, nor a
    // pupil of another school who has the same name, nor someone who is not a class pupil at all.
    const stranger = person('Email Member')
    const otherBoss = person('other-admin-2', { institution: OTHER_SCHOOL, role: 'institution_admin' })
    const elsewhere = (await (await createList(otherBoss.token, { pupils: pupils('Amina Bello') }, OTHER_COHORT)).json()).results[0]
    expect(elsewhere.status).toBe('created')
    // Nothing is done, nothing is made, and the answer is not a dead end: the teacher is shown who
    // has the name now, and told that the account she chose is not one of them.
    const accountsBefore = classAccounts().length
    for (const wrong of [english[1].user_id, elsewhere.user_id, stranger.id, db.uuid()]) {
      const refused = (await (await createList(boss.token, { pupils: [{ ...pupils('Amina Bello')[0], existing_user_id: wrong }] }, THIRD_COHORT)).json()).results[0]
      expect(refused, wrong).toMatchObject({ status: 'already_in_class', stale_match: true, same_name_count: 1 })
      expect(refused.matches.map((m: { user_id: string }) => m.user_id), wrong).toEqual([english[0].user_id])
    }
    expect(db.state.tables.cohort_members.filter((m) => m.cohort_id === THIRD_COHORT)).toEqual([])
    expect(classAccounts()).toHaveLength(accountsBefore)
  })

  it('"the same pupil" whose name has changed again is asked about afresh, and can still be finished', async () => {
    const boss = admin()
    const [first] = (await (await createList(boss.token, { pupils: pupils('Amina Bello') })).json()).results
    // She corrects her name in her profile, and a teacher of another class pastes the corrected name.
    const profile = db.state.tables.users.find((u) => u.id === first.user_id)!
    profile.full_name = 'Aminat Bello'
    const [pasted] = pupils('Aminat Bello')
    const asked = (await (await createList(boss.token, { pupils: [pasted] }, SECOND_COHORT)).json()).results[0]
    expect(asked).toMatchObject({ status: 'already_in_class', same_name_count: 1, matches: [{ user_id: first.user_id }] })
    // Before the teacher answers, the name is changed once more. Her "the same pupil" is about an
    // account that no longer has this name: it is not added, and sending the same choice again
    // would get the same answer for ever. So the server answers with the people as they are now:
    // nobody. The page drops the choice and asks.
    profile.full_name = 'Aminatu Bello'
    const choice = { ...pasted, existing_user_id: first.user_id }
    for (let turn = 0; turn < 2; turn++) {
      const stale = (await (await createList(boss.token, { pupils: [choice] }, SECOND_COHORT)).json()).results[0]
      expect(stale).toMatchObject({ status: 'already_in_class', stale_match: true, same_name_count: 0, same_name_mark: '', matches: [] })
    }
    expect(db.state.tables.cohort_members.filter((m) => m.cohort_id === SECOND_COHORT)).toEqual([])
    expect(classAccounts()).toHaveLength(1)
    // The teacher can finish either way: here she says this is a different pupil, about nobody.
    const made = (await (await createList(boss.token, { pupils: [{ ...pasted, same_name_seen: '' }], allow_same_name: true }, SECOND_COHORT)).json()).results[0]
    expect(made).toMatchObject({ status: 'created', sign_in_name: 'aminat.bello@gss-wuse' })
  })

  it('"the same pupil" who has completed the class is left on its completed list, and the teacher is told', async () => {
    const boss = admin()
    const [first] = (await (await createList(boss.token, { pupils: pupils('Amina Bello') })).json()).results
    const [pasted] = pupils('Amina Bello')
    // She finished the second class last term.
    db.state.tables.cohort_members.push({ id: db.uuid(), cohort_id: SECOND_COHORT, user_id: first.user_id, status: 'completed' })
    const asked = (await (await createList(boss.token, { pupils: [pasted] }, SECOND_COHORT)).json()).results[0]
    expect(asked).toMatchObject({ status: 'already_in_class', matches: [{ user_id: first.user_id, in_this_class: false }] })
    const answer = (await (await createList(boss.token, { pupils: [{ ...pasted, existing_user_id: first.user_id }] }, SECOND_COHORT)).json()).results[0]
    // Not "added": she is not on the class's list of current pupils, and saying she is would be untrue.
    expect(answer).toEqual({ ...pasted, status: 'completed', user_id: first.user_id, sign_in_name: 'amina.bello@gss-wuse' })
    expect(db.state.tables.cohort_members.filter((m) => m.cohort_id === SECOND_COHORT).map((m) => m.status)).toEqual(['completed'])
    expect(db.state.tables.audit_logs.filter((l) => l.action === 'class_list.existing_added')).toEqual([])
    expect(classAccounts()).toHaveLength(1)
  })

  it('a sign-in service that cannot answer is a server error, not "signed out"', async () => {
    const boss = admin()
    const made = (await (await createList(boss.token, { pupils: pupils('Amina Bello') })).json()).results[0]
    db.state.authDown = true
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    // The page drops a person's unsaved slips on 401 or 403. The refresh after an import must get neither.
    expect((await readList(boss.token)).status).toBe(500)
    expect((await createList(boss.token, { pupils: pupils('Chinedu Okafor') })).status).toBe(500)
    expect((await newPassword(boss.token, made.user_id)).status).toBe(500)
    quiet.mockRestore()
    db.state.authDown = false
    // A token the sign-in service refuses, and no token at all, are still "sign in".
    expect((await readList('token-nobody')).status).toBe(401)
    expect((await createList(null, { pupils: pupils('Chinedu Okafor') })).status).toBe(401)
    expect((await readList(boss.token)).status).toBe(200)
  })

  it('a database fault while checking who is asking is a server error, not "no access"', async () => {
    const boss = admin()
    const from = db.supabaseAdmin.from
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const failing of ['cohorts', 'programs', 'institutions', 'users', 'institution_members']) {
        db.supabaseAdmin.from = (table: string) => {
          const query = from(table)
          if (table === failing) {
            const broken = { data: null, error: { message: 'connection lost' } }
            Object.assign(query, { maybeSingle: async () => broken, then: (resolve: (value: unknown) => unknown) => Promise.resolve(broken).then(resolve) })
          }
          return query
        }
        // The page drops a person's unsaved slips on 401 or 403. A hiccup must be neither.
        expect((await readList(boss.token)).status, failing).toBe(500)
        expect((await createList(boss.token, { pupils: pupils('Amina Bello') })).status, failing).toBe(500)
        expect((await newPassword(boss.token, '00000000-0000-4000-8000-000000000099')).status, failing).toBe(500)
      }
    } finally {
      db.supabaseAdmin.from = from
      quiet.mockRestore()
    }
    expect(classAccounts()).toEqual([])
  })
})

describe('seeing the class list', () => {
  it('staff of the school see class-list pupils, with no passwords; other members are not listed', async () => {
    const boss = admin()
    const staff = teacher()
    const made = (await (await createList(boss.token, { pupils: pupils('Chinedu Okafor', 'Amina Bello') })).json()).results

    // In the cohort, but not class-list pupils of this school:
    const emailMember = person('email-member')
    // an ordinary account whose address merely looks like a school sign-in name,
    const lookalike = db.uuid()
    db.state.tables.users.push({ id: lookalike, email: 'fake.pupil@gss-wuse.class.sabitek.app', full_name: 'Fake Pupil' })
    // and a class-list pupil of another school who was invited here.
    const visitor = db.uuid()
    db.state.tables.users.push({ id: visitor, email: 'visiting.pupil@other-school.class.sabitek.app', full_name: 'Visiting Pupil' })
    db.state.tables.class_accounts.push({ user_id: visitor, institution_id: OTHER_SCHOOL, cohort_id: OTHER_COHORT, import_key: newKey(), name_key: 'visiting pupil' })
    for (const id of [emailMember.id, lookalike, visitor]) {
      db.state.tables.cohort_members.push({ id: db.uuid(), cohort_id: COHORT, user_id: id, status: 'active' })
    }

    const res = await readList(staff.token)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const body = await res.json()
    expect(body).toMatchObject({ school: 'gss-wuse', school_name: 'GSS Wuse', can_create: false, seat_limit: null, seats_used: 5 })
    expect(body.pupils.map((p: Row) => [p.full_name, p.sign_in_name])).toEqual([
      ['Amina Bello', 'amina.bello@gss-wuse'],
      ['Chinedu Okafor', 'chinedu.okafor@gss-wuse'],
    ])
    expect(JSON.stringify(body)).not.toContain(made[0].password)
    expect(JSON.stringify(body)).not.toContain('password')
    expect((await (await readList(boss.token)).json()).can_create).toBe(true)
  })

  it('counts and lists a class of more than a thousand', async () => {
    const boss = admin()
    for (let i = 0; i < 1050; i++) {
      const id = db.uuid()
      db.state.tables.users.push({ id, email: `member${i}@example.com`, full_name: `Member ${i}` })
      db.state.tables.cohort_members.push({ id: db.uuid(), cohort_id: COHORT, user_id: id, status: 'active' })
    }
    await createList(boss.token, { pupils: pupils('Amina Bello') })
    const body = await (await readList(boss.token)).json()
    expect(body.seats_used).toBe(1051)
    expect(body.pupils).toHaveLength(1)
  })

  it('is closed to learners, to staff of another school, to anyone suspended on the platform, and to staff of a school that is not approved', async () => {
    const learner = person('learner')
    const elsewhere = person('elsewhere', { institution: OTHER_SCHOOL, role: 'institution_admin' })
    const banned = person('banned', { institution: SCHOOL, role: 'facilitator' }, { status: 'suspended' })
    for (const who of [learner, elsewhere, banned]) expect((await readList(who.token)).status).toBe(403)

    const pendingAdmin = person('pending-admin', { institution: PENDING_SCHOOL, role: 'institution_admin' })
    expect((await readList(pendingAdmin.token, PENDING_COHORT)).status).toBe(403)
    // A platform admin can still open it, to help the school, but cannot create there.
    const platform = person('platform', undefined, { superAdmin: true })
    const seen = await readList(platform.token, PENDING_COHORT)
    expect(seen.status).toBe(200)
    expect((await seen.json()).can_create).toBe(false)
  })
})

describe('giving a pupil a new password', () => {
  async function onePupil() {
    const boss = admin()
    const made = (await (await createList(boss.token, { pupils: pupils('Amina Bello') })).json()).results[0]
    // Made a while ago: the import that made the account has handed its slip over long since.
    db.state.clockAhead += 80_000
    return { boss, pupil: made as { user_id: string; password: string; sign_in_name: string; revision: number } }
  }

  it('one attempt gives one password, so a request that lands late sets the same one as its retry', async () => {
    const { boss, pupil } = await onePupil()
    const attempt = newKey()
    // The first request's answer is lost; the page asks again under the same attempt.
    const first = await (await newPassword(boss.token, pupil.user_id, COHORT, attempt)).json()
    const retry = await (await newPassword(boss.token, pupil.user_id, COHORT, attempt.toUpperCase())).json()
    expect(retry.password).toBe(first.password)
    expect(first.password).toMatch(/^[a-z]+-[a-z]+-[a-z]+-\d{3}$/)
    expect(first.password).not.toBe(pupil.password)
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe(first.password)
    const { passwordForAttempt } = await import('@/lib/class-accounts.server')
    expect(passwordForAttempt(pupil.user_id, attempt)).toBe(first.password)
    expect(passwordForAttempt(newKey(), attempt)).not.toBe(first.password)
  })

  it('another attempt waits until the one in hand can no longer be running, whoever asks and from whatever page', async () => {
    const { boss, pupil } = await onePupil()
    const teacher = person('teacher', { institution: SCHOOL, role: 'facilitator' })
    const first = await (await newPassword(boss.token, pupil.user_id)).json()

    // Straight away: the same teacher from a reloaded page, and a colleague. Each is a new attempt.
    for (const token of [boss.token, teacher.token]) {
      const res = await newPassword(token, pupil.user_id)
      expect(res.status).toBe(409)
      const refused = await res.json()
      expect(refused.error).toMatch(/^A new password for this pupil was asked for a moment ago\. Try again in \d+ seconds\.$/)
      expect(refused.wait_seconds).toBeGreaterThan(60)
      expect(refused.password).toBeUndefined()
    }
    // Nothing was changed by the refused requests: the slip from the first is still the one that works.
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe(first.password)

    // Still refused just inside the time a request may run, plus a margin.
    db.state.clockAhead += 70_000
    expect((await newPassword(boss.token, pupil.user_id)).status).toBe(409)
    // After it, a new attempt goes through and gives a password of its own.
    db.state.clockAhead += 6_000
    const later = await (await newPassword(teacher.token, pupil.user_id)).json()
    expect(later.password).toMatch(/^[a-z]+-[a-z]+-[a-z]+-\d{3}$/)
    expect(later.password).not.toBe(first.password)
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe(later.password)
  })

  it('a request with no attempt in it changes nothing', async () => {
    const { boss, pupil } = await onePupil()
    for (const attempt of [null, 'not-an-id']) {
      const res = await newPassword(boss.token, pupil.user_id, COHORT, attempt)
      expect(res.status).toBe(400)
    }
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe(pupil.password)
  })

  it('a teacher of the school replaces the password and gets the new one once', async () => {
    const { pupil } = await onePupil()
    const staff = teacher()
    const res = await newPassword(staff.token, pupil.user_id)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const body = await res.json()
    expect(body).toMatchObject({ user_id: pupil.user_id, sign_in_name: 'amina.bello@gss-wuse' })
    expect(body.password).toMatch(PASSWORD)
    expect(body.password).not.toBe(pupil.password)
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe(body.password)
    const entry = db.state.tables.audit_logs.find((l) => l.action === 'class_list.password_reset')
    expect(entry).toMatchObject({ actor_user_id: staff.id, entity_id: pupil.user_id })
    expect(JSON.stringify(db.state.tables.audit_logs)).not.toContain(body.password)
  })

  it('a facilitator gives passwords only in the classes they were put on', async () => {
    const { pupil } = await onePupil()
    const other = person('elsewhere', { institution: SCHOOL, role: 'facilitator' })
    db.state.tables.cohort_facilitators = db.state.tables.cohort_facilitators.filter((row) => row.user_id !== other.id)
    expect((await newPassword(other.token, pupil.user_id)).status).toBe(403)
  })

  it('is not for those who only write courses, or only read the totals', async () => {
    const { pupil } = await onePupil()
    for (const role of ['instructor', 'viewer']) {
      const other = person(`only-${role}`, { institution: SCHOOL, role })
      expect((await newPassword(other.token, pupil.user_id)).status).toBe(403)
    }
  })

  it('never works on an ordinary account, even one that is in the cohort', async () => {
    const staff = teacher()
    const boss = admin()
    const colleague = person('colleague', { institution: SCHOOL, role: 'institution_admin' })
    const outsider = person('outsider')
    for (const target of [colleague, outsider, boss]) {
      db.state.tables.cohort_members.push({ id: db.uuid(), cohort_id: COHORT, user_id: target.id, status: 'active' })
      expect((await newPassword(staff.token, target.id)).status).toBe(403)
      expect(db.state.authUsers.find((u) => u.id === target.id)!.password).toBe('x')
    }
  })

  it('never works on an account that only looks like a class account', async () => {
    const staff = teacher()
    const inCohort = (id: string) => db.state.tables.cohort_members.push({ id: db.uuid(), cohort_id: COHORT, user_id: id, status: 'active' })
    const account = (email: string, app_metadata: Row) => {
      const id = db.uuid()
      db.state.authUsers.push({ id, email, password: 'theirs', app_metadata, user_metadata: {}, last_sign_in_at: null })
      db.state.tables.users.push({ id, email, full_name: 'Someone', role: 'learner', is_super_admin: false, platform_role: null, status: 'active' })
      inCohort(id)
      return id
    }
    const record = (userId: string, institution = SCHOOL) =>
      db.state.tables.class_accounts.push({ user_id: userId, institution_id: institution, cohort_id: COHORT, import_key: newKey(), name_key: 'someone' })
    const mark = { class_account: true, institution_id: SCHOOL }

    // The right address and the right mark, but the server has no record of making it.
    const noRecord = account('a@gss-wuse.class.sabitek.app', mark)
    // A record, but the sign-in service's own mark is missing, or names another school.
    const noMark = account('b@gss-wuse.class.sabitek.app', {})
    record(noMark)
    const otherMark = account('c@gss-wuse.class.sabitek.app', { class_account: true, institution_id: OTHER_SCHOOL })
    record(otherMark)
    // Another school's class account, invited into this cohort.
    const otherSchool = account('d@other-school.class.sabitek.app', { class_account: true, institution_id: OTHER_SCHOOL })
    record(otherSchool, OTHER_SCHOOL)
    // Record and mark, but the address is no longer a school sign-in name.
    const realEmail = account('pupil@example.com', mark)
    record(realEmail)

    for (const id of [noRecord, noMark, otherMark, otherSchool, realEmail]) {
      expect((await newPassword(staff.token, id)).status, id).toBe(403)
      expect(db.state.authUsers.find((u) => u.id === id)!.password).toBe('theirs')
    }
  })

  it('never works on a class account that has since come to hold more than a pupil does', async () => {
    const staff = teacher()
    const cases: Array<[string, (userId: string) => void]> = [
      ['a staff role at another school', (id) => db.state.tables.institution_members.push({ id: db.uuid(), institution_id: OTHER_SCHOOL, user_id: id, role: 'institution_admin', status: 'active' })],
      ['a staff invitation that is still pending', (id) => db.state.tables.institution_members.push({ id: db.uuid(), institution_id: SCHOOL, user_id: id, role: 'facilitator', status: 'pending' })],
      ['an instructor role on the platform', (id) => (db.state.tables.users.find((u) => u.id === id)!.role = 'instructor')],
      ['a platform role', (id) => (db.state.tables.users.find((u) => u.id === id)!.platform_role = 'support')],
      ['platform super admin', (id) => (db.state.tables.users.find((u) => u.id === id)!.is_super_admin = true)],
    ]
    for (const [what, promote] of cases) {
      const made = (await (await createList(admin().token, { pupils: pupils(`Pupil ${what.length}${Math.random().toString(36).slice(2, 6)}`) })).json()).results[0]
      // An ordinary pupil, made a while ago: fine.
      db.state.clockAhead += 80_000
      expect((await newPassword(staff.token, made.user_id)).status, what).toBe(200)
      const before = db.state.authUsers.find((u) => u.id === made.user_id)!.password
      promote(made.user_id)
      expect((await newPassword(staff.token, made.user_id)).status, what).toBe(403)
      expect(db.state.authUsers.find((u) => u.id === made.user_id)!.password, what).toBe(before)
    }
  })

  it('needs the pupil to be in this cohort, and the caller to be active staff of this approved school', async () => {
    const { pupil } = await onePupil()
    const staff = teacher()
    expect((await newPassword(null, pupil.user_id)).status).toBe(401)
    expect((await newPassword(person('learner').token, pupil.user_id)).status).toBe(403)
    expect((await newPassword(person('elsewhere', { institution: OTHER_SCHOOL, role: 'institution_admin' }).token, pupil.user_id)).status).toBe(403)
    expect((await newPassword(person('banned', { institution: SCHOOL, role: 'facilitator' }, { status: 'suspended' }).token, pupil.user_id)).status).toBe(403)
    // The pupil is in JSS 1A, not JSS 1B.
    expect((await newPassword(admin().token, pupil.user_id, SECOND_COHORT)).status).toBe(404)
    expect((await newPassword(staff.token, pupil.user_id, SECOND_COHORT)).status).toBe(403)
    expect((await newPassword(staff.token, 'not-a-uuid')).status).toBe(404)
    // The school loses its approval: its staff lose this power.
    db.state.tables.institutions.find((i) => i.id === SCHOOL)!.status = 'suspended'
    expect((await newPassword(staff.token, pupil.user_id)).status).toBe(403)
    expect(accountOf('amina.bello@gss-wuse.class.sabitek.app')!.password).toBe(pupil.password)
  })
})

describe('a class-list account stays a pupil', () => {
  it('cannot accept a team invite, at its own school or another', async () => {
    const boss = admin()
    const made = (await (await createList(boss.token, { pupils: pupils('Amina Bello') })).json()).results[0]
    db.state.sessions['token-pupil'] = made.user_id
    db.state.tables.institution_invites.push({
      id: db.uuid(),
      token: 'team-invite-token',
      institution_id: OTHER_SCHOOL,
      role: 'institution_admin',
      status: 'ACTIVE',
      email: null,
      expires_at: null,
      max_uses: null,
      use_count: 0,
      institution: { name: 'Other School', status: 'approved' },
    })
    const { POST } = await import('@/app/api/join/team/[token]/accept/route')
    const res = await POST(
      new NextRequest('https://www.sabitek.app/api/join/team/team-invite-token/accept', {
        method: 'POST',
        headers: { authorization: 'Bearer token-pupil' },
      }),
      { params: Promise.resolve({ token: 'team-invite-token' }) }
    )
    expect(res.status).toBe(403)
    expect(db.state.tables.institution_members.filter((m) => m.user_id === made.user_id)).toEqual([])
  })

  it('every route that gives someone a staff role turns a class-list account away first', () => {
    for (const path of [
      'app/api/join/team/[token]/accept/route.ts',
      'app/api/institutions/[id]/members/route.ts',
      'app/api/institutions/route.ts',
      'app/api/institution-applications/[id]/route.ts',
    ]) {
      const text = source(path)
      const guard = text.indexOf('isClassListAccount(')
      expect(guard, path).toBeGreaterThan(-1)
      expect(guard, path).toBeLessThan(
        Math.max(text.lastIndexOf("from('institution_members')"), text.indexOf("rpc('claim_staff_invite'"))
      )
    }
  })

  it('cannot start a payment: the payment provider would send receipts to a mailbox that does not exist', () => {
    for (const path of ['app/api/billing/initialize/route.ts', 'app/api/billing/purchase-course/route.ts', 'app/api/wallet/topup/route.ts']) {
      const text = source(path)
      const guard = text.indexOf('if (isClassEmail(email)')
      expect(guard, path).toBeGreaterThan(-1)
      expect(guard, path).toBeLessThan(text.indexOf('api.paystack.co'))
    }
  })
})

describe('accounts the server makes for staff', () => {
  it('approving an organisation writes a pass, creates the account under the id the pass names, and never promotes a pupil', () => {
    const text = source('app/api/institution-applications/[id]/route.ts')
    const pass = text.indexOf("await issueSignupPass(email, 'institution_application')")
    expect(pass).toBeGreaterThan(-1)
    expect(pass).toBeLessThan(text.indexOf('auth.admin.createUser('))
    expect(text).toContain('id: passId,')
    expect(text).toContain('await withdrawSignupPass(email, passId)')
    // An existing account is found by the address it signs in with now (a server-only database
    // function), not on the first page of every account there is, and not by a profile's copy.
    expect(text).not.toContain('listUsers')
    expect(text).toContain("supabaseAdmin.rpc('account_id_for_email', { p_email: email })")
    expect(text).not.toMatch(/from\('users'\)\s*\.select\('id'\)\s*\.eq\('email', email\)/)
    expect(text).toContain("if (isClassEmail(email))")
    expect(text).toContain('if (await isClassListAccount(userId))')
  })

  it('registering from a team invite goes through the ordinary sign-up, which confirms the address', () => {
    expect(existsSync(join(__dirname, '..', 'app/api/join/team/[token]/register/route.ts'))).toBe(false)
    const page = source('app/auth/register/page.tsx')
    expect(page).not.toContain('/register`')
    expect(page).toContain('rememberReturnPath(`/join/team/${inviteToken}`)')
    // The database agrees: there is no such kind of pass.
    expect(source('supabase/migrations/20261219_class_accounts.sql')).toContain("check (purpose in ('class_account', 'institution_application'))")
  })

  it('a pass names one address, in lower case, and the account id, for two minutes', async () => {
    const { issueSignupPass, withdrawSignupPass } = await import('@/lib/signup-pass.server')
    const before = Date.now()
    const id = await issueSignupPass('  New.Staff@Example.org ', 'institution_application')
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    const [pass] = db.state.tables.signup_passes
    expect(pass).toMatchObject({ email: 'new.staff@example.org', user_id: id, purpose: 'institution_application' })
    const lifetime = new Date(pass.expires_at as string).getTime() - before
    expect(lifetime).toBeGreaterThan(110_000)
    expect(lifetime).toBeLessThanOrEqual(121_000)
    // Asking again writes a second pass with its own id: two requests never share or undo one.
    const second = await issueSignupPass('new.staff@example.org', 'institution_application')
    expect(second).not.toBe(id)
    expect(db.state.tables.signup_passes).toHaveLength(2)
    // Withdrawing takes back exactly the pass it is given.
    await withdrawSignupPass('NEW.STAFF@example.org', id!)
    expect(db.state.tables.signup_passes.map((p) => p.user_id)).toEqual([second])
    await withdrawSignupPass('NEW.STAFF@example.org', second!)
    expect(db.state.tables.signup_passes).toEqual([])
    db.state.failPass = true
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await issueSignupPass('x@example.org', 'class_account')).toBeNull()
    quiet.mockRestore()
  })
})

describe('the rest of the app knows about class-list accounts', () => {
  it('nothing in lib/email.ts reaches the mail service except through the guard, and unsent mail is not reported as sent', () => {
    const email = source('lib/email.ts')
    expect(email).toContain('const deliverable = all.filter((address) => !isClassEmail(address))')
    // Nobody to send to is an error, so callers report `success: false` and count nothing.
    expect(email).toContain('error: { name: NO_MAILBOX')
    expect(email).not.toContain('return { data: null, error: null }')
    // The real client is used in exactly one place: inside the guard.
    expect(email.match(/mailer\.emails\.send\(/g)).toHaveLength(1)
    expect(email).not.toMatch(/new Resend\([^)]*\)\.emails/)
  })

  it('the routes that email a file to the signed-in person refuse a class-list account', () => {
    for (const path of ['app/api/certificates/send-email/route.ts', 'app/api/sabiadvisor/send-email/route.ts']) {
      const text = source(path)
      expect(text.indexOf('if (isClassEmail(email))'), path).toBeGreaterThan(-1)
      expect(text.indexOf('if (isClassEmail(email))'), path).toBeLessThan(text.indexOf('resend.emails.send('))
    }
  })

  it('every place that creates a mail client is one of the guarded ones', () => {
    // A new file that emails people must skip class-list accounts too. This looks through the app
    // for mail clients, so a fifth one cannot be added without this list being looked at.
    const known = ['app/api/certificates/send-email/route.ts', 'app/api/contact/route.ts', 'app/api/sabiadvisor/send-email/route.ts', 'lib/email.ts']
    const found: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(join(__dirname, '..', dir), { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`
        if (entry.isDirectory()) walk(path)
        else if (/\.(ts|tsx)$/.test(entry.name) && /new Resend\(/.test(source(path))) found.push(path)
      }
    }
    for (const dir of ['app', 'lib', 'components', 'hooks']) walk(dir)
    expect(found.sort()).toEqual(known)
    // The contact form only ever writes to the team's own inbox.
    expect(source('app/api/contact/route.ts')).not.toMatch(/to:\s*(email|body\.email)/)
  })

  it('the sign-in page accepts a school sign-in name and signs in with the stored address', () => {
    const page = source('app/auth/login/page.tsx')
    expect(page).toContain('await signIn(completeSignInName(data.email), data.password)')
    expect(page).toContain('z.string().email().safeParse(completeSignInName(typed)).success')
    // type="email" would make the browser refuse a name with no dot after the @.
    expect(page).not.toMatch(/register\('email'\)\}\s*type="email"/)
    const check = (typed: string) => z.string().email().safeParse(completeSignInName(typed)).success
    expect(check('amina.bello@gss-wuse')).toBe(true)
    expect(check('jane@example.com')).toBe(true)
    expect(check('amina')).toBe(false)
    expect(check('amina bello@gss-wuse')).toBe(false)
  })

  it('"forgot password" sends a pupil to their teacher, and still wants a real address from everyone else', () => {
    const page = source('app/auth/forgot-password/page.tsx')
    const guard = page.indexOf('if (isClassEmail(address))')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(page.indexOf('resetPasswordForEmail('))
    expect(page).toContain('Ask your teacher for a new password')
    // The box is plain text (so a sign-in name can be typed), so the page checks the address itself.
    const check = page.indexOf("setError('Enter the email address you signed up with.')")
    expect(check).toBeGreaterThan(guard)
    expect(check).toBeLessThan(page.indexOf('resetPasswordForEmail('))
    expect(page).toContain('autoComplete="username"')
  })

  it('the cohort page offers the class list, refreshes itself after pupils are added, and exports safe cells', () => {
    const page = source('app/institution/cohorts/[id]/page.tsx')
    expect(page).toContain('<ClassListPanel')
    expect(page).toMatch(/onChanged=\{\(\) => \{\s*void fetchCohort\(\)\s*void fetchMembers\(\)/)
    expect(page).not.toContain('{member.user.email}')
    expect(page).toContain('${csvCell(r.name)},${csvCell(r.email)}')
    const panel = source('components/institution/ClassListPanel.tsx')
    // The page sends no more per request than the route accepts.
    expect(source('lib/class-list-session.ts')).toContain('export const BATCH = 10')
    expect(source('app/api/cohorts/[id]/class-list/route.ts')).toContain('const BATCH = 10')
    // Slips are written with the same safe cells.
    expect(panel).toContain(".map(csvCell).join(',')")
    // The warning before leaving belongs to the page, not to the panel being on screen.
    expect(panel).not.toContain('beforeunload')
    expect(source('lib/class-list-session.ts')).toContain("window.addEventListener('beforeunload', warnBeforeLeaving)")
    // Slips are kept per person and dropped when the signed-in person changes or loses access.
    // (How slips are kept, dropped and guarded is tested in tests/class-list-session.test.ts.)
    expect(page).toContain('userId={user.id}')
    expect(panel).toContain('const key = sessionKey(userId, cohortId)')
    expect(panel).toContain('supabase.auth.onAuthStateChange((_event, authSession) => signedInPersonChanged(authSession?.user?.id ?? null))')
    expect(panel).toContain('if (res.status === 401 || res.status === 403) dropSessions(')
    expect(panel).toContain('Did the slips print?')
    // (Who gets a streak reminder is tested by running it: see "streak reminders" below.)
    const nudges = source('app/api/cron/nudges/route.ts')
    expect(nudges).toContain('await collectStreakRecipients({')
    expect(nudges).toContain(".order('user_id')")
    expect(nudges).toContain("page.gt('user_id', afterUserId)")
    expect(nudges).not.toContain('.range(')
  })
})

describe('streak reminders', () => {
  type Who = { id: string; email: string | null }
  /** A pretend streak table and people table. Streaks are handed out in order of id, after a given id. */
  function world(people: Who[]) {
    const table = [...people].sort((a, b) => (a.id < b.id ? -1 : 1))
    const pages: Array<string | null> = []
    const lookups: string[][] = []
    return {
      table,
      pages,
      lookups,
      deps: {
        streakPage: async (after: string | null, limit: number) => {
          pages.push(after)
          const rows = table
            .filter((p) => after === null || p.id > after)
            .slice(0, Math.min(limit, 1000))
            .map((p) => ({ user_id: p.id, current_streak: 5 }))
          return { data: rows, error: null }
        },
        people: async (ids: string[]) => {
          lookups.push(ids)
          return {
            data: table.filter((p) => ids.includes(p.id)).map((p) => ({ id: p.id, email: p.email, full_name: `Person ${p.id}` })),
            error: null as unknown,
          }
        },
      },
    }
  }
  const pad = (i: number) => String(i).padStart(5, '0')
  // Pupils sort before ordinary learners here, so they fill the first page.
  const pupil = (i: number): Who => ({ id: `a-pupil-${pad(i)}`, email: `pupil${i}@gss-wuse.class.sabitek.app` })
  const learner = (i: number): Who => ({ id: `b-learner-${pad(i)}`, email: `learner${i}@example.com` })

  it('a thousand pupils with streaks do not keep forty ordinary learners from being reminded', async () => {
    const { collectStreakRecipients } = await import('@/lib/nudge-recipients')
    const { deps, pages } = world([...Array.from({ length: 1000 }, (_, i) => pupil(i)), ...Array.from({ length: 40 }, (_, i) => learner(i))])
    const result = await collectStreakRecipients({ ...deps, max: 200 })
    expect(result.error).toBeNull()
    expect(result.recipients.map((r) => r.email)).toEqual(Array.from({ length: 40 }, (_, i) => `learner${i}@example.com`))
    expect(result.recipients[0]).toEqual({ userId: 'b-learner-00000', email: 'learner0@example.com', fullName: 'Person b-learner-00000', streakDays: 5 })
    // It read on past the first page to find them, asking for "after the last pupil", and pupils were not failures.
    expect(pages).toEqual([null, 'a-pupil-00999'])
    expect(result.lookupFailures).toBe(0)
    expect(result.seen).toBe(1040)
  })

  it('people who stop matching while the pages are being read do not push anyone else out', async () => {
    const { collectStreakRecipients } = await import('@/lib/nudge-recipients')
    const w = world([...Array.from({ length: 1000 }, (_, i) => pupil(i)), ...Array.from({ length: 40 }, (_, i) => learner(i))])
    let first = true
    const result = await collectStreakRecipients({
      ...w.deps,
      max: 200,
      streakPage: async (after, limit) => {
        const page = await w.deps.streakPage(after, limit)
        if (first) {
          first = false
          // Thirty pupils study today while the first page is being worked through: they no longer match.
          w.table.splice(0, 30)
        }
        return page
      },
    })
    // Counting rows ("start at row 1,000") would now step over thirty ordinary learners. All forty are still found.
    expect(result.recipients).toHaveLength(40)
  })

  it('stops at the allowance, counting only people who can be reminded', async () => {
    const { collectStreakRecipients } = await import('@/lib/nudge-recipients')
    const mixed: Who[] = Array.from({ length: 900 }, (_, i) => (i % 3 === 0 ? pupil(i) : { id: `a-zlearner-${pad(i)}`, email: `learner${i}@example.com` }))
    // Someone with no address on file, early in the order: skipped, not counted, not a failure.
    const everyone = [{ id: 'a-0-no-address', email: null }, ...mixed]
    const w = world(everyone)
    const result = await collectStreakRecipients({ ...w.deps, max: 200 })
    expect(result.recipients).toHaveLength(200)
    expect(result.recipients.every((r) => r.email.endsWith('@example.com'))).toBe(true)
    expect(result.recipients.map((r) => r.userId)).toEqual(
      w.table.filter((p) => p.email?.endsWith('@example.com')).slice(0, 200).map((p) => p.id)
    )
    expect(result.lookupFailures).toBe(0)
    expect(w.pages).toEqual([null])
  })

  it('a group look-up that fails falls back to one person at a time, as the job always did: a failure costs one person', async () => {
    const { collectStreakRecipients } = await import('@/lib/nudge-recipients')
    const w = world(Array.from({ length: 200 }, (_, i) => learner(i)))
    const everyoneBut = (...missing: number[]) => w.table.filter((_, i) => !missing.includes(i)).map((p) => p.id)
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})

    // Any request that includes one of six particular people fails, every time.
    const bad = new Set([0, 1, 2, 3, 4, 5].map((i) => w.table[i].id))
    const six = await collectStreakRecipients({
      ...w.deps,
      max: 200,
      people: async (ids) => (ids.some((id) => bad.has(id)) ? { data: null, error: { message: 'bad row' } } : w.deps.people(ids)),
    })
    expect(six.recipients.map((r) => r.userId)).toEqual(everyoneBut(0, 1, 2, 3, 4, 5))
    expect(six.lookupFailures).toBe(6)

    // Every request for more than one person fails; single look-ups work. Everyone is still found.
    const singles = await collectStreakRecipients({
      ...w.deps,
      max: 200,
      people: async (ids) => (ids.length > 1 ? { data: null, error: { message: 'too big' } } : w.deps.people(ids)),
    })
    expect(singles.recipients.map((r) => r.userId)).toEqual(everyoneBut())
    expect(singles.lookupFailures).toBe(0)

    // A hiccup: the first seven requests fail whatever they ask for, then the database is back. The group
    // request and six single look-ups are lost; the other 194 people are reminded.
    let attempts = 0
    const hiccup = await collectStreakRecipients({
      ...w.deps,
      max: 200,
      people: async (ids) => (++attempts <= 7 ? { data: null, error: { message: 'blip' } } : w.deps.people(ids)),
    })
    expect(hiccup.recipients.map((r) => r.userId)).toEqual(everyoneBut(0, 1, 2, 3, 4, 5))
    expect(hiccup.lookupFailures).toBe(6)

    // The database is down altogether: after one chunk in which nobody could be looked up, it stops.
    const big = world(Array.from({ length: 1040 }, (_, i) => learner(i)))
    let down = 0
    const outage = await collectStreakRecipients({
      ...big.deps,
      max: 200,
      people: async () => {
        down++
        return { data: null, error: { message: 'down' } }
      },
    })
    quiet.mockRestore()
    expect(outage.recipients).toEqual([])
    expect(outage.lookupFailures).toBe(200)
    // One request for the chunk of two hundred, then each of them once. Not a thousand more.
    expect(down).toBe(201)
    expect(big.pages).toEqual([null])
  })

  it('a first page that cannot be read is an error; a later one ends the run with the people already found', async () => {
    const { collectStreakRecipients } = await import('@/lib/nudge-recipients')
    const broken = await collectStreakRecipients({
      max: 200,
      streakPage: async () => ({ data: null, error: { message: 'down' } }),
      people: async () => ({ data: [], error: null }),
    })
    expect(broken.error).toEqual({ message: 'down' })

    const w = world([...Array.from({ length: 10 }, (_, i) => ({ id: `a-early-${pad(i)}`, email: `early${i}@example.com` })), ...Array.from({ length: 990 }, (_, i) => pupil(i)), learner(1)])
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const partial = await collectStreakRecipients({
      ...w.deps,
      max: 200,
      streakPage: async (after, limit) => (after === null ? w.deps.streakPage(after, limit) : { data: null, error: { message: 'down' } }),
    })
    quiet.mockRestore()
    expect(partial.error).toBeNull()
    expect(partial.recipients).toHaveLength(10)
  })
})
