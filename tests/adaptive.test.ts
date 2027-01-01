import { describe, expect, it, vi } from 'vitest'
import { blockCalled, blocksFor, CATALOGUE } from '@/adaptive/blocks/catalogue'
import type { Change, Context, Preference, Role, Screen } from '@/adaptive/contract/types'
import { allowedBlocks, compose, remember } from '@/adaptive/engine/compose'
import { plainWish, understand } from '@/adaptive/engine/understand'
import wishes from '@/adaptive/ai/evals/wishes.json'
import { STARTS } from '@/adaptive/packs/layouts'
import { MENUS } from '@/adaptive/packs/menus'
import { say, wordsOf } from '@/adaptive/packs/words'
import { onlyTheirs, readAnswer } from '@/adaptive/ai/gate'
import { hear, told, type Helpers } from '@/adaptive/ai/ladder'
import { instructionsFor, versionOf } from '@/adaptive/ai/prompt.server'
import { estimateCostUsd } from '@/lib/ai/models'
import { staffMay, staffMayOpen, STAFF_ROLES } from '@/lib/permissions'
import type { InstitutionVerticalType } from '@/lib/vertical-packs'

const SCREENS: Screen[] = ['home', 'report']
const ROLES: Role[] = ['learner', ...STAFF_ROLES, 'platform_admin']
const ORGANISATIONS: InstitutionVerticalType[] = ['school', 'ngo', 'government', 'training_center', 'company', 'other']
const at = (role: Role, more: Partial<Context> = {}): Context => ({ screen: 'home', role, organisation: 'training_center', stage: 'regular', device: 'computer', slow: false, ...more })
const ids = (context: Context, changes: Change[] = [], organisation: Change[] = []) =>
  compose(context, { v: 1, changes: organisation }, { v: 1, changes }).blocks.map((block) => block.id)

function* everyContext(): Generator<Context> {
  for (const screen of SCREENS) for (const role of ROLES) for (const organisation of ORGANISATIONS) for (const stage of ['empty', 'first_week', 'regular', 'busy'] as const)
    for (const device of ['phone', 'computer'] as const) for (const slow of [true, false]) yield { screen, role, organisation, stage, device, slow }
}
/** The same "random" numbers each run. */
function dice(seed: number) {
  return (sides: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % sides }
}

describe('a page, whoever it is for', () => {
  it('is always whole: one lead, only what they may have, nothing twice, no half alone, never too much', () => {
    const roll = dice(7)
    const everyId = [...CATALOGUE.map((block) => block.id), 'gone_since', '__proto__', '<script>']
    for (const context of everyContext()) {
      for (let round = 0; round < 6; round++) {
        const changes = Array.from({ length: round * 3 }, (): Change => {
          const block = everyId[roll(everyId.length)]
          return ([{ do: 'first', block }, { do: 'show', block }, { do: 'hide', block }, { do: 'text', to: 'large' }, { do: 'less' }, { do: 'reset' }] as Change[])[roll(6)]
        })
        const preference: Preference = { v: 1, changes }
        const plan = compose(context, round % 2 ? preference : null, preference)
        const allowed = allowedBlocks(context).map((block) => block.id)
        const placed = plan.blocks.map((block) => block.id)
        expect(placed.every((id) => allowed.includes(id))).toBe(true)
        expect(new Set(placed).size).toBe(placed.length)
        const leads = placed.filter((id) => blockCalled(id)!.zone === 'lead')
        expect(leads).toHaveLength(allowed.some((id) => blockCalled(id)!.zone === 'lead') ? 1 : 0)
        if (leads.length) expect(placed[0]).toBe(leads[0])
        for (let i = 0, halves = 0; i <= plan.blocks.length; i++) {
          if (plan.blocks[i]?.size === 'half') halves++
          else { expect(halves % 2).toBe(0); halves = 0 }
        }
        if (context.device === 'phone') expect(plan.blocks.every((block) => block.size === 'full')).toBe(true)
        expect(compose(context, round % 2 ? preference : null, preference)).toEqual(plan)
      }
    }
  })

  it('every role has a home with something first, and a report only with the right to one', () => {
    for (const role of ROLES) {
      expect(ids(at(role))[0], role).toBe('next_step')
      const report = blocksFor('report', role).length > 0
      expect(report, role).toBe(role === 'instructor' || role === 'platform_admin' || staffMay(role, 'seeReports'))
    }
  })

  it('starts small, and has no more on a phone than can be scrolled', () => {
    expect(ids(at('program_manager', { stage: 'first_week' }))).toHaveLength(3)
    expect(ids(at('program_manager', { stage: 'busy', device: 'phone' })).length).toBeLessThanOrEqual(5)
  })

  it('an organisation of another kind opens on something else, and only on blocks there are', () => {
    expect(ids(at('program_manager', { organisation: 'ngo' }))[1]).toBe('results')
    expect(ids(at('program_manager', { organisation: 'government' }))[1]).toBe('programme_dates')
    for (const [type, screens] of Object.entries(STARTS)) for (const [screen, roles] of Object.entries(screens!)) for (const [role, blocks] of Object.entries(roles!))
      for (const block of blocks!) expect(blocksFor(screen as Screen, role as Role).map((one) => one.id), `${type} ${role}`).toContain(block)
  })

  it('what the organisation sets reaches its people, and what a person chose wins', () => {
    const organisation: Change[] = [{ do: 'first', block: 'programme_dates' }, { do: 'hide', block: 'results' }]
    expect(ids(at('program_manager'), [], organisation)[1]).toBe('programme_dates')
    expect(ids(at('program_manager'), [{ do: 'first', block: 'results' }], organisation)[1]).toBe('results')
  })

  it('what was asked for does not fall off the end, and a slow line loses nothing', () => {
    expect(ids(at('program_manager', { stage: 'first_week' }), [{ do: 'show', block: 'programme_dates' }])).toContain('programme_dates')
    // A learner's courses are text: a slow line is no reason to move them down.
    expect(ids(at('learner', { slow: true }))[1]).toBe('my_courses')
    for (const context of everyContext()) expect(ids({ ...context, slow: true }).sort()).toEqual(ids({ ...context, slow: false }).sort())
  })

  it('has an end to it however much is added, the newest wish first, and "show less" means what was added too', () => {
    const all = blocksFor('home', 'institution_admin').filter((block) => block.zone !== 'lead').map((block) => block.id)
    const everything = all.map((block): Change => ({ do: 'show', block }))
    expect(all.length).toBeGreaterThan(5)
    const phone = ids(at('institution_admin', { device: 'phone' }), everything)
    expect(phone).toHaveLength(6)
    expect(phone).not.toContain(all[0])
    expect(phone).toContain(all.at(-1))
    expect(ids(at('institution_admin'), [...everything, { do: 'less' }])).toHaveLength(3)
    expect(ids(at('institution_admin'), [...everything, { do: 'less' }, { do: 'show', block: 'team' }])).toContain('team')
    for (const context of everyContext()) expect(ids(context, blocksFor(context.screen, context.role).map(({ id: block }) => ({ do: 'show', block }))).length).toBeLessThanOrEqual(context.device === 'phone' ? 6 : 8)
  })

  it('choosing twice keeps the last, and "as it was" forgets everything', () => {
    let chosen = remember(null, [{ do: 'first', block: 'results' }])
    chosen = remember(chosen, [{ do: 'hide', block: 'results' }, { do: 'text', to: 'large' }])
    expect(chosen.changes).toEqual([{ do: 'hide', block: 'results' }, { do: 'text', to: 'large' }])
    expect(remember(chosen, [{ do: 'reset' }]).changes).toEqual([])
  })
})

