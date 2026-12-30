import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { modelName } from './model.ts'

/** US dollars per million tokens. */
export interface Rate {
  input: number
  output: number
  /** A missing cache price means the provider lists none; those tokens are charged as plain input. */
  cacheRead?: number
  cacheWrite?: number
  cacheWrite1h?: number
  /** Prices for requests whose whole prompt is above this many tokens. */
  long?: (Rate & { above: number })[]
  priority?: Rate
  flex?: Rate
  /** Multiplier for the fast speed setting. */
  fast?: number
}
export interface PriceTable { updated: string; source: string; models: Record<string, Rate> }

export const PRICE_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'

const perMillion = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Number((v * 1e6).toPrecision(8)) : undefined)

/** Keeps only the text models and prices this tool uses, from LiteLLM's public price list. */
export function normalizeLiteLLM(raw: Record<string, any>, updated = new Date().toISOString()): PriceTable {
  const models: Record<string, Rate> = {}
  for (const [name, m] of Object.entries(raw)) {
    if (name === 'sample_spec' || !['chat', 'responses', 'completion'].includes(m?.mode)) continue
    const rate = (suffix: string): Rate | undefined => {
      const input = perMillion(m[`input_cost_per_token${suffix}`]), output = perMillion(m[`output_cost_per_token${suffix}`])
      if (input === undefined || output === undefined) return
      const r: Rate = { input, output }
      const read = perMillion(m[`cache_read_input_token_cost${suffix}`]), write = perMillion(m[`cache_creation_input_token_cost${suffix}`])
      const hour = perMillion(m[suffix ? `cache_creation_input_token_cost_above_1hr${suffix}` : 'cache_creation_input_token_cost_above_1hr'])
      if (read !== undefined) r.cacheRead = read
      if (write !== undefined) r.cacheWrite = write
      if (hour !== undefined) r.cacheWrite1h = hour
      return r
    }
    const withLong = (tier: string) => {
      const base = rate(tier)
      if (!base) return
      const long = [128, 200, 256, 272].flatMap(k => { const r = rate(`_above_${k}k_tokens${tier}`); return r ? [{ above: k * 1000, ...r }] : [] })
      if (long.length) base.long = long
      return base
    }
    const base = withLong('')
    if (!base) continue
    const priority = withLong('_priority'), flex = withLong('_flex'), fast = m.provider_specific_entry?.fast
    if (priority) base.priority = priority
    if (flex) base.flex = flex
    if (typeof fast === 'number' && fast > 0) base.fast = fast
    models[name.toLowerCase()] = base
  }
  return { updated, source: 'LiteLLM', models }
}

export interface Tokens { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number }

/** Estimated cost in dollars, and what the same call would have cost with no prompt cache. */
export function costOf(t: Tokens, rate: Rate, tier?: string | null, aggregate?: boolean): { cost: number; uncached: number } {
  const prompt = t.input + t.cacheRead + t.cacheWrite
  let r = (tier === 'priority' && rate.priority) || (tier === 'flex' && rate.flex) || rate
  // A sum of several requests says nothing about how large any one of them was.
  const long = aggregate ? undefined : r.long?.findLast(l => prompt > l.above)
  if (long) r = { ...long, cacheRead: long.cacheRead ?? r.cacheRead, cacheWrite: long.cacheWrite ?? r.cacheWrite, cacheWrite1h: long.cacheWrite1h ?? r.cacheWrite1h }
  const factor = (tier === 'fast' ? rate.fast ?? 1 : 1) / 1e6
  const write = r.cacheWrite ?? r.input
  const cost = t.input * r.input + t.output * r.output + t.cacheRead * (r.cacheRead ?? r.input)
    + (t.cacheWrite - t.cacheWrite1h) * write + t.cacheWrite1h * (r.cacheWrite1h ?? write)
  return { cost: cost * factor, uncached: (prompt * r.input + t.output * r.output) * factor }
}

const PROVIDER_KEYS: Record<string, string> = { google: 'gemini', antigravity: 'gemini', moonshotai: 'moonshot', 'x-ai': 'xai', zhipuai: 'zai', alibaba: 'dashscope', qwen: 'dashscope' }
const VENDORS = ['', 'gemini/', 'xai/', 'deepseek/', 'moonshot/', 'zai/', 'dashscope/', 'mistral/', 'minimax/']

