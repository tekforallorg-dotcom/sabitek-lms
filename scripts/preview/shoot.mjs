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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [out = 'preview-shots', only = ''] = process.argv.slice(2)
const APP = `http://127.0.0.1:${process.env.PREVIEW_PORT || 3199}`
const DB = `http://127.0.0.1:${process.env.PREVIEW_DB_PORT || 54399}`
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

const LAPTOP = [1440, 900], PHONE = [390, 844]
const press = (text) => `(() => { const b = [...document.querySelectorAll('button, a, summary')].find((el) => el.offsetParent && (el.textContent.trim().startsWith(${JSON.stringify(text)}) || (el.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(text)}))); if (!b) throw new Error('No control: ' + ${JSON.stringify(text)}); b.focus(); b.click() })()`
const type = (text) => `(() => { const i = document.activeElement; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })) })()`

/** name, instructor, size, then optionally: path, steps to run, full page */
const SHOTS = [
  ['45-1440', 'class45', LAPTOP], ['45-1280', 'class45', [1280, 800]], ['45-1024', 'class45', [1024, 768]],
  ['45-768', 'class45', [768, 1024]], ['45-390', 'class45', PHONE], ['45-360', 'class45', [360, 740]],
  ['45-1440-full', 'class45', LAPTOP, { full: true }], ['45-390-full', 'class45', PHONE, { full: true }],
  ['45-1920', 'class45', [1920, 1080]],
  ['45-1440-see', 'class45', LAPTOP, { steps: [press('See 6 pupils')] }],
  ['45-1440-learner', 'class45', LAPTOP, { steps: [press('Ẹ̀gbọ́n')], }],
  ['45-1280-learner', 'class45', [1280, 800], { steps: [press('Ẹ̀gbọ́n')], }],
  ['45-390-learner', 'class45', PHONE, { steps: [press('Ẹ̀gbọ́n')], }],
  ['45-1440-lesson', 'class45', LAPTOP, { steps: [press('Lesson 3, Who gets more bread?. Open')] }],
  ['45-390-lesson', 'class45', PHONE, { steps: [press('Results for lesson 3')] }],
  ['45-1440-search', 'class45', LAPTOP, { steps: [`document.querySelector('input[role=combobox]').focus()`, type('ola')] }],
  ['45-1440-search-empty', 'class45', LAPTOP, { steps: [`document.querySelector('input[role=combobox]').focus()`] }],
  ['45-390-search', 'class45', PHONE, { steps: [press('Search'), type('fra')] }],
  ['45-390-menu', 'class45', PHONE, { steps: [press('Menu')] }],
  ['45-1440-account', 'class45', LAPTOP, { steps: [press('Account')] }],
  ['45-1440-bell', 'class45', LAPTOP, { steps: [press('Notifications')] }],
  ['45-1440-sabibot', 'class45', LAPTOP, { steps: [press('SabiBot')], settle: 6000 }],
  ['13-1440', 'nlp13', LAPTOP, { full: true }], ['13-1280', 'nlp13', [1280, 800]], ['13-390', 'nlp13', PHONE], ['13-360', 'nlp13', [360, 740], { full: true }],
  ['1-1440', 'one', LAPTOP], ['1-390', 'one', PHONE],
  ['400-1440', 'big400', LAPTOP, { full: true }], ['400-1280', 'big400', [1280, 800]], ['400-390', 'big400', PHONE, { full: true }],
  ['55-lessons-1440', 'long55', LAPTOP, { full: true }], ['55-lessons-1024', 'long55', [1024, 768]], ['55-lessons-390', 'long55', PHONE],
  ['55-lessons-390-later', 'long55', PHONE, { steps: [press('Later lessons')] }],
  ['one-of-400-1440', 'alone', LAPTOP, { steps: [press('Lesson 5, ')] }], ['one-of-400-390', 'alone', PHONE, { steps: [press('Lesson 5, ')] }],
  ['nobody-there-1440', 'alone', LAPTOP, { steps: [press('Lesson 6, ')] }], ['nobody-there-390', 'alone', PHONE, { steps: [press('Lesson 6, ')] }],
  ['0-1440', 'empty', LAPTOP, { full: true }], ['0-390', 'empty', PHONE],
  ['draft-1440', 'draft', LAPTOP], ['draft-390', 'draft', PHONE], ['blank-1440', 'blank', LAPTOP], ['none-1440', 'none', LAPTOP], ['none-390', 'none', PHONE],
  ['finished-1440', 'finished', LAPTOP], ['questions-1440', 'questions', LAPTOP], ['questions-390', 'questions', PHONE],
  ['failing-1440', 'failing', LAPTOP], ['slow-1440', 'slow', LAPTOP, { settle: 1500 }], ['dean-account-1440', 'dean', LAPTOP, { steps: [press('Account')] }],
  ['courses-1440', 'class45', LAPTOP, { path: '/instructor/courses' }], ['courses-768', 'class45', [768, 1024], { path: '/instructor/courses' }], ['courses-390', 'class45', PHONE, { path: '/instructor/courses' }],
  ['questions-page-some-1440', 'questions', LAPTOP, { path: '/instructor/questions' }], ['questions-page-some-390', 'questions', PHONE, { path: '/instructor/questions' }],
  ['questions-page-none-1440', 'empty', LAPTOP, { path: '/instructor/questions' }], ['questions-page-none-390', 'empty', PHONE, { path: '/instructor/questions' }],
  ['questions-page-many-1440', 'inbox', LAPTOP, { path: '/instructor/questions', full: true }], ['questions-page-many-390', 'inbox', PHONE, { path: '/instructor/questions' }], ['questions-page-many-768', 'inbox', [768, 1024], { path: '/instructor/questions' }],
  ['questions-page-too-late-1440', 'overtaken', LAPTOP, { path: '/instructor/questions', steps: [`fetch('${DB}/rest/v1/lesson_questions?id=eq.' + document.querySelector('textarea').id.slice(6), { method: 'PATCH', body: JSON.stringify({ answer: 'Yes. Seven slices of a loaf cut in six is one loaf and one slice more.', answered_at: 'now' }) })`, `document.querySelector('textarea').focus()`, type('Yes, it can.'), press('Send answer')], settle: 3000 }],
  ['questions-page-sent-1440', 'sending', LAPTOP, { path: '/instructor/questions', steps: [`document.querySelector('textarea').focus()`, type('Yes. A half is one of two equal pieces, and a third is one of three.'), press('Send answer')], settle: 3000 }],
  ['questions-page-answered-1440', 'inbox', LAPTOP, { path: '/instructor/questions', steps: [press('Answered')] }],
  ['suspended-1440', 'suspended', LAPTOP], ['unpublished-1440', 'unpublished', LAPTOP], ['gaps-1440', 'gaps', LAPTOP], ['programme-1440-learner', 'programme', LAPTOP, { steps: [press('Ọlámidé')] }],
  ['builder-unchanged-1440', 'class45', LAPTOP, { path: '/instructor/courses/create' }],
]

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
