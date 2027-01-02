/**
 * Pictures of the instructor pages in every size and data case, taken with a
 * headless Chrome of its own (a temporary profile, closed at the end).
 *
 *   node scripts/preview/fake-supabase.mjs & node scripts/preview/dev.mjs &
 *   (Two of the pictures answer a question. Start the database again before a
 *   second run, or those will already be answered.)
 *   node scripts/preview/shoot.mjs <output folder> [part of a shot's name]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWorld } from './fixtures.mjs'

const [out = 'preview-shots', only = ''] = process.argv.slice(2)
const APP = `http://127.0.0.1:${process.env.PREVIEW_PORT || 3199}`
const DB = `http://127.0.0.1:${process.env.PREVIEW_DB_PORT || 54399}`
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

const LAPTOP = [1440, 900], PHONE = [390, 844]
const press = (text) => `(() => { const b = [...document.querySelectorAll('button, a, summary')].find((el) => el.offsetParent && (el.textContent.trim().startsWith(${JSON.stringify(text)}) || (el.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(text)}))); if (!b) throw new Error('No control: ' + ${JSON.stringify(text)}); b.focus(); b.click() })()`
const type = (text) => `(() => { const i = document.activeElement; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })) })()`

/** A made-up course by its title, with its lessons in order: addresses are numbered as fixtures.mjs makes them. */
const MADE_UP = buildWorld().db
const slugOf = (title) => {
  const { id, slug } = MADE_UP.courses.find((course) => course.title === title)
  return { slug, lessons: MADE_UP.lessons.filter((lesson) => lesson.course_id === id).map((lesson) => lesson.slug) }
}
const LEARN = `/courses/${slugOf('Working with language AI').slug}`
const LEARN_LESSON = (n) => slugOf('Working with language AI').lessons[n]
const COVER = !process.env.COVER ? '0' : `document.querySelectorAll('img[src*="made-up-cover"]').forEach((img) => { img.removeAttribute('srcset'); img.src = 'data:image/jpeg;base64,${readFileSync(process.env.COVER).toString('base64')}' })`

