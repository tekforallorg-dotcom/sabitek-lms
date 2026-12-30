/**
 * A stand-in for Supabase, for looking at the instructor pages with made-up
 * people: no packages, in memory, on this machine only. It answers the sign-in
 * check and the subset of the REST query language the pages use, with the same
 * 1,000-row limit as the real one.
 *
 *   node scripts/preview/fake-supabase.mjs            (port 54399)
 *   node scripts/preview/dev.mjs                      (the app, pointed at it)
 *
 * The app then runs for real: middleware, guards, API routes and pages. The
 * production database is never contacted, because the app is given this
 * address instead of the real one. Nothing in app/ knows this exists.
 */
import { createServer } from 'node:http'
import { buildWorld } from './fixtures.mjs'
import { answer } from './postgrest.mjs'

const PORT = Number(process.env.PREVIEW_DB_PORT || 54399)
const { db, people } = buildWorld()
const halfway = `course_id=eq.${db.courses.find((course) => course.instructor_id === people.halfway.id).id}`

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

createServer(async (request, response) => {
  const url = new URL(request.url, `http://127.0.0.1:${PORT}`)
  const send = ({ status, body, headers = {} }) => {
    response.writeHead(status, {
      'Content-Type': 'application/json', 'Access-Control-Allow-Origin': request.headers.origin ?? '*',
      'Access-Control-Allow-Headers': request.headers['access-control-request-headers'] ?? '*',
      'Access-Control-Allow-Methods': '*', 'Access-Control-Expose-Headers': '*', ...headers,
    })
    response.end(body === undefined || request.method === 'HEAD' ? undefined : JSON.stringify(body))
  }
  if (request.method === 'OPTIONS') return send({ status: 204 })
  if (url.pathname === '/preview/people') return send({ status: 200, body: people })

  // "failing" and "slow" are instructors whose course cannot be read, or not quickly.
  const reads = (person) => url.pathname.endsWith('/courses') && url.search.includes(person.id)
  if (reads(people.failing)) return send({ status: 500, body: { message: 'made-up failure' } })
  if (reads(people.slow)) await wait(6000)
  // "halfway": the courses can be read, and the learners of the first one cannot.
  if (url.pathname.endsWith('/user_progress') && url.search.includes(halfway)) return send({ status: 500, body: { message: 'made-up failure' } })

  let text = ''
  for await (const chunk of request) text += chunk
  try {
    send(answer(db, { method: request.method, url, headers: request.headers, body: text ? JSON.parse(text) : undefined }))
  } catch (error) {
    // Something the real one would not understand either.
    console.error(error.message)
    send({ status: 400, body: { message: error.message } })
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Made-up Supabase on http://127.0.0.1:${PORT}. Instructors: ${Object.keys(people).join(', ')}`)
})
