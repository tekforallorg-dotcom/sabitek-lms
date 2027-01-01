/**
 * The line drops straight after a passing quiz is sent: the answers arrive and
 * the result does not. The page is opened again, the line comes back, and the
 * same answers are sent again. One attempt, one completion, the next lesson
 * open, no answer lost. Then the same with the line gone before the lesson
 * could be marked as finished.
 *
 *   node scripts/preview/fake-supabase.mjs & node scripts/preview/dev.mjs start &
 *   node scripts/preview/line.mjs        (the database started afresh)
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP = `http://127.0.0.1:${process.env.PREVIEW_PORT || 3199}`
const DB = `http://127.0.0.1:${process.env.PREVIEW_DB_PORT || 54399}`
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const read = (path) => fetch(`${DB}/rest/v1/${path}`).then((r) => r.json())

const profile = mkdtempSync(join(tmpdir(), 'line-'))
const port = 9500 + Math.floor(Math.random() * 90)
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', 'about:blank'], { stdio: 'ignore' })

let failed = false
const step = (ok, what, more = '') => {
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${what}${ok ? '' : `   ${more}`}`)
  if (!ok) throw new Error(what)
}

try {
  const people = await (await fetch(`${DB}/preview/people`)).json()
  const [course] = await read('courses?select=id,slug&title=eq.AI for Beginners: Understanding Artificial Intelligence')
  const lessonCalled = async (title) => (await read(`lessons?select=id,slug,title&course_id=eq.${course.id}`)).find((one) => one.title === title)

  let target
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(500)
    target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((all) => all.find((one) => one.type === 'page'), () => null)
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject) })
  let n = 0
  const waiting = new Map()
  const page = (method, params = {}) => new Promise((resolve) => { waiting.set(++n, resolve); socket.send(JSON.stringify({ id: n, method, params })) })
  /** Requests whose answer is lost on the way back: the server has done its work. */
  let lost = null
  let losses = 0
  socket.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data)
    if (m.id) { waiting.get(m.id)?.(m.result ?? {}); waiting.delete(m.id); return }
    if (m.method !== 'Fetch.requestPaused') return
    const { requestId, request } = m.params
    if (lost?.(request)) { losses++; page('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' }) }
    else page('Fetch.continueRequest', { requestId })
  })
  const run = async (expression) => (await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value
  const text = () => run(`document.body.innerText.replace(/\\s+/g, ' ')`)
  const until = async (expression, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await run(expression)) return true; return false }
  const says = async (words, what = `it says "${words}"`) => step(await until(`document.body.innerText.includes(${JSON.stringify(words)})`), what, (await text()).slice(-600))
  const press = async (words) => {
    const found = `[...document.querySelectorAll('button, a')].find((el) => el.offsetParent && !el.disabled && el.textContent.trim().startsWith(${JSON.stringify(words)}))`
    step(await until(`!!${found}`), `there is "${words}"`, (await text()).slice(-600))
    await run(`${found}.click()`)
    await sleep(300)
  }
  const choices = () => run(`JSON.stringify([...document.querySelectorAll('fieldset')].map((set) => [...set.querySelectorAll('input')].findIndex((one) => one.checked)))`)
  const open = async (who, lesson) => {
    const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const expires = Math.floor(Date.now() / 1000) + 36000
    const token = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: who.id, exp: expires, aud: 'authenticated', role: 'authenticated' })}.${part('made-up')}`
    const session = { access_token: token, refresh_token: 'made-up', token_type: 'bearer', expires_in: 36000, expires_at: expires, user: { id: who.id, email: who.email, aud: 'authenticated', app_metadata: {}, user_metadata: {} } }
    await page('Network.clearBrowserCookies')
    await page('Network.setCookie', { name: 'sb-127-auth-token', value: `base64-${part(session)}`, url: APP })
    await page('Page.navigate', { url: `${APP}/courses/${course.slug}/lessons/${lesson.slug}` })
  }
  const RIGHT = [1, 1, 0, 0, 1]
  const answer = () => run(`(() => { const sets = [...document.querySelectorAll('fieldset')]; ${JSON.stringify(RIGHT)}.forEach((pick, i) => sets[i].querySelectorAll('input')[pick].click()) })()`)
  const saved = async (who, lesson) => ({
    attempts: (await read(`quiz_attempts?select=id,passed,submission_id&user_id=eq.${who.id}&lesson_id=eq.${lesson.id}`)).filter((one) => one.passed),
    done: await read(`user_progress?select=id&user_id=eq.${who.id}&lesson_id=eq.${lesson.id}`),
  })

  await page('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await page('Page.enable')
  // Held when the answer is there, so the server has already saved what was sent.
  await page('Fetch.enable', { patterns: [{ urlPattern: '*/api/quizzes/grade*', requestStage: 'Response' }, { urlPattern: '*/rest/v1/user_progress*', requestStage: 'Request' }] })

  console.log('\nThe result is lost on its way back')
  const reading = await lessonCalled('Natural Language Processing (NLP) - How AI Understands Human Language')
  await open(people.at3, reading)
  await press('Take the quiz')
  await answer()
  lost = ({ url }) => url.includes('/api/quizzes/grade')
  await press('Submit answers')
  await says('Your answers are still here')
  let now = await saved(people.at3, reading)
  step(losses > 0 && now.attempts.length === 1, 'the server has the answers, and the learner does not know it', JSON.stringify(now))
  step(now.done.length === 0, 'and the lesson is not finished yet', JSON.stringify(now))
  step((await choices()) === JSON.stringify(RIGHT), 'every answer is still chosen', await choices())
  await press('Try again')
  await says('Your answers are still here')
  await page('Page.reload')
  await says('we did not get your result')
  step((await choices()) === JSON.stringify(RIGHT), 'and after the page was opened again', await choices())
  lost = null
  await press('Try again')
  await says('You passed with 5 of 5 right.')
  await press('Next lesson')
  step(await until(`document.querySelector('h1')?.textContent === 'Foundations: quiz'`), 'the next lesson opens', await text())
  now = await saved(people.at3, reading)
  step(now.attempts.length === 1 && now.done.length === 1, 'one attempt, one completion', JSON.stringify(now))

  console.log('\nPassed, and the line is gone before the lesson is marked as finished')
  const quiz = await lessonCalled('Foundations: quiz')
  await press('Take the quiz')
  await answer()
  lost = ({ url, method }) => url.includes('/user_progress') && method === 'POST'
  await press('Submit answers')
  await says('Not saved yet')
  await press('Close')
  await says('The lesson is not marked as finished yet.')
  lost = null
  await press('Mark as finished')
  await press('Next lesson')
  step(await until(`document.querySelector('h1')?.textContent === 'Finding names and places'`), 'the next lesson opens', await text())
  now = await saved(people.at3, quiz)
  step(now.attempts.length === 1 && now.done.length === 1, 'one attempt, one completion', JSON.stringify(now))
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
