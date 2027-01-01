/**
 * Every kind of person opens every area, and has to arrive somewhere and stay
 * there. Two parts of the site that disagree about where somebody belongs send
 * them back and forth for ever, and no picture of a page shows that.
 *
 *   node scripts/preview/fake-supabase.mjs & node scripts/preview/dev.mjs start &
 *   node scripts/preview/walk.mjs [part of a person's name]
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [only = ''] = process.argv.slice(2)
const APP = `http://127.0.0.1:${process.env.PREVIEW_PORT || 3199}`
const DB = `http://127.0.0.1:${process.env.PREVIEW_DB_PORT || 54399}`
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

/** person, the page they open, where they have to end up */
const WALKS = [
  ['class45', '/instructor', '/instructor'], ['class45', '/dashboard', '/instructor'], ['class45', '/admin', '/instructor'],
  ['dean', '/instructor', '/instructor'], ['dean', '/institution/dashboard', '/institution/dashboard'], ['dean', '/dashboard', '/institution/dashboard'],
  ['head', '/institution/dashboard', '/institution/dashboard'], ['head', '/instructor', '/institution/dashboard'],
  ['pupil', '/dashboard', '/dashboard'], ['pupil', '/instructor', '/dashboard'], ['pupil', '/admin', '/dashboard'],
  ['boss', '/admin', '/admin'], ['boss', '/dashboard', '/admin'], ['boss', '/instructor', '/instructor'],
  ['bosssuspended', '/admin', '/auth/login'], ['bosssuspended', '/dashboard', '/auth/login'], ['bosssuspended', '/instructor', '/auth/login'],
  ['bossteacher', '/admin', '/auth/login'],
  ['bossonce', '/admin', '/admin'],
  // One school's people: each to their own work, and turned away from the rest.
  ['principal', '/dashboard', '/institution/dashboard'], ['principal', '/institution/settings', '/institution/settings'],
  ['manager', '/institution/settings', '/institution/dashboard'], ['manager', '/institution/courses', '/institution/courses'],
  ['facilitator', '/dashboard', '/institution/cohorts'], ['facilitator', '/institution/dashboard', '/institution/cohorts'], ['facilitator', '/institution/cohorts/create', '/institution/cohorts'],
  ['facilitator', '/institution/cohorts/00000014-0000-4000-8000-000000000002', '/institution/cohorts/00000014-0000-4000-8000-000000000002'],
  ['viewer', '/institution/cohorts', '/institution/reports'], ['viewer', '/dashboard', '/institution/reports'],
  ['writer', '/institution/cohorts', '/instructor'], ['writer', '/instructor/courses/create', '/instructor/courses/create'],
  ['organiser', '/dashboard', '/institution/dashboard'], ['organiser', '/institution/team', '/institution/team'], ['coordinator', '/institution/team', '/institution/team'],
  ['runner', '/institution/dashboard', '/institution/cohorts'], ['runner', '/institution/team', '/institution/cohorts'], ['viewer', '/institution/team', '/institution/reports'],
  // Where the new pages are off, the team page is as if it were not there.
  ['principal', '/institution/team', '/institution/dashboard'],
  ['gonestaff', '/institution/cohorts', '/auth/login'], ['newsolo', '/courses', '/courses'], ['classmate', '/courses', '/courses'],
]
/** Once there, watched this long: going round in circles starts after arriving. */
const STAYS_FOR = 6000
const GIVE_UP = 25_000