/** name, instructor, size, then optionally: path, steps to run, full page */
const SHOTS = [
  // The organisation's home that fits the person (adaptive/README.md): as it opens, changed
  // in words and from the list, put back, and the way to the old page and back again.
  ...[LAPTOP, [768, 1024], PHONE].flatMap((size) => [
    [`fits-home-${size[0]}`, 'organiser', size, { path: '/institution/dashboard', full: true }],
    [`fits-team-${size[0]}`, 'organiser', size, { path: '/institution/team', full: true }],
    [`fits-panel-${size[0]}`, 'organiser', size, { path: '/institution/dashboard', steps: [press('Change this page')] }],
  ]),
  // Nothing made yet: one sentence, and nothing to scroll.
  ...[LAPTOP, [1536, 674], [1920, 1080], [768, 1024], PHONE, [360, 640]].map((size) => [`new-home-${size[0]}`, 'starter', size, { path: '/institution/dashboard', settle: 1500, steps: [`(() => { const d = document.documentElement; if (d.scrollHeight > d.clientHeight) throw new Error('scrolls: ' + d.scrollHeight + ' of ' + d.clientHeight) })()`] }]),
  ['new-questions-1536', 'blank', [1536, 674], { path: '/instructor/questions', settle: 1500, steps: [`(() => { const d = document.documentElement; if (d.scrollHeight > d.clientHeight) throw new Error('scrolls: ' + d.scrollHeight + ' of ' + d.clientHeight) })()`] }],
  ['new-account-1440', 'starter', LAPTOP, { path: '/institution/dashboard', steps: [press('Account menu')] }],
  ['new-menu-390', 'starter', PHONE, { path: '/institution/dashboard', steps: [press('Open menu')] }],
  // A short phone: the last thing in the menu can be reached.
  ['new-menu-360', 'starter', [360, 560], { path: '/institution/dashboard', steps: [press('Open menu'), `new Promise((r) => setTimeout(r, 300))`, `(() => { const out = [...document.querySelectorAll('header button')].filter((b) => b.offsetParent && b.textContent.includes('Sign out')).pop(); out.scrollIntoView({ block: 'nearest' }); if (out.getBoundingClientRect().bottom > innerHeight) throw new Error('Sign out cannot be reached') })()`] }],
  ['new-panel-1440', 'starter', LAPTOP, { path: '/institution/dashboard', steps: [press('Change this page')] }],
  ['fits-manager-1440', 'coordinator', LAPTOP, { path: '/institution/dashboard', full: true }],
  ['fits-menu-390', 'organiser', PHONE, { path: '/institution/dashboard', steps: [press('Open menu')] }],
  ['fits-wish-1440', 'coordinator', LAPTOP, { path: '/institution/dashboard', full: true, steps: [
    press('Change this page'), `document.getElementById('wish').focus()`, type('please start with my projects'), press('Change it'), `new Promise((r) => setTimeout(r, 1500))`,
    `(() => { const order = [...document.querySelectorAll('main h2')].map((h) => h.textContent); if (order[1] !== 'Your programmes') throw new Error('not first: ' + order); if (!document.body.innerText.includes('“Your programmes” is first now.')) throw new Error('not told') })()`] }],
  ['fits-undone-1440', 'coordinator', LAPTOP, { path: '/institution/dashboard', full: true, steps: [
    press('Change this page'), press('Hide: '), `new Promise((r) => setTimeout(r, 1500))`, press('Close'), press('Undo'), `new Promise((r) => setTimeout(r, 1500))`,
    `(() => { if (!document.body.innerText.includes('Undone.')) throw new Error('not undone') })()`] }],
  ['fits-old-1440', 'organiser', LAPTOP, { path: '/institution/dashboard', full: true, steps: [
    press('Account menu'), `new Promise((r) => setTimeout(r, 300))`, press('Use the old page'), `new Promise((r) => setTimeout(r, 4000))`, `(() => { if (!document.body.innerText.includes('Training Center Dashboard') && !document.body.innerText.includes('TRAINING CENTER DASHBOARD')) throw new Error('not the old page') })()`,
    `(() => { location.reload() })()`, `new Promise((r) => setTimeout(r, 5000))`, `(() => { if (!document.body.innerText.includes('You are on the old page.')) throw new Error('forgot the old page') })()`] }],
  ['fits-back-1440', 'organiser', LAPTOP, { path: '/institution/dashboard', full: true, steps: [
    press('Use the new page'), `new Promise((r) => setTimeout(r, 3000))`, `(() => { if (!document.body.innerText.includes('people are waiting to join Cohort 4')) throw new Error('not back') })()`] }],
  ['fits-off-1440', 'principal', LAPTOP, { path: '/institution/dashboard', full: true, steps: [`(() => { const asked = performance.getEntriesByType('resource').filter((one) => one.name.includes('/api/home')); if (asked.length) throw new Error('asked for the new page'); if (document.querySelector('header nav').innerText.includes('Team')) throw new Error('has the new menu') })()`] }],
  ['fits-access-1440', 'organiser', LAPTOP, { path: '/institution/dashboard', full: true, steps: [press('Change this page'), `document.getElementById('wish').focus()`, type('show me the passwords'), press('Change it'), `new Promise((r) => setTimeout(r, 1500))`, `(() => { if (!document.body.innerText.includes('Sign-in names')) throw new Error('no sign-in names') })()`] }],
  // The learner's home, one person for each situation. COVER=<picture>: what stands in for the made-up course cover.
  ...[LAPTOP, PHONE, [360, 740]].flatMap((size) => ['amina', 'musa', 'tunde', 'zara', 'bisi', 'femi', 'kola', 'gozi', 'both', 'sade', 'ife', 'hauwa', 'dayo'].map((who) => [`learner-${who}-${size[0]}`, who, size, { path: '/dashboard', full: true, steps: [COVER] }])),
  ['learner-menu-390', 'musa', PHONE, { path: '/dashboard', steps: [press('Open menu')] }],
  ['learner-panel-1440', 'amina', LAPTOP, { path: '/dashboard', steps: [press('Change this page')] }],
  ['learner-panel-360', 'amina', [360, 740], { path: '/dashboard', steps: [press('Change this page')] }],
  ...[['amina', 'Continue learning'], ['musa', 'Start lesson'], ['femi', 'Review lesson'], ['kola', 'Continue learning'], ['gozi', 'Continue learning'], ['sade', 'Start first lesson'], ['tunde', 'Browse courses'], ['zara', 'Join a cohort']].map(([who, label]) =>
    [`learner-go-${who}-1440`, who, LAPTOP, { path: '/dashboard', steps: [press(label), `new Promise((r) => setTimeout(r, 6000))`, `(() => { if (location.pathname === '/dashboard') throw new Error('still at home') ; if (/locked|Enrollment Required/i.test(document.querySelector('h1')?.textContent ?? '')) throw new Error('sent to a closed door') })()`] }]),
  ['learner-check-1440', 'ife', LAPTOP, { path: '/dashboard', steps: [press('Check for courses'), `new Promise((r) => setTimeout(r, 2500))`, `(() => { if (!document.body.innerText.includes('Nothing new yet.')) throw new Error('not told') })()`] }],
  ['learner-review-1440', 'bisi', LAPTOP, { path: '/dashboard', steps: [press('Review courses'), `new Promise((r) => setTimeout(r, 1000))`, `(() => { if (document.activeElement.id !== 'my-courses') throw new Error('the list is not reached') })()`] }],
  ['learner-old-1440', 'amina', LAPTOP, { path: '/dashboard', full: true, steps: [press('Account menu'), `new Promise((r) => setTimeout(r, 300))`, press('Use the old page'), `new Promise((r) => setTimeout(r, 4000))`, `(() => { if (!/learner dashboard/i.test(document.body.innerText) || document.querySelector('header nav').innerText.includes('Certificates')) throw new Error('not the old page and menu') })()`] }],
  ['learner-lost-390', 'dayo', PHONE, { path: '/dashboard', steps: [`(() => { const real = window.fetch; window.fetch = async (...a) => { if (String(a[0]).includes('/api/home')) throw new TypeError('Failed to fetch'); return real(...a) } })()`, press('Use the old page'), `new Promise((r) => setTimeout(r, 1500))`, press('Use the new page'), `new Promise((r) => setTimeout(r, 1500))`, `(() => { if (!document.body.innerText.includes('We could not open your page.')) throw new Error('not told') })()`] }],
  ['fits-settings-1440', 'organiser', LAPTOP, { path: '/institution/settings', full: true, settle: 2500 }],
  ['home-1440', 'class45', LAPTOP, { full: true }], ['home-1024', 'class45', [1024, 768]], ['home-768', 'class45', [768, 1024], { full: true }],
  ['home-390', 'class45', PHONE, { full: true }], ['home-360', 'class45', [360, 740]],
  ['help-1440', 'class45', LAPTOP, { steps: [press('See who needs help')] }], ['help-390', 'class45', PHONE, { steps: [press('See who needs help')] }],
  ...[LAPTOP, PHONE].flatMap((size) => ['overview', 'members'].map((tab) => [`class-${tab}-${size[0]}`, 'manager', size, { path: `/institution/cohorts/00000014-0000-4000-8000-000000000002?tab=${tab}`, full: true }])),
  // The teacher puts a lesson on today; then a pupil of the class signs in.
  ...[LAPTOP, PHONE].flatMap((size) => [
    [`today-teacher-${size[0]}`, 'facilitator', size, { path: '/institution/cohorts/00000014-0000-4000-8000-000000000002', full: true, settle: 2500, steps: [
      `(() => { const s = document.querySelector('#todays-lesson'); if (!s) return; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, s.querySelector('optgroup option').value); s.dispatchEvent(new Event('change', { bubbles: true })) })()`,
      `new Promise((r) => setTimeout(r, 300))`,
      `[...document.querySelectorAll('button')].find((b) => b.textContent.includes("Start today"))?.click()`] }],
    [`today-pupil-${size[0]}`, 'classmate', size, { path: '/dashboard', full: true, settle: 2500 }],
  ]),
  // Every role's pages as they are, for the design work.
  ['role-learner-home-1440', 'classmate', LAPTOP, { path: '/dashboard', full: true, settle: 2500 }],
  ['role-learner-courses-1440', 'classmate', LAPTOP, { path: '/courses', full: true, settle: 2500 }],
  ['role-learner-certificates-1440', 'classmate', LAPTOP, { path: '/certificates', full: true, settle: 2500 }],
  ['role-learner-profile-1440', 'classmate', LAPTOP, { path: '/profile', full: true, settle: 2500 }],
  ['role-teacher-home-1440', 'class45', LAPTOP, { path: '/instructor', full: true, settle: 2500 }],
  ['role-teacher-questions-1440', 'questions', LAPTOP, { path: '/instructor/questions', full: true, settle: 2500 }],
  ['role-teacher-create-1440', 'class45', LAPTOP, { path: '/instructor/courses/create', full: true, settle: 2500 }],
  ['role-school-home-1440', 'principal', LAPTOP, { path: '/institution/dashboard', full: true, settle: 2500 }],
  ['role-school-programs-1440', 'manager', LAPTOP, { path: '/institution/programs', full: true, settle: 2500 }],
  ['role-school-cohorts-1440', 'manager', LAPTOP, { path: '/institution/cohorts', full: true, settle: 2500 }],
  ['role-school-courses-1440', 'manager', LAPTOP, { path: '/institution/courses', full: true, settle: 2500 }],
  ['role-school-reports-1440', 'principal', LAPTOP, { path: '/institution/reports', full: true, settle: 2500 }],
  ['role-school-settings-1440', 'principal', LAPTOP, { path: '/institution/settings', full: true, settle: 2500 }],
  ['role-facilitator-home-1440', 'facilitator', LAPTOP, { path: '/institution/cohorts', full: true, settle: 2500 }],
  ['role-viewer-home-1440', 'viewer', LAPTOP, { path: '/institution/reports', full: true, settle: 2500 }],
  ['role-admin-home-1440', 'boss', LAPTOP, { path: '/admin', full: true, settle: 2500 }],
  ['role-admin-analytics-1440', 'boss', LAPTOP, { path: '/admin/analytics', full: true, settle: 2500 }],
  ['role-admin-users-1440', 'boss', LAPTOP, { path: '/admin/users', full: true, settle: 2500 }],
  ['role-admin-institutions-1440', 'boss', LAPTOP, { path: '/admin/institutions', full: true, settle: 2500 }],
  ['role-admin-applications-1440', 'boss', LAPTOP, { path: '/admin/applications', full: true, settle: 2500 }],
  ['role-admin-courses-1440', 'boss', LAPTOP, { path: '/admin/courses', full: true, settle: 2500 }],
  ['role-learner-home-390', 'classmate', PHONE, { path: '/dashboard', full: true, settle: 2500 }],
  ['role-teacher-home-390', 'class45', PHONE, { path: '/instructor', full: true, settle: 2500 }],
  ['role-school-home-390', 'principal', PHONE, { path: '/institution/dashboard', full: true, settle: 2500 }],
  ['role-school-reports-390', 'principal', PHONE, { path: '/institution/reports', full: true, settle: 2500 }],
  ['role-facilitator-home-390', 'facilitator', PHONE, { path: '/institution/cohorts', full: true, settle: 2500 }],
  ['role-admin-home-390', 'boss', PHONE, { path: '/admin', full: true, settle: 2500 }],
  // The course and lesson pages in each of their states (fixtures: "at3" has done three lessons of thirteen).
  ...[false, true].flatMap((passing) => [LAPTOP, PHONE, [360, 740]].flatMap((size) => {
    const at = (name, who, lesson, options = {}) => [`learn-${name}-${size[0]}`, who, size, { path: lesson === null ? LEARN : `${LEARN}/lessons/${LEARN_LESSON(lesson)}`, full: true, ...options }]
    const answers = (...picks) => `(() => { [...document.querySelectorAll('fieldset')].forEach((set, i) => set.querySelectorAll('input')[${JSON.stringify(picks)}[i]]?.click()) })()`
    const wait = (ms) => `new Promise((r) => setTimeout(r, ${ms}))`
    // On a phone the SabiBot button floats at the right: whatever the page is scrolled to, no main button reaches under it.
    const clear = size[0] < 700 ? [wait(2500), `(() => { const bot = document.querySelector('button.fixed.bottom-4, .fixed.bottom-4 button'); if (!bot) throw new Error('no SabiBot button to look at'); const edge = bot.getBoundingClientRect().left; const mains = [...document.querySelectorAll('[aria-label="What to do next"] button, [aria-label="What to do next"] a')].filter((b) => b.className.includes('bg-red-600')); if (!mains.length) throw new Error('no main button'); for (const b of mains) if (b.getBoundingClientRect().right > edge) throw new Error('under SabiBot: ' + b.textContent) })()`] : []
    // Answers of the shot before are still there, as they should be.
    const quiz = [`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Clear answers and close')?.click()`, press('Take the quiz')]
    // Last, because it is kept: the quiz of lesson 4 is passed.
    if (passing) return [at('quiz-passed', 'at3', 3, { steps: [...quiz, answers(1, 1, 0, 1, 1), press('Submit answers'), wait(2500), ...clear] })]
    return [
      at('course-new', 'at0', null), at('course-part', 'at4', null, { steps: clear }), at('course-done', 'at13', null), at('course-visitor', 'newsolo', null),
      at('course-locked', 'at4', null, { steps: [press('Working with text'), press('Finding names')], full: false }),
      at('course-preview', 'guide', null, { path: `${LEARN}?preview=1` }),
      at('reading', 'at0', 0), at('reading-top', 'at0', 0, { full: false }), at('reading-done', 'at1', 0), at('video', 'at1', 1), at('video-open', 'at1', 1, { steps: [press('Play video')] }), at('pdf', 'at2', 2), at('slides', 'at5', 5), at('upload', 'at6', 6),
      at('quiz-waiting', 'at3', 3, { steps: clear }), at('quiz-again', 'at4', 4),
      at('quiz-open', 'at3', 3, { steps: [...quiz, answers(1, 1), ...clear] }),
      at('quiz-missing', 'at3', 3, { steps: [...quiz, answers(1, 1), press('Submit answers')], full: false }),
      at('quiz-offline', 'at3', 3, { steps: [...quiz, answers(1, 1, 0, 0, 1), `(() => { const real = window.fetch; window.fetch = async (...a) => { if (String(a[0]).includes('/grade')) throw new TypeError('Failed to fetch'); return real(...a) } })()`, press('Submit answers'), wait(1000)], full: false }),
      at('quiz-failed', 'at3', 3, { steps: [...quiz, answers(1, 1, 0, 1, 0), press('Submit answers'), wait(2500), ...clear] }),
      at('quiz-late', 'lateQuiz', null), at('quiz-late-lesson', 'lateQuiz', 12), at('empty', 'lateQuiz', 8, { full: false }),
      at('long', 'lateQuiz', 7, { full: false, steps: [`window.scrollTo(0, 1500)`, wait(300)] }), at('long-open', 'lateQuiz', 7, { full: false, steps: [`window.scrollTo(0, 1500)`, wait(300), press('On this page. You are at')] }),
      [`learn-paid-${size[0]}`, 'newsolo', size, { path: `/courses/${slugOf('Writing with care').slug}`, full: true }],
      [`learn-ended-${size[0]}`, 'ended', size, { path: `/courses/${slugOf('Writing with care').slug}`, full: true }],
      [`learn-ended-lesson-${size[0]}`, 'ended', size, { path: `/courses/${slugOf('Writing with care').slug}/lessons/${slugOf('Writing with care').lessons[0]}` }],
      at('last', 'at12', 12), at('finished', 'at13', 12), at('not-in', 'newsolo', 0), at('folds', 'at0', 0, { steps: [press('My notes'), press('Ask your instructor'), press('Summary of'), press('Ask AI')] }),
      at('locked-tap', 'at3', 3, { steps: [...(size[0] < 700 ? [press('Lessons')] : []), press('Working with text'), press('Finding names')], full: false }),
      at('preview', 'guide', 3, { path: `${LEARN}/preview/${LEARN_LESSON(3)}` }),
      ...(size[0] < 700 ? [at('outline', 'at3', 3, { steps: [press('Lessons')], full: false })] : []),
      [`learn-behind-${size[0]}`, 'behind', size, { path: `/courses/${slugOf('Writing with care').slug}`, full: true }],
      [`learn-behind-lesson-${size[0]}`, 'behind', size, { path: `/courses/${slugOf('Writing with care').slug}/lessons/${slugOf('Writing with care').lessons[0]}` }],
    ]
  })),
  ['learn-reading-1024', 'at0', [1024, 768], { path: `${LEARN}/lessons/${LEARN_LESSON(0)}` }],
  ['none-1440', 'none', LAPTOP], ['none-390', 'none', PHONE], ['draft-1440', 'draft', LAPTOP], ['empty-1440', 'empty', LAPTOP], ['blank-1440', 'blank', LAPTOP],
  ['finished-1440', 'finished', LAPTOP, { full: true }], ['big-1440', 'big400', LAPTOP, { full: true }], ['asked-1440', 'questions', LAPTOP], ['closed-1440', 'unpublished', LAPTOP],
  ['failing-1440', 'failing', LAPTOP], ['halfway-1440', 'halfway', LAPTOP, { full: true }], ['halfway-other-1440', 'halfway', LAPTOP, { full: true, steps: [`(() => { const s = document.querySelector('#pupils').parentElement.querySelector('select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, [...s.options].find((o) => o.text === 'Basic science').value); s.dispatchEvent(new Event('change', { bubbles: true })) })()`], settle: 2500 }], ['home-320', 'class45', [320, 700], { full: true }], ['home-1024-list', 'class45', [1024, 768], { full: true }], ['suspended-1440', 'suspended', LAPTOP],
  ['questions-some-1440', 'questions', LAPTOP, { path: '/instructor/questions' }], ['questions-some-390', 'questions', PHONE, { path: '/instructor/questions' }],
  ['questions-none-1440', 'empty', LAPTOP, { path: '/instructor/questions' }], ['questions-many-1440', 'inbox', LAPTOP, { path: '/instructor/questions' }],
  // An old bookmark for somebody else's course: asked at most once, and all of theirs is shown.
  ['questions-notmine-1440', 'questions', LAPTOP, { path: '/instructor/questions', steps: [
    `fetch('${DB}/rest/v1/courses?select=id&limit=1').then((r) => r.json()).then(([c]) => { location.href = '/instructor/questions?course=' + c.id })`,
    `new Promise((r) => setTimeout(r, 5000))`,
    `(() => { const n = performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/instructor/questions')).length; if (n > 3) throw new Error('asked ' + n + ' times'); if (!document.body.innerText.includes('3 questions to answer')) throw new Error('their own are not shown') })()`] }],
  // Sent, and the other list opened before it is saved ("early": saved after that
  // list is read; "late": saved before, and heard of after).
  ...['early', 'late'].map((who) => [`questions-${who}-1440`, who, LAPTOP, { path: '/instructor/questions', steps: [
    `(() => { const real = window.fetch; const wait = () => new Promise((r) => setTimeout(r, 2500)); window.fetch = async (...a) => { const slow = String(a[0]).includes('answer-question'); if (slow && ${who === 'early'}) await wait(); const res = await real(...a); if (slow && ${who === 'late'}) await wait(); return res } })()`,
    `document.querySelector('textarea').focus()`, type('Yes, it can.'), press('Send answer'), press('Answered'),
    `new Promise((r) => setTimeout(r, 4500))`,
    `(() => { for (const words of ['To answer (2)', 'Answered (1)', 'Yes, it can.']) if (!document.body.innerText.includes(words)) throw new Error('missing: ' + words) })()`,
    press('To answer'), `new Promise((r) => setTimeout(r, 1500))`,
    `(() => { if (!document.body.innerText.includes('2 questions to answer') || [...document.querySelectorAll('textarea')].some((t) => t.value)) throw new Error('still asks for the saved one') })()`] }]),
  // Sent, and the page left before word of it is back: "leaving" returns to
  // Questions before it is saved, "going" stays on the dashboard after it is.
  ...['leaving', 'going'].map((who) => [`questions-${who}-1440`, who, LAPTOP, { path: '/instructor/questions', steps: [
    `(() => { const real = window.fetch; const wait = () => new Promise((r) => setTimeout(r, ${who === 'leaving' ? 9000 : 5000})); window.fetch = async (...a) => { const slow = String(a[0]).includes('answer-question'); if (slow && ${who === 'leaving'}) await wait(); const res = await real(...a); if (slow && ${who === 'going'}) await wait(); return res } })()`,
    `document.querySelector('textarea').focus()`, type('Yes, it can.'), press('Send answer'), press('Home'), `new Promise((r) => setTimeout(r, 2000))`,
    ...(who === 'leaving' ? [press('Questions'), `new Promise((r) => setTimeout(r, 1200))`, `(() => { if (!document.body.innerText.includes('Sending...')) throw new Error('does not say it is on its way') })()`] : []),
    `new Promise((r) => setTimeout(r, 6000))`,
    `(() => { const words = ${JSON.stringify(who === 'leaving' ? '2 questions to answer' : '2 questions are waiting')}; if (!document.body.innerText.includes(words)) throw new Error('missing: ' + words + ' in ' + document.querySelector('main').innerText.slice(0, 200)) })()`] }]),
  // The connection drops, the dashboard is read, and only then is the answer saved
  // (on the phone it never is): the figure is not called certain until it is.
  ...[LAPTOP, PHONE].map((size) => [`questions-lost-${size[0]}`, 'lost', size, { path: '/instructor/questions', steps: [
    `(() => { const real = window.fetch; window.fetch = async (...a) => { if (!String(a[0]).includes('answer-question')) return real(...a); throw new TypeError('Failed to fetch') }; sessionStorage.asked = document.querySelector('textarea').id.slice(6) })()`,
    `document.querySelector('textarea').focus()`, type('Yes, it can.'), press('Send answer'),
    `(() => { const go = [...document.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/instructor'); go.click() })()`, `new Promise((r) => setTimeout(r, 3000))`,
    `(() => { for (const words of ['${size === LAPTOP ? 3 : ''} questions are waiting', 'We are still checking']) if (!document.body.innerText.includes(words)) throw new Error('missing: ' + words) })()`,
    // Loaded again, and only then saved: right as soon as somebody looks again.
    `(() => { location.reload() })()`, `new Promise((r) => setTimeout(r, 2500))`,
    ...(size === LAPTOP ? [`(async () => { for (let i = 0; i < 40; i++) { if (document.body.innerText.includes('3 questions are waiting')) return; await new Promise((r) => setTimeout(r, 200)) } throw new Error('not 3 after loading again') })()`, `fetch('${DB}/rest/v1/lesson_questions?id=eq.' + sessionStorage.asked, { method: 'PATCH', body: JSON.stringify({ answer: 'Yes, it can.', answered_at: 'now' }) }).then(() => 0)`, `(() => { document.dispatchEvent(new Event('visibilitychange')) })()`, `new Promise((r) => setTimeout(r, 1500))`, `(() => { if (!document.body.innerText.includes('2 questions are waiting') || document.body.innerText.includes('We are still checking')) throw new Error('not settled') })()`] : [])] }]),
  // 45 waiting: more is shown, and one far down is answered.
  ['questions-more-1440', 'inbox', LAPTOP, { path: '/instructor/questions', steps: [
    press('Show more'), `new Promise((r) => setTimeout(r, 1500))`, press('Show more'), `new Promise((r) => setTimeout(r, 1500))`,
    `(() => { const n = document.querySelectorAll('article').length; if (n !== 45) throw new Error(n + ' shown, not 45'); if (document.body.innerText.includes('Show more')) throw new Error('still offers more') })()`,
    `(() => { const all = [...document.querySelectorAll('article')]; [...all[40].querySelectorAll('button')].find((b) => b.textContent === 'Answer').click() })()`,
    type('Far down.'), press('Send answer'), `new Promise((r) => setTimeout(r, 2000))`,
    `(() => { for (const words of ['44 questions to answer', 'Answered (31)', 'Far down.', 'Your answer is saved.']) if (!document.body.innerText.includes(words)) throw new Error('missing: ' + words) })()`] }],
  // Answered by somebody else first: what was written is still there after looking at the other list.
  ['questions-kept-1440', 'overtaken', LAPTOP, { path: '/instructor/questions', full: true, steps: [
    `(async () => { const t = document.querySelector('textarea'); await fetch('${DB}/rest/v1/lesson_questions?id=eq.' + t.id.slice(6), { method: 'PATCH', body: JSON.stringify({ answer: 'Theirs.', answered_at: 'now' }) }); t.focus() })()`,
    type('What I wrote myself.'), press('Send answer'), press('Answered'), `new Promise((r) => setTimeout(r, 1500))`,
    `(() => { for (const words of ['Theirs.', 'What I wrote myself.']) if (!document.body.innerText.includes(words)) throw new Error('missing: ' + words) })()`] }],
  // A school admin takes an instructor off the team, and the courses are handed over first.
  ...[LAPTOP, PHONE].map((size) => [`team-${size[0]}`, 'principal', size, { path: '/institution/dashboard', full: true, steps: [
    `(async () => { const people = await (await fetch('${DB}/preview/people')).json(); await fetch('${DB}/rest/v1/institution_members?user_id=eq.' + people.viewer.id, { method: 'PATCH', body: JSON.stringify({ role: 'instructor' }) }); location.reload() })()`,
    `new Promise((r) => setTimeout(r, 5000))`,
    `(() => { const row = [...document.querySelectorAll('select')].find((s) => s.getAttribute('aria-label') === 'What Writer Ade does'); [...row.parentElement.querySelectorAll('button')].find((b) => b.textContent === 'Remove').click() })()`,
    `[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.textContent === 'Remove').click()`,
    `new Promise((r) => setTimeout(r, 2500))`,
    `(() => { for (const words of ['Choose who looks after their courses now.', 'Our own biology', 'Viewer Ade']) if (!document.body.innerText.includes(words)) throw new Error('missing: ' + words) })()`] }]),
  ['questions-sent-1440', 'sending', LAPTOP, { path: '/instructor/questions', steps: [`document.querySelector('textarea').focus()`, type('Yes. A half is one of two equal pieces, and a third is one of three.'), press('Send answer')], settle: 2000 }],
  // --- Instructor home, questions and course results (redesign/instructor) ---
  ...[LAPTOP, PHONE, [360, 740]].map((size) => [`ins-home-${size[0]}`, 'class45', size, { full: true }]),
  ...['none', 'questions', 'draft', 'empty', 'steady', 'pair', 'finished', 'halfway', 'failing', 'dean'].flatMap((who) =>
    [LAPTOP, PHONE].map((size) => [`ins-state-${who}-${size[0]}`, who, size, { full: true }])),
  ['ins-help-390', 'class45', PHONE, { steps: [press('See who needs help'), `(() => { if (document.activeElement?.id !== 'pupils') throw new Error('focus is not on the list') })()`] }],
  ['ins-steps-1440', 'empty', LAPTOP, { full: true, steps: [press('Getting started')] }],
  ['ins-all-1440', 'class45', LAPTOP, { full: true, steps: [press('Show all 4')] }],
  ...[LAPTOP, PHONE].flatMap((size) => [
    [`ins-questions-${size[0]}`, 'questions', size, { path: '/instructor/questions', full: true }],
    [`ins-questions-none-${size[0]}`, 'empty', size, { path: '/instructor/questions', full: true }],
  ]),
  // The final set: a training organisation.
  ...[LAPTOP, PHONE, [360, 740]].map((size) => [`final-home-${size[0]}`, 'academy', size, { full: true }]),
  ...[LAPTOP, PHONE].map((size) => [`final-questions-${size[0]}`, 'academyasked', size, { path: '/instructor/questions', full: true }]),
  ...[LAPTOP, PHONE].flatMap((size) => [false, true].map((open) => [`final-results${open ? '-open' : ''}-${size[0]}`, 'academy', size, { full: true, steps: [
    `(() => { [...document.querySelectorAll('a')].find((a) => a.getAttribute('href').endsWith('/analytics')).click() })()`,
    `(async () => { for (let i = 0; i < 80; i++) { if (document.body.innerText.includes('joined.')) return; await new Promise((r) => setTimeout(r, 250)) } throw new Error('the results did not open') })()`,
    ...(open ? [`document.querySelectorAll('details').forEach((d) => { d.open = true })`, `document.getElementById('message-text').focus()`, type('We meet online on Monday at 10.'), press('Send message'), `new Promise((r) => setTimeout(r, 1500))`,
      `(() => { if (!document.body.innerText.includes('Send this to 42 learners now?')) throw new Error('not asked first') })()`] : [])] }])),
  // The bell of somebody without an email address: the message opened, and the list down to "Show older".
  ...[LAPTOP, [360, 740]].flatMap((size) => [
    [`final-bell-${size[0]}`, 'academylearner', size, { path: '/dashboard', settle: 1500, steps: [`document.querySelector('[aria-controls=notifications]').click()`, `new Promise((r) => setTimeout(r, 1200))`, `document.querySelector('#notifications li button').click()`] }],
    [`final-bell-older-${size[0]}`, 'academylearner', size, { path: '/dashboard', settle: 1000, steps: [`document.querySelector('[aria-controls=notifications]').click()`, `new Promise((r) => setTimeout(r, 1200))`, press('Show older'), `new Promise((r) => setTimeout(r, 1000))`,
      `(() => { const n = document.querySelectorAll('#notifications li').length; if (n !== 19) throw new Error(n + ' shown, not 19'); const small = [...document.querySelectorAll('#notifications button, #notifications a')].filter((b) => b.getBoundingClientRect().height < 48); if (small.length) throw new Error(small.length + ' under 48px'); document.querySelector('#notifications .overflow-y-auto').scrollTo(0, 9999) })()`] }],
  ]),
  // By way of Home, as people go there.
  ...['class45', 'few', 'edited', 'big400', 'long55'].flatMap((who) => [LAPTOP, PHONE].map((size) => [`ins-results-${who}-${size[0]}`, who, size, { full: true, steps: [
    `(() => { [...document.querySelectorAll('a')].find((a) => a.getAttribute('href').endsWith('/analytics')).click() })()`,
    `(async () => { for (let i = 0; i < 80; i++) { if (document.body.innerText.includes('joined.')) return; await new Promise((r) => setTimeout(r, 250)) } throw new Error('the results did not open') })()`,
    ...(who === 'class45' ? [`document.querySelectorAll('details').forEach((d) => { d.open = true })`] : [])] }])),
]