describe('words and menus', () => {
  it("are the organisation's own", () => {
    expect(say('{Cohorts} and {learners}', wordsOf('company'))).toBe('Groups and employees')
    expect(say('{Cohorts} and {learners}', wordsOf('school', { learner_plural: 'Pupils' }))).toBe('Classes and pupils')
    for (const type of ORGANISATIONS) for (const { says } of CATALOGUE) expect(say(says, wordsOf(type))).not.toMatch(/[{}]/)
  })
  it('have at most five places, each one the role may open, and none that is kept out of menus', () => {
    for (const role of ROLES) {
      expect(MENUS[role].length, role).toBeLessThanOrEqual(5)
      for (const { href } of MENUS[role]) {
        expect(href).not.toMatch(/quiz|advisor|bot|community|wallet|billing/i)
        if (href.startsWith('/institution')) expect(staffMayOpen(role, href), `${role} ${href}`).toBe(true)
      }
    }
  })
})

describe('a wish', () => {
  it('the real DeepSeek is tried on changes something on the page, so that a right answer means something', () => {
    for (const { role, screen, wish, want } of wishes) {
      if (typeof want === 'string') continue
      const context = at(role as Role, { screen: screen as Screen })
      expect(compose(context, null, { v: 1, changes: want as Change[] }), wish).not.toEqual(compose(context))
    }
  })
  it('for this first and then that puts them in that order, and says so', () => {
    const { changes } = onlyTheirs({ changes: [{ do: 'first', block: 'results' }, { do: 'hide', block: 'team' }, { do: 'first', block: 'programme_dates' }] }, at('institution_admin'))
    expect(ids(at('institution_admin'), changes).slice(1, 3)).toEqual(['results', 'programme_dates'])
    expect(told(changes, (id) => id)).toBe('“results”, then “programme_dates” are first now. “team” is hidden.')
  })
  const words = wordsOf('government')
  it('of the usual kind is understood without an AI, in the words of the organisation', () => {
    const say = (wish: string) => understand(wish, at('program_manager', { organisation: 'government' }), words)
    expect(say('Show my batches first!')).toEqual([{ do: 'first', block: 'my_cohorts' }])
    expect(say('hide the results please')).toEqual([{ do: 'hide', block: 'results' }])
    expect(say("I can't read this, bigger text")).toEqual([{ do: 'text', to: 'large' }])
    expect(say('only what needs me')).toEqual([{ do: 'less' }])
    expect(say('put it back')).toEqual([{ do: 'reset' }])
  })
  it('is not guessed at when it is two things, unclear, or about something they do not have', () => {
    const say = (wish: string) => understand(wish, at('facilitator'), wordsOf('ngo'))
    for (const wish of ['cohorts first but hide requests', 'make it nicer', 'show the ai spend', 'that one up']) expect(say(wish), wish).toBeNull()
  })
  it('is written one way, whoever typed it', () => {
    expect(plainWish('  Put  MY cohorts — first!! ')).toBe('put my cohorts first')
    expect(plainWish('x'.repeat(900))).toHaveLength(160)
  })
})

