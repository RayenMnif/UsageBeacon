import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import bundled from '../assets/prices.json' with { type: 'json' }
import history from '../assets/price-history.json' with { type: 'json' }
import { costOf, findPrice, loadPrices, normalizeLiteLLM, Pricing, readConfig, refreshPrices, savePlans, type Dated, type PriceTable, type Rate } from '../src/pricing.ts'
import { tempHome } from './setup.ts'

const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, `${a} is not ${b}`)
const tokens = { input: 1000, output: 200, cacheRead: 5000, cacheWrite: 400, cacheWrite1h: 100 }
const rate: Rate = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 }
const table = (models: Record<string, Rate>, updated = '2026-01-01T00:00:00.000Z'): PriceTable => ({ updated, source: 'test', models })
/** Price changes this computer has seen, as the database keeps them. */
function memory() {
  const seen = new Map<string, Dated[]>()
  return { seen, get: (k: string) => [...(seen.get(k) ?? [])], add: (k: string, d: Dated) => { seen.set(k, [...(seen.get(k) ?? []), d]) } }
}

test('each kind of token has its own price', () => {
  const { cost, uncached } = costOf(tokens, rate)
  near(cost, (1000 * 3 + 200 * 15 + 5000 * 0.3 + 300 * 3.75 + 100 * 6) / 1e6)
  near(uncached, (6400 * 3 + 200 * 15) / 1e6)
})
test('without a cache price, cached tokens cost as much as plain input', () => near(costOf(tokens, { input: 3, output: 15 }).cost, (6400 * 3 + 200 * 15) / 1e6))
test('tiers and long prompts', () => {
  const full: Rate = { ...rate, priority: { input: 6, output: 30 }, flex: { input: 1, output: 5 }, fast: 2, long: [{ above: 6000, input: 10, output: 20 }] }
  const plain = { ...tokens, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 }
  near(costOf(plain, full, 'priority').cost, (1000 * 6 + 200 * 30) / 1e6)
  near(costOf(plain, full, 'flex').cost, (1000 + 200 * 5) / 1e6)
  near(costOf(plain, full, 'fast').cost, 2 * (1000 * 3 + 200 * 15) / 1e6)
  near(costOf(tokens, full).cost, (1000 * 10 + 200 * 20 + 5000 * 0.3 + 300 * 3.75 + 100 * 6) / 1e6)
  // A sum of many calls must not be priced as one long prompt.
  near(costOf(tokens, full, undefined, true).cost, costOf(tokens, rate).cost)
})

test('a model is matched by name, never by resemblance', () => {
  const keys = ['claude-sonnet-4-5', 'gpt-5.4', 'gemini/gemini-3-pro', 'xai/grok-5', 'openai/special']
  const find = (m: string, p?: string) => findPrice(k => keys.includes(k), m, p)
  assert.equal(find('claude-sonnet-4-5-20250929'), 'claude-sonnet-4-5')
  assert.equal(find('claude-sonnet-4.5'), 'claude-sonnet-4-5')
  assert.equal(find('anthropic/claude-sonnet-4.5'), 'claude-sonnet-4-5')
  assert.equal(find('GPT-5.4-high'), 'gpt-5.4')
  assert.equal(find('gemini-3-pro', 'google'), 'gemini/gemini-3-pro')
  assert.equal(find('grok-5'), 'xai/grok-5')
  for (const m of ['claude-sonnet-4', 'claude-sonnet-4-5-ultra', 'gpt-5', 'gpt-5.4-mini', 'constructor', '']) assert.equal(find(m), undefined, m)
})

test('the bundled list prices current models and holds a dated history', () => {
  const t = bundled as unknown as PriceTable
  assert.ok(Object.keys(t.models).length > 500)
  for (const [k, r] of Object.entries(t.models)) assert.ok(r.input >= 0 && r.output >= 0 && Number.isFinite(r.input + r.output), k)
  for (const m of ['claude-opus-4-5', 'claude-sonnet-4-5', 'gpt-5']) assert.ok(findPrice(k => k in t.models, m), m)
  for (const [k, list] of Object.entries(history as unknown as Record<string, { since: string }[]>)) {
    const dates = list.map(p => Date.parse(p.since))
    assert.deepEqual(dates, dates.toSorted((a, b) => a - b), k)
  }
})

test('usage is priced by its own date', () => {
  const past = { m: [{ since: '2025-01-01', rate: { input: 10, output: 50 } }, { since: '2025-06-01', rate: { input: 5, output: 25 } }] }
  const seen = memory(), p = new Pricing(table({ m: { input: 2, output: 8 } }, '2026-02-01T00:00:00.000Z'), {}, seen, past)
  const at = (day: string) => p.rateAt('m', null, Date.parse(day))?.rate.input
  // The first known price covers everything before it.
  assert.deepEqual(['2024-01-01', '2025-05-31', '2025-06-01', '2026-01-31', '2026-02-02'].map(at), [10, 10, 5, 5, 2])
  assert.equal(p.rateAt('unheard-of', null, Date.now()), undefined)
  // Next month's list has another price: the old one keeps applying to old usage.
  const later = new Pricing(table({ m: { input: 1, output: 4 } }, '2026-03-01T00:00:00.000Z'), {}, seen, past)
  assert.deepEqual(['2026-02-02', '2026-03-02'].map(d => later.rateAt('m', null, Date.parse(d))?.rate.input), [2, 1])
})
test('the first list a computer sees covers all of its earlier usage', () => {
  const p = new Pricing(table({ m: { input: 2, output: 8 } }), {}, memory())
  assert.equal(p.rateAt('m', null, 0)?.rate.input, 2)
})
test('own prices, dated own prices, aliases and free routes', () => {
  const p = new Pricing(table({ 'gpt-5': { input: 1, output: 10 } }), {
    prices: { 'My-Model': { input: 7, output: 9 }, dated: [{ input: 4, output: 4 }, { input: 2, output: 2, from: '2026-02-01' }] }, aliases: { 'work-gpt': 'gpt-5' },
  }, memory())
  const at = (m: string, day = '2026-03-01') => p.rateAt(m, null, Date.parse(day))
  assert.deepEqual([at('my-model')?.rate.input, at('dated', '2026-01-31')?.rate.input, at('dated')?.rate.input, at('work-gpt')?.rate.input], [7, 4, 2, 1])
  assert.deepEqual([at('vendor/something:free')?.key, at('vendor/something:free')?.rate.input], ['free route', 0])
})

