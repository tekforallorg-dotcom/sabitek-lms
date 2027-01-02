/**
 * One lesson period on one shared computer, in one tab: the teacher puts a
 * lesson on today and signs out; a pupil who joined the class this morning and
 * is enrolled in nothing signs in, starts it, answers its quiz and ends the
 * period; the teacher signs in again and sees them counted.
 *
 *   node scripts/preview/fake-supabase.mjs & node scripts/preview/dev.mjs start &
 *   node scripts/preview/lesson.mjs        (the database started afresh)
 *
 * OLD_HOME=1: with the learner's new home switched off, as it is until it is switched on.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP = `http://127.0.0.1:${process.env.PREVIEW_PORT || 3199}`
const DB = `http://127.0.0.1:${process.env.PREVIEW_DB_PORT || 54399}`
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CLASS = '00000014-0000-4000-8000-000000000002'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const write = (table, method, query, row) =>
  fetch(`${DB}/rest/v1/${table}${query}`, { method, headers: { 'Content-Type': 'application/json', prefer: 'return=representation' }, body: JSON.stringify(row) }).then((r) => r.json())
const read = (path) => fetch(`${DB}/rest/v1/${path}`).then((r) => r.json())

const profile = mkdtempSync(join(tmpdir(), 'lesson-'))
const port = 9400 + Math.floor(Math.random() * 90)
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', 'about:blank'], { stdio: 'ignore' })

let failed = false
const step = (ok, what, more = '') => {
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${what}${ok ? '' : `   ${more}`}`)
  if (!ok) throw new Error(what)
}

try {
  const people = await (await fetch(`${DB}/preview/people`)).json()
  // Before anybody has asked for a page: the app remembers a switch for half a minute.
  if (process.env.OLD_HOME) await write('platform_settings', 'PATCH', '?key=eq.adaptive_home_learners', { value: false })
  const pupil = people.newsolo
  const [course] = await read(`courses?select=id,slug&title=eq.Our own biology`)
  const [lesson] = await read(`lessons?select=id,title&course_id=eq.${course.id}&order=lesson_order&limit=1`)
  await write('cohort_members', 'POST', '', { cohort_id: CLASS, user_id: pupil.id, status: 'active' })
  const questions = [{ id: 'a', question: 'How many halves make a whole?', options: ['Two', 'Three'], correct_answer: 0 }, { id: 'b', question: 'Which is more?', options: ['A quarter', 'A half'], correct_answer: 1 }]
  const [quiz] = await read(`quizzes?select=id&lesson_id=eq.${lesson.id}`)
  if (quiz) await write('quizzes', 'PATCH', `?id=eq.${quiz.id}`, { questions, title: 'Check' })
  else await write('quizzes', 'POST', '', { lesson_id: lesson.id, title: 'Check', pass_percentage: 70, questions })

  let target
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(500)
    target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((all) => all.find((one) => one.type === 'page'), () => null)
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject) })
  let n = 0
  const waiting = new Map()
  socket.addEventListener('message', ({ data }) => { const m = JSON.parse(data); waiting.get(m.id)?.(m.result ?? {}); waiting.delete(m.id) })
  const page = (method, params = {}) => new Promise((resolve) => { waiting.set(++n, resolve); socket.send(JSON.stringify({ id: n, method, params })) })
  await page('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false })
  const run = async (expression) => (await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value
  const text = () => run(`document.body.innerText.replace(/\\s+/g, ' ')`)
  const until = async (expression, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await run(expression)) return true; return false }
  const says = (words) => until(`document.body.innerText.includes(${JSON.stringify(words)})`)
  const press = async (words) => {
    const found = `[...document.querySelectorAll('button, a, [role=menuitem]')].find((el) => el.offsetParent && !el.disabled && (el.textContent.trim().startsWith(${JSON.stringify(words)}) || (el.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(words)})))`
    step(await until(`!!${found}`), `there is "${words}"`, (await text()).slice(0, 300))
    await run(`${found}.click()`)
    await sleep(400)
  }
  const signIn = async ({ email }, arrives) => {
    step(await until(`location.pathname === '/auth/login' && !!document.querySelector('input[name=email]')`), 'the sign-in page', await run('location.href'))
    await sleep(1500)
    step((await run(`document.querySelector('input[name=email]').value`)) === '', 'nobody else\'s address is filled in')
    await run(`(() => { const fill = (name, value) => { const i = document.querySelector('input[name=' + name + ']'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, value); i.dispatchEvent(new Event('input', { bubbles: true })) }
      fill('email', '${email}'); fill('password', 'made-up'); document.querySelector('button[type=submit]').click() })()`)
    step(await until(`location.pathname === '${arrives}'`, 20000), `arrives at ${arrives}`, await run('location.href'))
  }

  await page('Page.navigate', { url: `${APP}/auth/login` })
  await signIn(people.facilitator, '/institution/cohorts')
  await page('Page.navigate', { url: `${APP}/institution/cohorts/${CLASS}` })
  step(await until(`!!document.querySelector('#todays-lesson')`), 'the teacher can choose a lesson')
  await run(`(() => { const s = document.querySelector('#todays-lesson'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '${lesson.id}'); s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await sleep(300)
  await press("Start today's lesson")
  step(await says('Opened it'), 'it is on', (await text()).slice(0, 300))
  await press('Account menu')
  await press('Sign out')
  await until(`!document.cookie.includes('sb-')`)
  await page('Page.navigate', { url: `${APP}/auth/login` })

  await signIn(pupil, '/dashboard')
  if (process.env.OLD_HOME) {
    step(await says("Today's lesson · SS 1A"), 'the pupil sees it first', (await text()).slice(0, 400))
    await run(`[...document.querySelectorAll('button')].find((b) => b.textContent.includes("Today's lesson")).click()`)
  } else {
    step(await says('Today in SS 1A'), 'the pupil sees it first', (await text()).slice(0, 400))
    await press('Start lesson')
  }
  step(await until(`location.pathname.startsWith('/courses/${course.slug}/lessons/')`), 'it opens', await run('location.href'))
  await press('Take the quiz')
  step(await until(`document.querySelectorAll('fieldset').length > 0 && document.body.innerText.includes(${JSON.stringify(lesson.title)})`), 'the lesson and its quiz are there', (await text()).slice(0, 300))
  step(!(await text()).includes('Enroll in this course'), 'and does not ask them to enrol')
  await run(`(() => { for (const [q, o] of [[0, 0], [1, 1]]) { const sets = [...document.querySelectorAll('fieldset')].filter((f) => f.offsetParent && f.querySelector('input[type=radio]')); sets[q].querySelectorAll('input[type=radio]')[o].click() } })()`)
  await sleep(300)
  await press('Submit answers')
  await sleep(2500)
  const attempts = await read(`quiz_attempts?select=id,passed&user_id=eq.${pupil.id}`)
  step(attempts.length === 1 && attempts[0].passed === true, 'their answers are saved once, and passed', JSON.stringify(attempts) + (await text()).slice(0, 600))
  await press('Account menu')
  await press('End of period')
  step(await says('You are signed in as'), 'it names who is signed in')
  await press('Yes, sign me out')
  step(await until(`location.pathname === '/auth/login'`), 'ready for the next pupil', await run('location.href'))
  const left = await run(`JSON.stringify([...document.cookie.split(';').filter((one) => one.trim().startsWith('sb-')), ...Object.entries(localStorage).flat(), ...Object.entries(sessionStorage).flat()].filter((one) => one.trim().startsWith('sb-') || one.includes('${pupil.id}')))`)
  step(left === '[]', 'nothing of theirs is left', left)

  await signIn(people.facilitator, '/institution/cohorts')
  await page('Page.navigate', { url: `${APP}/institution/cohorts/${CLASS}` })
  await says('Opened it')
  const opened = await run(`[...document.querySelectorAll('dl div')].find((d) => d.textContent.includes('Opened it'))?.querySelector('dd').textContent`)
  step(opened === '1', 'the teacher sees that one has opened it', String(opened))
} catch (error) {
  failed = true
  console.log(String(error.message))
} finally {
  chrome.kill()
  await sleep(1000)
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* Windows may still hold a file */ }
}
console.log(failed ? '\nProblems' : '\nNo problems')
process.exitCode = failed ? 1 : 0