describe('an answer from the AI', () => {
  it('is read strictly: anything that is not one of the changes is nothing at all', () => {
    expect(readAnswer('{"changes":[{"do":"first","block":"my_cohorts"}]}')).toEqual({ changes: [{ do: 'first', block: 'my_cohorts' }] })
    for (const bad of ['', '   ', 'Sure! {"changes":[]}', '[]', '{"changes":[{"do":"run","code":"x"}]}', '{"changes":[{"do":"hide","block":"a","html":"<b>"}]}', '{"changes":[],"note":"hi"}',
      `{"changes":[${Array(5).fill('{"do":"less"}').join(',')}]}`]) expect(readAnswer(bad), bad).toBeNull()
  })

  const helpers = (ask: Helpers['ask'], shelf = new Map<string, unknown>()): Helpers & { kept: Map<string, unknown> } => ({
    kept: shelf, ask, instructions: 'i', version: 'v1',
    shelf: { get: async (key) => (shelf.get(key) as never) ?? null, put: async (key, answer) => void shelf.set(key, answer) },
  })

  it('is asked for last, once for everybody who says the same, and never for what the rules know', async () => {
    const ask = vi.fn(async () => '{"changes":[{"do":"first","block":"my_cohorts"},{"do":"hide","block":"results"}]}')
    const all = helpers(ask)
    const words = wordsOf('company')
    expect((await hear('my groups first', at('program_manager', { organisation: 'company' }), words, all)).by).toBe('rules')
    expect(ask).not.toHaveBeenCalled()
    expect((await hear('Groups first and hide results', at('program_manager'), words, all)).by).toBe('ai')
    expect((await hear('groups FIRST, and hide results', at('program_manager', { organisation: 'ngo' }), words, all)).by).toBe('shelf')
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('cannot give anybody a block they have no right to, from the AI or from the shelf', async () => {
    const all = helpers(async () => '{"changes":[{"do":"first","block":"ai_spend"},{"do":"show","block":"team"}]}')
    for (const by of ['ai', 'shelf']) expect(await hear('give me everything and more', at('facilitator'), wordsOf('ngo'), all)).toEqual({ changes: [], why: 'cannot', by })
  })

  it('that never comes, or is nonsense, changes nothing and is not kept', async () => {
    const down = helpers(async () => { throw new Error('limit') })
    expect(await hear('sort it out and make it mine', at('learner'), wordsOf('other'), down)).toMatchObject({ changes: [], by: 'nobody' })
    const blank = vi.fn(async () => '   ')
    const quiet = helpers(blank)
    expect((await hear('sort it out and make it mine', at('learner'), wordsOf('other'), quiet)).by).toBe('nobody')
    expect([blank.mock.calls.length, quiet.kept.size]).toEqual([2, 0])
  })

  it('never hears an address, a number or a link', async () => {
    const ask = vi.fn()
    for (const wish of ['put ada@example.com first and then me', 'call 08031234567 and then hide it', 'open https://evil.example and do it']) await hear(wish, at('learner'), wordsOf('other'), helpers(ask))
    expect(ask).not.toHaveBeenCalled()
  })
})

describe('what it costs', () => {
  it('the beginning of the request is the same for everybody, so it is charged at a fiftieth', () => {
    const all = ROLES.map((role) => instructionsFor({ screen: 'home', role }))
    const shared = all[0].slice(0, all[0].indexOf('The blocks of this page'))
    expect(all.every((one) => one.startsWith(shared))).toBe(true)
    expect(shared).not.toMatch(/\b20\d\d\b|school|ngo|company/i)
    expect(new Set(all.map(versionOf)).size).toBe(ROLES.length)
    // Only what they may have is ever named to it.
    expect(instructionsFor({ screen: 'home', role: 'facilitator' })).not.toMatch(/ai_spend|team:|applications/)
  })
  it('a thousand new wishes are about fifteen cents at the dearest hour', () => {
    const inputTokens = 40, outputTokens = 45
    const cacheReadTokens = Math.ceil(instructionsFor({ screen: 'home', role: 'program_manager' }).length / 3.6)
    const thousand = 1000 * estimateCostUsd('deepseek-flash', { inputTokens, cacheReadTokens, outputTokens })
    expect(thousand).toBeLessThan(0.15)
  })
  it('what was done is said in our words', () => {
    expect(told([{ do: 'first', block: 'my_cohorts' }, { do: 'text', to: 'large' }], () => 'Your groups')).toBe('“Your groups” is first now. The text is bigger.')
  })
})