test('the public list is normalized to dollars per million tokens', () => {
  const t = normalizeLiteLLM({
    sample_spec: { input_cost_per_token: 1 },
    m: { mode: 'chat', litellm_provider: 'anthropic', input_cost_per_token: 3e-6, output_cost_per_token: 15e-6, cache_read_input_token_cost: 3e-7, cache_creation_input_token_cost: 3.75e-6, input_cost_per_token_above_200k_tokens: 6e-6, output_cost_per_token_above_200k_tokens: 22.5e-6 },
    picture: { mode: 'image_generation', output_cost_per_image: 0.1 },
  }, '2026-01-01T00:00:00.000Z')
  assert.deepEqual(Object.keys(t.models), ['m'])
  near(t.models.m.input, 3); near(t.models.m.output, 15); near(t.models.m.cacheRead, 0.3); near(t.models.m.cacheWrite, 3.75)
  assert.equal(t.models.m.long?.[0].above, 200_000); near(t.models.m.long?.[0].input, 6)
})

test('downloading prices: once a day, guarded, and harmless offline', async t => {
  const file = path.join(tempHome(), 'data/prices.json'), old = table({ m: rate }, '2025-01-01T00:00:00.000Z')
  let seen: RequestInit | undefined, body: unknown = {}, calls = 0
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => { calls++; seen = init; if (body instanceof Error) throw body; return new Response(JSON.stringify(body)) })
  body = new Error('offline')
  assert.equal(await refreshPrices(file, old), undefined)
  body = { m: { mode: 'chat', input_cost_per_token: 1e-6, output_cost_per_token: 1e-6 } }
  assert.equal(await refreshPrices(file, old), undefined, 'a list this short is not trusted')
  assert.equal(fs.existsSync(file), false)
  body = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`m${i}`, { mode: 'chat', input_cost_per_token: 1e-6, output_cost_per_token: 2e-6 }]))
  const fresh = await refreshPrices(file, old)
  assert.equal(Object.keys(fresh!.models).length, 600)
  assert.deepEqual([seen!.method, seen!.body, seen!.headers], [undefined, undefined, { 'user-agent': 'usagebeacon' }])
  const before = calls
  assert.equal(await refreshPrices(file, fresh!), undefined)
  assert.equal(calls, before)
  assert.equal(loadPrices(file, old).updated, fresh!.updated)
  assert.equal(loadPrices(file, table({}, '2999-01-01')).updated, '2999-01-01')
  fs.writeFileSync(file, '{"broken')
  assert.equal(loadPrices(file, old), old)
})

test('config.json: clear errors, and saving plans keeps the rest', () => {
  const file = path.join(tempHome(), 'usagebeacon/config.json')
  assert.deepEqual(readConfig(file), {})
  fs.mkdirSync(path.dirname(file))
  const wrong: [unknown, RegExp][] = [
    ['{"prices":', /not valid JSON/], [null, /JSON object/], [[], /JSON object/],
    [{ prices: { m: { input: '3', output: 1 } } }, /"m" needs numeric/], [{ prices: { m: { input: -1, output: 1 } } }, /"m" needs numeric/],
    [{ prices: { m: { input: 1, output: 1, cacheRead: 'x' } } }, /"cacheRead"/], [{ prices: { m: { input: 1, output: 1, from: 'soon' } } }, /"from"/],
    [{ aliases: { a: 5 } }, /alias/], [{ billing: { codex: 'free' } }, /billing/], [{ plans: {} }, /list/], [{ plans: [{ price: 5 }] }, /"agent"/],
    [{ plans: [{ agent: 'codex', price: '20' }] }, /monthly/], [{ plans: [{ agent: 'codex', price: 20, from: '1 May' }] }, /"from"/],
  ]
  for (const [value, message] of wrong) {
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    assert.throws(() => readConfig(file), message)
  }
  fs.writeFileSync(file, JSON.stringify({ aliases: { a: 'b' }, note: 'mine' }))
  savePlans(file, [{ agent: 'codex', price: 20 }])
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { aliases: { a: 'b' }, note: 'mine', plans: [{ agent: 'codex', price: 20 }] })
})

test('the settings shown in the README are valid', () => {
  const file = path.join(tempHome(), 'config.json'), [, example] = /```json\n([\s\S]+?)```/.exec(fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8'))!
  fs.writeFileSync(file, example)
  assert.deepEqual(Object.keys(readConfig(file)), ['prices', 'aliases', 'plans', 'billing'])
})