/** Finds the price entry for a model by exact name after removing known decorations; never by similarity. */
export function findPrice(has: (key: string) => boolean, model: string, provider?: string | null): string | undefined {
  const raw = model.trim().toLowerCase(), last = raw.split('/').at(-1)!, canonical = modelName(raw)
  const bare = canonical.replace(/-(?:minimal|low|medium|high|xhigh|max|thinking|build)$/, '')
  const swap = (s: string) => [s, s.replace(/(\d)\.(\d)/g, '$1-$2'), s.replace(/(\d)-(\d)(?!\d)/g, '$1.$2')]
  const p = provider?.toLowerCase()
  const prefixes = p ? [`${p}/`, ...(PROVIDER_KEYS[p] ? [`${PROVIDER_KEYS[p]}/`] : [])] : []
  for (const name of new Set([raw, last, ...swap(canonical), ...swap(bare)]))
    for (const prefix of [...prefixes, ...VENDORS]) if (has(prefix + name)) return prefix + name
}

type Override = Partial<Rate> & { from?: string }
/** What the user says they pay. Nothing in the logs reveals it. */
export interface Plan { agent: string; name?: string; /** US dollars per month. */ price: number; /** Local dates, inclusive: YYYY-MM-DD. */ from?: string; to?: string }
export interface UserConfig {
  plans?: Plan[]
  prices?: Record<string, Override | Override[]>
  aliases?: Record<string, string>
  billing?: Record<string, 'subscription' | 'api'>
}

export function readConfig(file: string): UserConfig {
  let raw: string
  try { raw = fs.readFileSync(file, 'utf8') } catch { return {} }
  let config: UserConfig
  try { config = JSON.parse(raw) } catch (e) { throw new Error(`${file} is not valid JSON: ${(e as Error).message}`) }
  if (typeof config !== 'object' || !config || Array.isArray(config)) throw new Error(`${file} must hold a JSON object`)
  const price = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0
  for (const [model, list] of Object.entries(config.prices ?? {}))
    for (const p of [list].flat()) {
      if (!price(p?.input) || !price(p.output)) throw new Error(`${file}: the price for "${model}" needs numeric "input" and "output" (US dollars per million tokens)`)
      for (const k of ['cacheRead', 'cacheWrite', 'cacheWrite1h', 'fast'] as const) if (p[k] !== undefined && !price(p[k])) throw new Error(`${file}: the price for "${model}" has an invalid "${k}"`)
      if (p.from !== undefined && Number.isNaN(Date.parse(p.from))) throw new Error(`${file}: the price for "${model}" has an invalid "from" date`)
    }
  for (const [model, name] of Object.entries(config.aliases ?? {})) if (typeof name !== 'string') throw new Error(`${file}: the alias for "${model}" must be a model name`)
  for (const [agent, how] of Object.entries(config.billing ?? {})) if (how !== 'subscription' && how !== 'api') throw new Error(`${file}: the billing for "${agent}" must be "subscription" or "api"`)
  const wrong = planError(config.plans ?? [])
  if (wrong) throw new Error(`${file}: ${wrong}`)
  return config
}
export function planError(plans: unknown): string | undefined {
  if (!Array.isArray(plans)) return '"plans" must be a list'
  for (const p of plans) {
    if (typeof p?.agent !== 'string' || !p.agent) return 'each plan needs an "agent"'
    if (typeof p.price !== 'number' || !Number.isFinite(p.price) || p.price < 0) return `the plan for "${p.agent}" needs a monthly "price" in US dollars`
    if (p.name !== undefined && typeof p.name !== 'string') return `the plan for "${p.agent}" has an invalid "name"`
    for (const k of ['from', 'to']) if (p[k] !== undefined && !(/^\d{4}-\d\d-\d\d$/.test(p[k]) && !Number.isNaN(Date.parse(p[k])))) return `the plan for "${p.agent}" has an invalid "${k}" date`
  }
}
/** Replaces the plans and leaves every other setting as the user wrote it. */
export function savePlans(file: string, plans: Plan[]) {
  const config = { ...readConfig(file), plans }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file + '.tmp', JSON.stringify(config, null, 2) + '\n')
  fs.renameSync(file + '.tmp', file)
}