/** In one tab, through the sign-in form: each person in turn, signing out between them. */
const TURNS = [
  [['head', '/institution/dashboard'], ['class45', '/instructor'], ['head', '/institution/dashboard']],
  [['pupil', '/dashboard'], ['class45', '/instructor'], ['dean', '/institution/dashboard']],
  [['dean', '/institution/dashboard'], ['class45', '/instructor'], ['questions', '/instructor']],
  [['class45', '/instructor'], ['boss', '/admin'], ['class45', '/instructor']],
  [['bosslater', '/admin']],
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const profile = mkdtempSync(join(tmpdir(), 'area-walks-'))
const port = 9000 + Math.floor(Math.random() * 390)
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', 'about:blank'], { stdio: 'ignore' })
const problems = []

/** A window of its own for each walk, with its own cookies: they run side by side. */
async function walk(people, browser, [who, from, to]) {
  const { browserContextId } = await browser('Target.createBrowserContext')
  const { targetId } = await browser('Target.createTarget', { url: 'about:blank', browserContextId })
  const page = await talkTo(`ws://127.0.0.1:${port}/devtools/page/${targetId}`)
  const { id: sub, email } = people[who]
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const expires = Math.floor(Date.now() / 1000) + 36000
  const token = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub, exp: expires, aud: 'authenticated', role: 'authenticated' })}.${part('made-up')}`
  const session = { access_token: token, refresh_token: 'made-up', token_type: 'bearer', expires_in: 36000, expires_at: expires, user: { id: sub, email, aud: 'authenticated', app_metadata: {}, user_metadata: {} } }
  await page('Network.setCookie', { name: 'sb-127-auth-token', value: `base64-${part(session)}`, url: APP })
  await page('Page.navigate', { url: APP + from })
  const trail = []
  let last = {}
  const began = Date.now()
  let there = 0
  for (; Date.now() - began < GIVE_UP && !(there && Date.now() - there > STAYS_FOR); await sleep(60)) {
    const { result } = await page('Runtime.evaluate', {
      expression: `({ path: location.pathname, waiting: document.querySelector('.sabi-loader-head')?.closest('[class]')?.parentElement?.parentElement?.innerText?.trim().slice(0, 60) ?? (document.querySelector('.sabi-loader-head') ? 'loader' : null), text: (document.querySelector('main') ?? document.body)?.innerText.replace(/\\s+/g, ' ').slice(0, 90) })`,
      returnByValue: true,
    }).catch(() => ({}))
    if (!result?.value) continue
    last = result.value
    if (last.path !== to || last.waiting) there = 0
    else there ||= Date.now()
    if (last.path !== 'blank' && trail.at(-1) !== last.path) trail.push(last.path)
  }
  const wrong = last.path !== to ? `ends at ${last.path}, not ${to}` : last.waiting ? `still loading: ${last.waiting}` : trail.length > 3 ? 'goes back and forth' : null
  console.log(`${wrong ? 'WRONG' : 'ok   '} ${who} ${from}: ${there ? `${((there - began) / 1000).toFixed(1)}s ` : ''}${trail.slice(0, 12).join(' > ')}${wrong ? `   [${wrong}]` : ''}   "${last.text}"`)
  if (wrong) problems.push(`${who} ${from}: ${wrong}`)
  await browser('Target.disposeBrowserContext', { browserContextId })
}

const SIGN_IN = (email) => `(async () => {
  const fill = (name, value) => { const i = document.querySelector('input[name=' + name + ']'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, value); i.dispatchEvent(new Event('input', { bubbles: true })) }
  fill('email', '${email}'); fill('password', 'made-up'); document.querySelector('button[type=submit]').click() })()`

async function takeTurns(people, browser, turns) {
  const { browserContextId } = await browser('Target.createBrowserContext')
  const { targetId } = await browser('Target.createTarget', { url: `${APP}/auth/login`, browserContextId })
  const page = await talkTo(`ws://127.0.0.1:${port}/devtools/page/${targetId}`)
  await page('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  const run = async (expression) => (await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value
  const until = async (expression, ms = 9000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await run(expression)) return true; return false }
  const press = (text) => run(`(() => { const b = [...document.querySelectorAll('button, a')].find((el) => el.textContent.trim().startsWith('${text}')); b?.click(); return !!b })()`)
  for (const [n, [who, to]] of turns.entries()) {
    await until(`!!document.querySelector('input[name=email]')`)
    await sleep(2000)
    await run(SIGN_IN(people[who].email))
    const there = await until(`location.pathname === '${to}' && !!document.querySelector('h1') && !document.querySelector('.sabi-loader-head')`, 12000)
    const now = await run(`location.pathname + ' "' + document.body.innerText.replace(/\\s+/g, ' ').slice(0, 130) + '"'`)
    const name = `signs in ${turns.slice(0, n + 1).map(([person]) => person).join(', then ')}`
    console.log(`${there ? 'ok   ' : 'WRONG'} ${name}: ${now}`)
    if (!there) { problems.push(`${name}: ${now}`); break }
    await sleep(500)
    if (who === 'bosslater') {
      // Suspended while signed in, then back to the admin pages without loading the site again.
      await fetch(`${DB}/rest/v1/users?id=eq.${people[who].id}`, { method: 'PATCH', body: JSON.stringify({ status: 'suspended' }) })
      await run(`window.next.router.push('/courses')`)
      await until(`location.pathname === '/courses'`)
      await run(`window.next.router.push('/admin')`)
      // Where the site sends a closed account from any page, and not to a page of theirs first.
      await until(`location.pathname === '/auth/login' && !document.querySelector('.sabi-loader-head')`, 15000)
      const where = await run('location.pathname')
      console.log(`${where === '/auth/login' ? 'ok   ' : 'WRONG'} suspended while signed in: ${where}`)
      if (where !== '/auth/login') problems.push(`suspended while signed in: ${where}`)
      break
    }
    await run(`[...document.querySelectorAll('header button')].filter((b) => b.offsetParent).at(-1)?.click()`)
    await sleep(300)
    if (!(await press('Sign out'))) { problems.push(`${name}: no way to sign out`); break }
    await until(`location.pathname === '/' || location.pathname === '/auth/login'`)
    await sleep(1500)
    if (!(await press('Login'))) await run(`location.pathname === '/auth/login' || (location.href = '/auth/login')`)
  }
  await browser('Target.disposeBrowserContext', { browserContextId })
}

async function talkTo(address) {
  const socket = new WebSocket(address)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject) })
  let id = 0
  const waiting = new Map()
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    waiting.get(message.id)?.(message.result ?? {})
    waiting.delete(message.id)
  })
  return (method, params = {}) => new Promise((resolve) => { waiting.set(++id, resolve); socket.send(JSON.stringify({ id, method, params })) })
}

try {
  const people = await (await fetch(`${DB}/preview/people`)).json()
  let address
  for (let i = 0; i < 60 && !address; i++) {
    await sleep(500)
    address = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).then((v) => v.webSocketDebuggerUrl, () => null)
  }
  const browser = await talkTo(address)
  if ('turns'.includes(only)) await Promise.all(TURNS.map((turns) => takeTurns(people, browser, turns)))
  const walks = only === 'visits' ? WALKS : WALKS.filter(([who]) => who.includes(only))
  for (let i = 0; i < walks.length; i += 6) await Promise.all(walks.slice(i, i + 6).map((each) => walk(people, browser, each)))
} finally {
  chrome.kill()
  await sleep(1000)
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* Windows may still hold a file */ }
}
console.log(problems.length ? `\nProblems:\n${problems.join('\n')}` : '\nNo problems')
process.exitCode = problems.length ? 1 : 0