// The course builder: a course being made, what it needs next, a lesson being written, its quiz.
const rest = (ms) => `new Promise((r) => setTimeout(r, ${ms}))`
const course = (who) => `/instructor/courses/using-data-${who}`
SHOTS.push(
  ...[LAPTOP, PHONE, [360, 740]].flatMap((size) => [
    [`builder-blocked-${size[0]}`, 'builder', size, { path: course('builder'), full: true }],
    [`builder-lesson-${size[0]}`, 'builder', size, { path: course('builder'), steps: [press('1Understanding data'), rest(2500)] }],
    [`builder-quiz-${size[0]}`, 'builderready', size, { path: course('builderready'), full: true, steps: [press('1Understanding data'), rest(1500), press('Edit quiz'), rest(3500)] }],
  ]),
  ...[LAPTOP, PHONE].flatMap((size) => [
    [`builder-create-${size[0]}`, 'builder', size, { path: '/instructor/courses/create', full: true }],
    [`builder-ready-${size[0]}`, 'builderready', size, { path: course('builderready'), full: true }],
    [`builder-live-${size[0]}`, 'builderlive', size, { path: course('builderlive'), full: true }],
    [`builder-details-${size[0]}`, 'builder', size, { path: course('builder'), full: true, steps: [press('Edit title'), press('More details')] }],
    [`builder-module-${size[0]}`, 'builder', size, { path: course('builder'), steps: [press('Edit module')] }],
    [`builder-order-${size[0]}`, 'builder', size, { path: course('builder'), steps: [press('Change order')] }],
    [`builder-new-${size[0]}`, 'builder', size, { path: course('builder'), steps: [press('Add a lesson'), rest(2500), press('More text tools')] }],
    [`builder-question-${size[0]}`, 'builder', size, { path: course('builder'), steps: [press('Add questions'), rest(3500), press('Save quiz')] }],
  ]),
)