export interface Dated { since: number; rate: Rate }
/** Earlier prices of models whose price changed, from the public history of the price list. */
export type PriceHistory = Record<string, { since: string; rate: Rate }[]>
/** True when one list only corrects or extends the other, so no price actually changed. */
export const samePrice = (a: Rate, b: Rate) => a.input === b.input && a.output === b.output && (a.cacheRead === undefined || b.cacheRead === undefined || a.cacheRead === b.cacheRead)

/** Resolves models to prices: user overrides first, then dated history, then the current table. */
export class Pricing {
  readonly id: string
  private resolved = new Map<string, { key: string; prices: Dated[] } | undefined>()
  table: PriceTable
  config: UserConfig
  private seen: { get(key: string): Dated[]; add(key: string, d: Dated): void }
  private past: PriceHistory
  constructor(table: PriceTable, config: UserConfig, seen: { get(key: string): Dated[]; add(key: string, d: Dated): void }, past: PriceHistory = {}) {
    this.table = table
    this.config = config
    this.seen = seen
    this.past = past
    this.id = crypto.createHash('sha1').update(JSON.stringify([table, past, config.prices, config.aliases])).digest('hex')
  }
  resolve(model: string, provider?: string | null) {
    const cacheKey = `${provider}|${model}`
    if (this.resolved.has(cacheKey)) return this.resolved.get(cacheKey)
    const lower = (o: Record<string, any> = {}) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]))
    const aliases = lower(this.config.aliases), mine = lower(this.config.prices)
    const name: string = aliases[model.toLowerCase()] ?? aliases[modelName(model)] ?? model
    let result: { key: string; prices: Dated[] } | undefined
    const own = mine[name.toLowerCase()] ?? mine[modelName(name)]
    if (own) result = { key: 'config.json', prices: [own].flat().map((p: Override) => ({ since: p.from ? Date.parse(p.from) : 0, rate: p as Rate })).sort((a, b) => a.since - b.since) }
    else if (/[:/-]free$/i.test(name)) result = { key: 'free route', prices: [{ since: 0, rate: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] }
    else {
      const key = findPrice(k => Object.hasOwn(this.table.models, k), name, provider)
      if (key) {
        // The first known price covers all earlier usage. A change this computer sees applies from the day it was published.
        const rate = this.table.models[key], updated = Date.parse(this.table.updated)
        const prices: Dated[] = (Object.hasOwn(this.past, key) ? this.past[key] : []).map((p, i) => ({ since: i ? Date.parse(p.since) : 0, rate: p.rate }))
        for (const d of this.seen.get(key)) if (!prices.length || (d.since > prices.at(-1)!.since && !samePrice(prices.at(-1)!.rate, d.rate))) prices.push(d)
        const last = prices.at(-1)
        if (last && samePrice(last.rate, rate)) last.rate = rate
        else if (!last || updated > last.since) {
          const dated = { since: last ? updated : 0, rate }
          this.seen.add(key, dated)
          prices.push(dated)
        }
        result = { key, prices }
      }
    }
    this.resolved.set(cacheKey, result)
    return result
  }
  rateAt(model: string, provider: string | null, ts: number) {
    const found = this.resolve(model, provider)
    const rate = found?.prices.findLast(p => p.since <= ts)?.rate
    return rate && { key: found!.key, rate }
  }
}

const DAY = 864e5
/** Loads the newest of the downloaded and bundled tables. */
export function loadPrices(cacheFile: string, bundled: PriceTable): PriceTable {
  try {
    const cached: PriceTable = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
    if (cached.models && cached.updated > bundled.updated) return cached
  } catch {}
  return bundled
}
/** Downloads the price list at most once a day. The request carries no usage data. Returns undefined when nothing changed or the network is unavailable. */
export async function refreshPrices(cacheFile: string, current: PriceTable, force = false): Promise<PriceTable | undefined> {
  if (!force && Date.now() - Date.parse(current.updated) < DAY) return
  try {
    const res = await fetch(PRICE_URL, { signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'usagebeacon' } })
    if (!res.ok) return
    const table = normalizeLiteLLM(await res.json() as Record<string, any>)
    // Guards against a truncated or restructured file replacing good prices.
    if (Object.keys(table.models).length < 500) return
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true })
    fs.writeFileSync(cacheFile + '.tmp', JSON.stringify(table))
    fs.renameSync(cacheFile + '.tmp', cacheFile)
    return table
  } catch { return }
}
