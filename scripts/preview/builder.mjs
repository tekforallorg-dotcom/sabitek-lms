/**
 * The course builder in a real browser, with made-up people: two tabs on one
 * lesson, a save whose answer is lost, a new lesson sent twice, the order
 * changed with the keyboard, and from a quiz without questions to a published
 * course.
 *
 *   node scripts/preview/fake-supabase.mjs & node scripts/preview/dev.mjs &
 *   node scripts/preview/builder.mjs            (start the database again before a second run)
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

const profile = mkdtempSync(join(tmpdir(), 'builder-'))
const port = 9500 + Math.floor(Math.random() * 90)
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', 'about:blank'], { stdio: 'ignore' })

let failed = 0
const check = (ok, what, more = '') => {
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${what}${ok ? '' : `   ${more}`}`)
  if (!ok) failed++
}

/** One tab. */
async function tab(person, path) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve) => socket.addEventListener('open', resolve))
  let n = 0
  const waiting = new Map()
  const t = { lose: null }
  const send = (method, params = {}) => new Promise((resolve) => { waiting.set(++n, resolve); socket.send(JSON.stringify({ id: n, method, params })) })
  socket.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data)
    if (m.id) { waiting.get(m.id)?.(m.result ?? {}); waiting.delete(m.id) }
    if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true })
    if (m.method === 'Fetch.requestPaused') {
      // The database has answered, and the answer never arrives.
      const { request, requestId } = m.params
      if (t.lose?.(request)) { t.lose = null; send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' }) } else send('Fetch.continueRequest', { requestId })
    }
  })
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Fetch.enable', { patterns: [{ urlPattern: `${DB}/rest/*`, requestStage: 'Response' }] })
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false })
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const expires = Math.floor(Date.now() / 1000) + 36000
  const token = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: person.id, exp: expires, aud: 'authenticated', role: 'authenticated' })}.${part('made-up')}`
  const session = { access_token: token, refresh_token: 'made-up', token_type: 'bearer', expires_in: 36000, expires_at: expires, user: { id: person.id, email: person.email, aud: 'authenticated', app_metadata: {}, user_metadata: {} } }
  await send('Network.setCookie', { name: 'sb-127-auth-token', value: `base64-${part(session)}`, url: APP })

  const run = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? 'failed')
    return result?.value
  }
  const until = async (expression, ms = 30000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await run(expression).catch(() => false)) return true
    return false
  }
  Object.assign(t, {
    send, run, until,
    go: (to) => send('Page.navigate', { url: APP + to }),
    front: () => send('Page.bringToFront'),
    says: (words, ms) => until(`document.body.innerText.replace(/\\s+/g, ' ').includes(${JSON.stringify(words)})`, ms),
    press: async (label) => {
      const found = `[...document.querySelectorAll('button, a, summary')].find((el) => el.offsetParent && (el.textContent.trim().startsWith(${JSON.stringify(label)}) || (el.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(label)})))`
      if (!(await until(`!!${found}`))) throw new Error(`No control: ${label}`)
      await run(`${found}.click()`)
      await sleep(300)
    },
    fill: (selector, text) => run(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); i.focus(); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })) })()`),
    key: async (key, code = key, windowsVirtualKeyCode = { Enter: 13, Tab: 9 }[key]) => {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text: key === 'Enter' ? '\r' : undefined })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode })
      await sleep(300)
    },
    /** At the end of the lesson's text. */
    write: async (text) => {
      await until(`!!document.querySelector('.ProseMirror')`)
      await run(`(() => { const e = document.querySelector('.ProseMirror'); e.focus(); const s = getSelection(); s.selectAllChildren(e); s.collapseToEnd() })()`)
      await sleep(200)
      await send('Input.insertText', { text })
      await sleep(300)
    },
    text: () => run(`document.querySelector('.ProseMirror')?.innerText ?? ''`),
  })
  await t.go(path)
  return t
}

