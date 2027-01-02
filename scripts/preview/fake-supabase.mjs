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

let readOnce = false
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function sessionOf({ id, email }, method = 'password') {
  const expires_at = Math.floor(Date.now() / 1000) + 36000
  const access_token = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: id, exp: expires_at, aud: 'authenticated', role: 'authenticated', amr: [{ method, timestamp: Math.floor(Date.now() / 1000) }] })}.${part('made-up')}`
  return { access_token, refresh_token: 'made-up', token_type: 'bearer', expires_in: 36000, expires_at, user: { id, email, aud: 'authenticated', app_metadata: {}, user_metadata: {} } }
}

// A certificate to look at, and a class to be invited to, for "classmate".
const ours = db.courses.find((course) => course.title === 'Our own biology')
db.certificates.push({
  id: '00000021-0000-4000-8000-000000000001', user_id: people.classmate.id, course_id: ours.id, kind: 'course', program_id: null,
  certificate_number: 'SABITEK-OOB-1790000000000', grade_percentage: 84, issued_at: '2026-12-11T09:00:00Z', revoked_at: null,
  instructor_name: 'Writer Ade', verify_token: '7f3c9a1e-5b2d-4f60-a8c1-e9d3b7f2a4c6',
}, {
  // "lateQuiz" has one, and a quiz was added to the course since.
  id: '00000021-0000-4000-8000-000000000002', user_id: people.lateQuiz.id, course_id: db.courses.find((course) => course.title === 'Working with language AI').id, kind: 'course', program_id: null,
  certificate_number: 'SABITEK-AFB-1790000000001', grade_percentage: 84, issued_at: '2026-12-12T09:00:00Z', revoked_at: null,
  instructor_name: 'Ọlámidé Adéyẹmí', verify_token: '7f3c9a1e-5b2d-4f60-a8c1-e9d3b7f2a4c7',
})
db.cohort_invites = [{
  id: '00000022-0000-4000-8000-000000000001', token: 'made-up-class-invite', cohort_id: '00000014-0000-4000-8000-000000000002', type: 'LINK',
  status: 'ACTIVE', expires_at: null, max_uses: null, use_count: 0, created_at: '2026-12-01T09:00:00Z',
}]
// For "boss": a school that asks for a workspace, one that is ready, and one whose setup stopped halfway.
const applied = (n, organisation_name, more) => ({
  id: `00000023-0000-4000-8000-00000000000${n}`, organisation_name, full_name: 'Ngozi Head', email: `head${n}@preview.test`, org_type: 'school', role_title: 'Principal',
  country: 'Nigeria', learner_count: '200', description: 'Computer lessons for JSS 1.', status: 'approved', institution_id: null, created_at: `2026-12-1${n}T09:00:00Z`, ...more,
})
db.institution_applications = [
  applied(1, 'Valley College', { status: 'pending' }),
  applied(2, 'Hilltop School', { institution_id: db.institution_members.find((m) => m.role === 'institution_admin' && m.status === 'active').institution_id }),
  applied(3, 'Riverside School'),
]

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

  // "bossonce": only the browser sends an origin, and only its first read is answered.
  if (url.pathname.endsWith('/users') && request.headers.origin && url.search.includes(people.bossonce.id)) {
    if (readOnce) return send({ status: 500, body: { message: 'made-up failure' } })
    readOnce = true
  }

  let text = ''
  for await (const chunk of request) text += chunk
  // A password email's link: /auth/confirm?type=recovery&token_hash=classmate
  if (url.pathname === '/auth/v1/verify') {
    const user = people[JSON.parse(text).token_hash]
    return user ? send({ status: 200, body: sessionOf(user, 'otp') }) : send({ status: 403, body: { code: 403, error_code: 'otp_expired', msg: 'Made-up: used or too old' } })
  }
  if (url.pathname.startsWith('/auth/v1/admin/users/')) return send({ status: 200, body: { id: url.pathname.split('/').pop() } })
  // The sign-in form: a made-up address signs in with anything typed as the password.
  if (url.pathname === '/auth/v1/logout') return send({ status: 204 })
  if (url.pathname === '/auth/v1/token') {
    const user = Object.values(people).find((person) => person.email === JSON.parse(text).email)
    return user ? send({ status: 200, body: sessionOf(user) }) : send({ status: 400, body: { code: 'invalid_credentials', message: 'Invalid login credentials' } })
  }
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