const profile = mkdtempSync(join(tmpdir(), 'instructor-shots-'))
const port = 9400 + Math.floor(Math.random() * 400)
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--hide-scrollbars', '--no-first-run', '--disable-extensions', 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      const page = pages.find((p) => p.type === 'page')
      if (page) return new WebSocket(page.webSocketDebuggerUrl)
    } catch { /* not up yet */ }
    await sleep(500)
  }
  throw new Error('Chrome did not start')
}

const problems = []
try {
  mkdirSync(out, { recursive: true })
  const people = await (await fetch(`${DB}/preview/people`)).json()
  const socket = await connect()
  await new Promise((resolve) => socket.addEventListener('open', resolve))
  let id = 0
  const waiting = new Map()
  let shot = ''
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    if (message.id) {
      waiting.get(message.id)?.(message)
      waiting.delete(message.id)
    } else if (message.method === 'Runtime.exceptionThrown') {
      problems.push(`${shot}: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`)
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      problems.push(`${shot}: ${message.params.args.map((arg) => arg.value ?? arg.description).join(' ').slice(0, 400)}`)
    }
  })
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      waiting.set(++id, resolve)
      socket.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => {
    const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'failed')
    return result?.result?.value
  }
  await send('Page.enable')
  await send('Runtime.enable')

  for (const [name, who, [width, height], options = {}] of SHOTS.filter(([shotName]) => only.split(',').some((part) => shotName.includes(part)))) {
    shot = name
    const { id: sub, email } = people[who]
    const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const expires = Math.floor(Date.now() / 1000) + 36000
    const token = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub, exp: expires, aud: 'authenticated', role: 'authenticated' })}.${part('made-up')}`
    const session = { access_token: token, refresh_token: 'made-up', token_type: 'bearer', expires_in: 36000, expires_at: expires, user: { id: sub, email, aud: 'authenticated', app_metadata: {}, user_metadata: {} } }
    await send('Network.clearBrowserCookies')
    await send('Network.setCookie', { name: 'sb-127-auth-token', value: `base64-${part(session)}`, url: APP })
    const phone = width < 700
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: phone ? 2 : 1, mobile: phone })
    await send('Page.navigate', { url: 'about:blank' })
    await send('Page.navigate', { url: APP + (options.path ?? '/instructor') })
    const settled = `!!document.querySelector('h1') && !document.querySelector('[class*=wait]') && !document.querySelector('.sabi-loader-head')`
    if (options.settle && !options.steps) await sleep(options.settle + 3000)
    else for (let i = 0; i < 120 && !(await evaluate(settled).catch(() => false)); i++) await sleep(250)
    await sleep(500)
    try {
      for (const step of options.steps ?? []) {
        await evaluate(step)
        await sleep(700)
      }
      if (options.steps && options.settle) await sleep(options.settle)
    } catch (error) {
      problems.push(`${name}: ${error.message}`)
    }
    await evaluate(`document.querySelectorAll('nextjs-portal').forEach((el) => el.remove())`)
    const sideways = await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
    if (sideways > 0) problems.push(`${name}: scrolls sideways by ${sideways}px`)
    if (options.full) {
      const tall = await evaluate('document.documentElement.scrollHeight')
      await send('Emulation.setDeviceMetricsOverride', { width, height: Math.min(tall, 3200), deviceScaleFactor: 1, mobile: phone })
      await sleep(400)
    }
    const { result } = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(out, `${name}.png`), Buffer.from(result.data, 'base64'))
    console.log(name)
  }
  socket.close()
} finally {
  chrome.kill()
  await sleep(1000)
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* Windows may still hold a file */ }
}
console.log(problems.length ? `\nProblems:\n${[...new Set(problems)].join('\n')}` : '\nNo problems')
