import { NextRequest } from 'next/server'
import { z } from 'zod'
import { changeSchema } from '@/adaptive/ai/gate'
import { hear, told } from '@/adaptive/ai/ladder'
import { instructionsFor, versionOf } from '@/adaptive/ai/prompt.server'
import { blockCalled } from '@/adaptive/blocks/catalogue'
import { factsOf } from '@/adaptive/blocks/facts.server'
import { allowedBlocks } from '@/adaptive/engine/compose'
import { LONGEST_WISH } from '@/adaptive/engine/understand'
import type { Changed, Home } from '@/adaptive/home'
import { contextOf, homeOf, pageOf, viewerOf, visitOf, type Device } from '@/adaptive/home.server'
import { say } from '@/adaptive/packs/words'
import { aiMayHelp } from '@/adaptive/switch.server'
import { choose, preferenceSchema, put, shelf } from '@/adaptive/store.server'
import { generateText } from '@/lib/ai'
import { requireActiveUser } from '@/lib/api-auth'
import { ApiErrors, apiSuccess, tooManyRequests } from '@/lib/api-response'
import { rateLimit, RATE_LIMIT_STANDARD } from '@/lib/rate-limit'

const deviceOf = (request: NextRequest): Device => ({
  device: request.nextUrl.searchParams.get('device') === 'phone' ? 'phone' : 'computer',
  slow: request.nextUrl.searchParams.get('slow') === '1',
})

/** GET: the home page of whoever is signed in, put together for them; or word that theirs is the old one. */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireActiveUser(request)
    if ('error' in auth) return auth.error
    const visit = await visitOf(auth.userId)
    return apiSuccess<Home>(visit ? await homeOf(visit, deviceOf(request)) : { look: 'old' })
  } catch (error) {
    console.error('Home GET error:', error)
    return ApiErrors.internal()
  }
}

/** One of: changes picked from the list, a sentence, or what was there before. Never whose page: that is known. */
const bodySchema = z.union([
  z.object({ changes: z.array(changeSchema).min(1).max(8) }).strict(),
  z.object({ wish: z.string().trim().min(1).max(LONGEST_WISH) }).strict(),
  z.object({ undo: preferenceSchema.nullable() }).strict(),
])

/** POST: change their own page. Answers with the page as it is now, and how to undo it. */
export async function POST(request: NextRequest) {
  try {
    const auth = await requireActiveUser(request)
    if ('error' in auth) return auth.error
    const limit = rateLimit(`page:${auth.userId}`, RATE_LIMIT_STANDARD)
    if (!limit.success) return tooManyRequests(limit.limit, limit.resetAt)
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return ApiErrors.badRequest('That change is not one we know')
    const visit = await visitOf(auth.userId)
    if (!visit) return ApiErrors.notFound('This page cannot be changed')

    const { userId, words } = visit
    const device = deviceOf(request)
    const facts = factsOf(viewerOf(visit))
    const answer = async (said: string, before: Extract<Changed, { understood: true }>['before']) =>
      apiSuccess<Changed>({ understood: true, told: said, before, home: await homeOf(visit, device, facts) })

    if ('undo' in parsed.data) {
      await put(pageOf(visit), parsed.data.undo ?? { v: 1, changes: [] })
      return answer('Undone.', null)
    }

    const context = await contextOf(visit, device, facts)
    let changes
    if ('wish' in parsed.data) {
      const instructions = instructionsFor(context)
      const heard = await hear(parsed.data.wish, context, words, {
        shelf,
        instructions,
        version: versionOf(instructions),
        ask: !(await aiMayHelp()) ? null : async (system, wish) =>
          (await generateText({ provider: 'deepseek', attempts: 1, system, prompt: `wish: ${wish}`, maxTokens: 160, temperature: 0, json: true, userId, feature: 'page_wish', role: 'instructor' })).text,
      })
      if (heard.changes.length === 0) return apiSuccess<Changed>({ understood: false, why: heard.why ?? 'unclear' })
      changes = heard.changes
    } else {
      const theirs = new Set(allowedBlocks(context).map(({ id }) => id))
      changes = parsed.data.changes
      if (changes.some((change) => 'block' in change && !theirs.has(change.block))) return ApiErrors.badRequest('That change is not one we know')
    }
    const { before } = await choose(pageOf(visit), changes)
    return answer(told(changes, (id) => say(blockCalled(id)!.title, words)), before)
  } catch (error) {
    console.error('Home POST error:', error)
    return ApiErrors.internal('Your page could not be changed just now. Please try again.')
  }
}