try {
  for (let i = 0; i < 60; i++) { if (await fetch(`http://127.0.0.1:${port}/json`).then(() => true, () => false)) break; await sleep(500) }
  const people = await (await fetch(`${DB}/preview/people`)).json()
  const PATH = '/instructor/courses/using-data-builder'
  const [course] = await read('courses?slug=eq.using-data-builder')
  const lessons = () => read(`lessons?course_id=eq.${course.id}&order=lesson_order`)
  const [first] = await lessons()
  const stored = async () => (await read(`lessons?id=eq.${first.id}`))[0]

  // ── The same lesson in two tabs ────────────────────────────────────
  const a = await tab(people.builder, PATH)
  await a.press('1Understanding data')
  await a.write(' Written in tab A.')
  check(await a.says('Draft saved on this device, not in the course yet.'), 'a draft says it is a draft, and where it is')
  const b = await tab(people.builder, PATH)
  await b.front()
  await b.press('1Understanding data')
  check(!(await b.says('It is not in the course.', 2000)), 'the other tab is not handed a draft that is still being written')
  await b.write(' Written in tab B.')
  await b.press('Save lesson')
  check(await b.says('Saved.'), 'the first save is saved')
  await a.front()
  await a.press('Save lesson')
  check(await a.says('This lesson was changed somewhere else'), 'the late save is stopped')
  check((await stored()).content.includes('tab B') && !(await stored()).content.includes('tab A'), 'the course still has the first version')
  check((await a.text()).includes('tab A'), 'the late version is still on the screen')
  await a.press('See the other version')
  check(await a.says('Written in tab B.'), 'the other version can be read beside it')
  await a.press('Save mine instead')
  check(await a.says('Saved.'), 'the late version is saved on purpose')
  check((await stored()).content.includes('tab A'), 'the course has the late version now')
  check(await a.says('Another version of this lesson'), 'the version that was replaced is kept')
  await a.send('Page.reload')
  await a.press('1Understanding data')
  check(await a.says('Another version of this lesson'), 'and is still there after a reload')
  check(!(await a.says('It is not in the course.', 1500)), 'a saved text is not offered as a draft')
  await a.press('Bring it back')
  check((await a.text()).includes('tab B'), 'it can be brought back')
  await a.press('Save lesson')
  check(await a.says('Saved.'), 'and saved')
  check((await stored()).content.includes('tab B'), 'the course has the other version again')
  check(await a.says('Another version of this lesson'), 'and this time the late one is kept')

  await a.press('Add a lesson')
  await a.until(`!!document.querySelector('.ProseMirror')`)
  await a.press('2Asking a good question')
  check(await a.until(`document.querySelector('.ProseMirror')?.innerText.includes('What is data?')`, 5000), 'every lesson opens with its own text')
  await a.press('1Understanding data')
  await a.until(`!!document.querySelector('.ProseMirror')`)

  // ── The line drops ─────────────────────────────────────────────────
  await a.write(' Sent, and no answer.')
  a.lose = (request) => request.method === 'PATCH' && request.url.includes('/lessons?')
  await a.press('Save lesson')
  check(await a.says('Not saved. What you typed is still here'), 'a lost answer is not called saved')
  await a.write(' Written after that.')
  await a.press('Save lesson')
  check(await a.says('Saved.'), 'a second try is saved, and is no conflict with the first')
  check((await stored()).content.includes('Written after that.'), 'with what was written in between')

  // Sent, and then undone before anybody knows whether it arrived.
  const asBefore = await a.text()
  await a.press('3Writing it down')
  await a.press('1Understanding data')
  await a.until(`!!document.querySelector('.ProseMirror')`)
  await a.write(' Taken back.')
  a.lose = (request) => request.method === 'PATCH' && request.url.includes('/lessons?')
  await a.press('Save lesson')
  await a.says('Not saved. What you typed is still here')
  await a.press('Undo')
  check((await a.text()) === asBefore, 'undone, it reads as before')
  await sleep(1000)
  check((await a.run(`Object.keys(localStorage).filter((key) => key.includes('lesson-${first.id}')).length`)) > 0, 'and it stays on the device: what was sent may have arrived')
  await a.send('Page.reload')
  await sleep(2500)
  await a.press('1Understanding data')
  check((await a.text()).includes('Taken back.'), 'it had arrived')
  check(await a.says('A draft from today'), 'and the text as it was put back is offered')
  await a.press('Bring it back')
  await a.press('Save lesson')
  check(await a.says('Saved.'), 'and saved')
  check(!(await stored()).content.includes('Taken back.'), 'as it was put back')

  const before = (await lessons()).length
  await a.press('Add a lesson')
  await a.fill('[data-field=title]', 'Counting twice')
  await a.write('A new lesson.')
  a.lose = (request) => request.method === 'POST' && request.url.includes('/lessons')
  await a.press('Save lesson')
  check(await a.says('Not saved. What you typed is still here'), 'a new lesson whose answer is lost is not called saved')
  await a.press('Save lesson')
  check(await a.says('Saved.'), 'the second try is saved')
  check((await lessons()).length === before + 1, 'and there is one new lesson, not two', `${(await lessons()).length} instead of ${before + 1}`)

  // ── Leaving with something unsaved ─────────────────────────────────
  await a.fill('[data-field=title]', 'Counting once')
  await a.press('2Asking a good question')
  check(await a.says('Save “Counting once” first?'), 'another lesson does not open over unsaved work')
  await a.press('Keep editing')
  await a.run(`[...document.querySelectorAll('header a')].find((one) => one.textContent.includes('Questions')).click()`)
  check(await a.says('Save “Counting once” first?'), 'nor does a link in the menu')
  await a.press('Save and go on')
  check(await a.until(`location.pathname === '/instructor/questions'`), 'it goes on once it is saved')
  check((await lessons()).some((one) => one.title === 'Counting once'), 'and it is saved')

  // ── Leaving without a word ─────────────────────────────────────────
  await a.go('/instructor')
  await a.says('Using data at work')
  await a.press('Using data at work')
  await a.until(`location.pathname === '${PATH}'`)
  await a.press('2Asking a good question')
  await a.fill('[data-field=title]', 'Asking a better question')
  await a.write(' Left with Back.')
  await a.run('history.back()')
  check(await a.until(`location.pathname === '/instructor'`), 'Back simply works')
  await a.run('history.forward()')
  check(await a.says('Draft on this device'), 'the outline says where the draft is')
  await a.press('2Asking a good question')
  check(await a.says('A draft from today'), 'and it is offered')
  await a.press('Bring it back')
  check((await a.text()).includes('Left with Back.') && (await a.run(`document.querySelector('[data-field=title]').value`)) === 'Asking a better question', 'whole: its text and its title')
  await a.run(`window.__tab = 1`)
  await b.front()
  await b.send('Page.reload')
  await sleep(2500)
  await b.press('2Asking a good question')
  check(await b.says('A draft from today'), 'another tab finds the draft that was left, and not the one on the page')
  await a.front()
  await a.press('Save lesson')
  check(await a.says('Saved.'), 'it is saved')
  check(!(await a.says('A draft from today', 1500)), 'and then it is not offered any more')

  // ── The order, with the keyboard ───────────────────────────────────
  await a.go(PATH)
  await a.press('Change order')
  const focused = () => a.run(`document.activeElement?.getAttribute('aria-label')`)
  await a.run(`[...document.querySelectorAll('button')].find((one) => one.textContent === 'Done').focus()`)
  for (let i = 0; i < 12 && (await focused()) !== 'Move “Understanding data” down'; i++) await a.key('Tab')
  check((await focused()) === 'Move “Understanding data” down', 'the buttons are reached with Tab')
  await a.key('Enter')
  check(await a.says('“Understanding data” is now lesson 2 of'), 'the move is said')
  check((await focused()) === 'Move “Understanding data” down', 'the keyboard stays on the lesson that moved')
  await a.key('Enter')
  check(await a.says('“Understanding data” is now lesson 3 of'), 'again')
  await a.key('Enter')
  check((await focused()) === 'Move “Understanding data” down', 'and once more, to the end of the module')
  const titles = (await lessons()).map((one) => one.title)
  check(titles.indexOf('Understanding data') === 3, 'the order is in the course', titles.join(', '))
  await a.press('Done')

  // ── An empty lesson ────────────────────────────────────────────────
  await a.press('Add a lesson')
  await a.fill('[data-field=title]', 'Nothing here')
  await a.press('Save lesson')
  await a.says('Saved.')
  await a.press('Overview')
  check(await a.says('“Nothing here” is empty.'), 'an empty lesson is named as what is missing')
  await a.press('Write it')
  await a.write('Now there is.')
  await a.press('Save lesson')
  await a.says('Saved.')
  await a.press('Overview')

  // ── The quiz at the end of a module stays there ────────────────────
  await a.run(`[...document.querySelectorAll('nav[aria-label="Course outline"] li button')].find((one) => one.textContent.includes('Looking at what you have: quiz')).click()`)
  await a.says('You’re editing “Looking at what you have: quiz”.')
  check(!(await a.run(`!!document.querySelector('main select')`)), 'a quiz at the end of a module has no choice of module')
  await a.press('Overview')

  // ── From what is missing to published ──────────────────────────────
  await a.press('Add questions')
  check(await a.until(`location.pathname.endsWith('/quiz')`), 'what is missing is one press away')
  await a.until(`!!document.querySelector('[data-field=q0]')`)
  await a.press('Save quiz')
  check(await a.until(`document.activeElement?.dataset.field === 'q0'`), 'an empty question is where the keyboard goes')
  const c = await tab(people.builder, await a.run('location.pathname'))
  await c.until(`!!document.querySelector('[data-field=q0]')`)
  await c.fill('[data-field=q0]', 'From the other tab')
  for (const i of [0, 1, 2, 3]) await c.fill(`[data-field=q0-o${i}]`, `Choice ${i}`)
  await c.run(`document.querySelector('[data-field=q0-r0]').click()`)
  await a.front()
  await a.fill('[data-field=q0]', 'What comes first?')
  for (const [i, text] of ['The chart', 'The question', 'The report', 'The meeting'].entries()) await a.fill(`[data-field=q0-o${i}]`, text)
  await a.press('Save quiz')
  check(await a.says('choose the right answer'), 'the right answer has to be chosen')
  await a.run(`document.querySelector('[data-field=q0-r1]').click()`)
  await a.press('Save quiz')
  check(await a.says('Saved.'), 'the quiz is saved')
  await c.front()
  await c.press('Save quiz')
  check(await c.says('This quiz was changed somewhere else'), 'a first quiz from another tab does not make a second one', (await c.run('document.body.innerText')).slice(0, 1500))
  await c.press('Use the other version')
  check(await c.says('A draft from today'), 'and both are there')
  check((await read(`quizzes?lesson_id=eq.${(await c.run('location.pathname')).split('/')[3]}`)).length === 1, 'one quiz in the course')
  await a.front()
  await a.press('Back to Using data')
  check(await a.says('Your course is ready for learners.'), 'the course says it is ready')
  await a.press('Publish course')
  await a.says('Publish “Using data at work”?')
  await a.run(`[...document.querySelectorAll('dialog button')].find((one) => one.textContent === 'Publish').click()`)
  check(await a.says('Your course is published.'), 'and is published')
  check((await read('courses?slug=eq.using-data-builder'))[0].status === 'published', 'in the database too')
  await a.press('1')
  check(await a.says('Save changes'), 'a published course saves changes')
} catch (error) {
  console.log(`STOPPED ${error.message}`)
  failed++
} finally {
  chrome.kill()
  await sleep(1000)
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* Windows may still hold a file */ }
}
console.log(failed ? `\n${failed} wrong` : '\nAll well')
process.exitCode = failed ? 1 : 0
