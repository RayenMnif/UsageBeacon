import { modelName } from './model.ts'
import type { Plan } from './pricing.ts'
import type { Cell, Duplicates, Machine, Quality, TraceRow } from './store.ts'
import type { Capabilities } from './types.ts'

/** Pure calculations over usage cells. The JSON output, the dashboard and the TUI all call analyze(). */

export type Interval = 'day' | 'week' | 'month'
export interface Filters {
  /** Local dates, inclusive: YYYY-MM-DD. */
  from?: string
  to?: string
  agents?: string[]
  models?: string[]
  projects?: string[]
  interval?: Interval
}
export interface Totals {
  input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number
  total: number
  /** Estimated API-equivalent dollars. Never what a subscription charged. */
  cost: number
  /** What the prompt cache saved, at the same prices. */
  cacheSavings: number
  /** Dollars the agents recorded themselves, and the tokens those amounts cover. */
  recorded: number
  recordedTokens: number
  /** Tokens with no known price, left out of cost. */
  unpriced: number
  calls: number; sessions: number; activeDays: number
  /** Calls after a pause that outlived the prompt cache, the tokens sent again, and what that added to the estimate. */
  expired: number; expiredTokens: number; expiredCost: number
}
export interface Row extends Totals {
  id: string; label: string; share: number
  first: number; last: number
  previous: number | null
  /** Total tokens per series point, for sparklines. */
  trend: number[]
  /** Largest first. */
  models: [string, number][]
  agents: [string, number][]
}
export interface Point extends Totals { date: string; byAgent: Record<string, [tokens: number, cost: number]>; byModel: Record<string, [tokens: number, cost: number]>; byProject: Record<string, [tokens: number, cost: number]> }
export interface Session extends Totals {
  id: string; agent: string; project: string | null; first: number; last: number; models: [string, number][]
  launchedBy?: Launch
}
/** Which session of another agent, or of the same one, started this one. */
export interface Launch {
  confidence: 'certain' | 'likely' | 'unclear'
  /** One session, or every session it could have been when unclear. */
  candidates: { agent: string; session: string }[]
  reason: string
}
export interface LaunchRow { from: string; to: string; confidence: Launch['confidence']; sessions: number; total: number; cost: number }
/** What a plan the user entered cost over the days it covers, next to the same usage at API prices. */
export interface PlanValue { /** Position in the list of plans. */ index: number; agent: string; name: string; price: number; from: string; to: string; days: number; share: number; cost: number; total: number; unpriced: number }
export interface Insight { id: string; tone: 'up' | 'down' | 'info' | 'warn'; title: string; detail: string; how: string }
export interface AgentInfo { id: string; name: string; detected: boolean; files: number; gone: number; quality: Quality | null; paths: string[]; capabilities: Capabilities; notes: string; errors: { path: string; message: string }[] }
export interface Meta {
  generatedAt: number
  agents: AgentInfo[]
  duplicates: Duplicates[]
  pricing: { updated: string; source: string; matched: { model: string; key: string | null; prices: { since: number; input: number; output: number; cacheRead: number }[] }[] }
  billing: Record<string, 'subscription' | 'api'>
  plans: Plan[]
  machines: Machine[]
  home: string
  configFile: string
}
/** Paths are easier to read, and safer to show around, without the user name in them. */
export const tilde = (p: string, home: string) => (p.startsWith(home) && /^[\\/]/.test(p.slice(home.length)) ? `~${p.slice(home.length)}` : p)
export interface Report {
  range: { from: string; to: string; days: number; interval: Interval; first: string | null; last: string | null }
  totals: Totals & { avgPerSession: number; avgPerDay: number; cacheHitRate: number | null }
  /** The same number of days just before the range, or null when the records do not cover them. */
  previous: Totals | null
  series: Point[]
  agents: Row[]; models: Row[]; projects: Row[]
  /** Total tokens by weekday (Monday first) and hour. */
  hours: number[][]
  /** Every day since the first record, and at least 53 weeks, whatever the range. */
  calendar: { date: string; total: number; cost: number }[]
  billing: { kind: 'subscription' | 'api' | 'unknown'; total: number; cost: number; recorded: number }[]
  plans: PlanValue[]
  launches: LaunchRow[]
  insights: Insight[]
  /** Everything ever recorded, most used first, so filters and colors do not depend on the current selection. */
  options: { agents: [string, string][]; models: [string, string][]; projects: [string, string][] }
  meta: Meta
}

export const UNKNOWN = 'unknown'
const DAY = 864e5
const pad = (n: number) => String(n).padStart(2, '0')
export const dateOf = (ts: number) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
/** Remembers answers, because every view asks for the same few hours and days once per cell. */
const memo = <K, V>(fn: (k: K) => V) => { const known = new Map<K, V>(); return (k: K): V => { let v = known.get(k); if (v === undefined) known.set(k, v = fn(k)); return v } }
const dayOf = memo((slot: number) => dateOf(slot))
/** Noon avoids the hours that daylight saving skips or repeats. */
const noon = (date: string) => new Date(`${date}T12:00:00`)
export const addDays = (date: string, n: number) => { const d = noon(date); d.setDate(d.getDate() + n); return dateOf(+d) }
const daysBetween = (a: string, b: string) => Math.round((+noon(b) - +noon(a)) / DAY)
const startOfDay = (date: string) => +new Date(`${date}T00:00:00`)
export const bucketOf = (date: string, interval: Interval) =>
  interval === 'day' ? date : interval === 'month' ? `${date.slice(0, 7)}-01` : addDays(date, -((noon(date).getDay() + 6) % 7))
const nextBucket = (date: string, interval: Interval) =>
  interval === 'day' ? addDays(date, 1) : interval === 'week' ? addDays(date, 7) : bucketOf(addDays(date, 31), 'month')

export const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(+noon(s)) && dateOf(+noon(s)) === s

const cellTotal = (c: Cell) => c.input + c.output + c.cacheRead + c.cacheWrite
const cellModel = new Map<string, string>()
const modelOf = (c: Cell) => {
  if (!c.model) return UNKNOWN
  let m = cellModel.get(c.model)
  if (m === undefined) cellModel.set(c.model, m = modelName(c.model) || c.model)
  return m
}
const projectOf = (c: Cell) => c.project ?? UNKNOWN
const sessionOf = (c: Cell) => `${c.agent}:${c.session}`

class Sum {
  t: Totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0, cost: 0, cacheSavings: 0, recorded: 0, recordedTokens: 0, unpriced: 0, calls: 0, sessions: 0, activeDays: 0, expired: 0, expiredTokens: 0, expiredCost: 0 }
  first = Infinity
  last = 0
  private sessions = new Set<string>()
  private days = new Set<string>()
  add(c: Cell) {
    const t = this.t, n = cellTotal(c)
    t.input += c.input; t.output += c.output; t.cacheRead += c.cacheRead; t.cacheWrite += c.cacheWrite; t.reasoning += c.reasoning
    t.total += n; t.cost += c.cost; t.cacheSavings += c.uncached - c.cost
    t.recorded += c.recorded; t.recordedTokens += c.recordedTokens; t.unpriced += c.unpriced; t.calls += c.calls
    t.expired += c.expired; t.expiredTokens += c.expiredTokens; t.expiredCost += c.expiredCost
    this.sessions.add(sessionOf(c)); this.days.add(dayOf(c.slot))
    if (c.first < this.first) this.first = c.first
    if (c.last > this.last) this.last = c.last
  }
  done(): Totals { return { ...this.t, sessions: this.sessions.size, activeDays: this.days.size } }
}
const sumOf = (cells: Cell[]) => { const s = new Sum(); for (const c of cells) s.add(c); return s.done() }
const ranked = (m: Map<string, number>): [string, number][] => [...m].sort((a, b) => b[1] - a[1])
const bump = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n)

/** Folder names, with parent folders added only where two projects share a name. */
export function projectLabels(paths: string[]): Map<string, string> {
  const parts = new Map(paths.map(p => [p, p.split(/[/\\]/).filter(Boolean)]))
  const label = (p: string, n: number) => (p === UNKNOWN ? 'No project recorded' : parts.get(p)!.slice(-n).join('/') || p)
  const out = new Map<string, string>()
  let open = paths
  for (let n = 1; open.length && n < 20; n++) {
    const seen = new Map<string, number>()
    for (const p of open) bump(seen, label(p, n), 1)
    for (const p of open) out.set(p, label(p, n))
    open = open.filter(p => seen.get(label(p, n))! > 1)
  }
  return out
}

const matches = (f: Filters) => {
  const set = (list?: string[]) => (list?.length ? new Set(list) : undefined)
  const a = set(f.agents), m = set(f.models), p = set(f.projects)
  return (c: Cell) => (!a || a.has(c.agent)) && (!m || m.has(modelOf(c))) && (!p || p.has(projectOf(c)))
}
function rangeOf(cells: Cell[], f: Filters, now: number) {
  const first = cells.length ? dateOf(cells[0].slot) : null, last = cells.length ? dateOf(cells.at(-1)!.slot) : null
  const today = dateOf(now), to = f.to ?? (last && last > today ? last : today)
  const from = f.from ?? (first && first < to ? first : to)
  return { from, to: to < from ? from : to, first, last }
}
const within = (from: string, to: string) => {
  const a = startOfDay(from), b = startOfDay(addDays(to, 1))
  return (c: Cell) => c.slot >= a && c.slot < b
}

export function analyze(all: Cell[], meta: Meta, f: Filters = {}, now = meta.generatedAt): Report {
  const { from, to, first, last } = rangeOf(all, f, now)
  const days = daysBetween(from, to) + 1
  const interval = f.interval ?? (days > 400 ? 'month' : days > 100 ? 'week' : 'day')
  const bucket = memo((slot: number) => bucketOf(dayOf(slot), interval))
  const selected = all.filter(matches(f)), cells = selected.filter(within(from, to))

  // A range that includes today is compared with a period cut off at the same time of day.
  const cutoff = to >= dateOf(now) ? startOfDay(addDays(dateOf(now), -days)) + (now - startOfDay(dateOf(now))) : Infinity
  // Agents delete old logs, and half a period of records would look like a sudden rise. So an agent is only
  // compared when its records reach back to the start of the earlier period, and the totals when the busiest one's do.
  const since = addDays(from, -days), use = new Map<string, number>(), began = new Map<string, number>()
  for (const c of cells) bump(use, c.agent, cellTotal(c))
  for (const c of all) if (!began.has(c.agent)) began.set(c.agent, c.slot)
  const covered = (agent: string) => dateOf(began.get(agent)!) <= since
  const before = use.size && covered(ranked(use)[0][0]) ? selected.filter(within(since, addDays(from, -1))).filter(c => c.slot <= cutoff) : null

  const points = new Map<string, { sum: Sum; a: Point['byAgent']; m: Point['byModel']; p: Point['byProject'] }>()
  for (let d = bucketOf(from, interval); d <= to; d = nextBucket(d, interval)) points.set(d, { sum: new Sum(), a: {}, m: {}, p: {} })
  const index = new Map([...points.keys()].map((d, i) => [d, i]))
  const hours = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
  const billing = new Map<string, { total: number; cost: number; recorded: number }>()
  const note = (o: Record<string, [number, number]>, k: string, n: number, cost: number) => { const v = (o[k] ??= [0, 0]); v[0] += n; v[1] += cost }
  for (const c of cells) {
    const p = points.get(bucket(c.slot))!, n = cellTotal(c), at = new Date(c.slot)
    p.sum.add(c)
    note(p.a, c.agent, n, c.cost); note(p.m, modelOf(c), n, c.cost); note(p.p, projectOf(c), n, c.cost)
    hours[(at.getDay() + 6) % 7][at.getHours()] += n
    const kind = meta.billing[c.agent] ?? c.billing ?? 'unknown', b = billing.get(kind) ?? { total: 0, cost: 0, recorded: 0 }
    billing.set(kind, { total: b.total + n, cost: b.cost + c.cost, recorded: b.recorded + c.recorded })
  }

  const sum = sumOf(cells), previous = before && sumOf(before)
  const names = new Map(meta.agents.map(a => [a.id, a.name])), labels = projectLabels([...new Set(all.map(projectOf))])
  const group = (key: (c: Cell) => string, label: (id: string) => string): Row[] => {
    const groups = new Map<string, { sum: Sum; trend: number[]; models: Map<string, number>; agents: Map<string, number> }>()
    for (const c of cells) {
      const id = key(c), n = cellTotal(c)
      let g = groups.get(id)
      if (!g) groups.set(id, g = { sum: new Sum(), trend: new Array(points.size).fill(0), models: new Map(), agents: new Map() })
      g.sum.add(c)
      g.trend[index.get(bucket(c.slot))!] += n
      bump(g.models, modelOf(c), n); bump(g.agents, c.agent, n)
    }
    const old = new Map<string, number>()
    for (const c of before ?? []) bump(old, key(c), cellTotal(c))
    return [...groups].map(([id, g]) => ({
      ...g.sum.done(), id, label: label(id), share: sum.total ? g.sum.t.total / sum.total : 0, first: g.sum.first, last: g.sum.last,
      previous: before ? old.get(id) ?? 0 : null, trend: g.trend, models: ranked(g.models), agents: ranked(g.agents),
    })).sort((a, b) => b.total - a.total)
  }
  const agentLabel = (id: string) => names.get(id) ?? id, modelLabel = (id: string) => (id === UNKNOWN ? 'Model not recorded' : id)
  const order = (key: (c: Cell) => string, label: (id: string) => string) => {
    const sums = new Map<string, number>()
    for (const c of all) bump(sums, key(c), cellTotal(c))
    return ranked(sums).map(([id]): [string, string] => [id, label(id)])
  }
  const agents = group(c => c.agent, agentLabel).map(a => (a.previous && !covered(a.id) ? { ...a, previous: null } : a))
  const models = group(modelOf, modelLabel)
  const projects = group(projectOf, id => labels.get(id)!)

  const calendar = new Map<string, { total: number; cost: number }>()
  const today = dateOf(now), year = bucketOf(addDays(today, -364), 'week'), end = last && last > today ? last : today
  const start = first && first < year ? (first < addDays(today, -1100) ? addDays(today, -1100) : first) : year
  for (let d = start; d <= end; d = addDays(d, 1)) calendar.set(d, { total: 0, cost: 0 })
  for (const c of selected) { const day = calendar.get(dayOf(c.slot)); if (day) { day.total += cellTotal(c); day.cost += c.cost } }

  const launched = new Map<string, LaunchRow & { ids: Set<string> }>(), links = findLaunches(all)
  for (const c of cells) {
    const link = links.get(sessionOf(c))
    if (!link) continue
    const from = [...new Set(link.candidates.map(x => x.agent))].join(','), key = `${from}|${c.agent}|${link.confidence}`
    let row = launched.get(key)
    if (!row) launched.set(key, row = { from, to: c.agent, confidence: link.confidence, sessions: 0, total: 0, cost: 0, ids: new Set() })
    row.ids.add(sessionOf(c)); row.total += cellTotal(c); row.cost += c.cost
  }

  const report: Report = {
    range: { from, to, days, interval, first, last },
    totals: { ...sum, avgPerSession: sum.sessions ? sum.total / sum.sessions : 0, avgPerDay: sum.total / days, cacheHitRate: hitRate(sum) },
    previous,
    series: [...points].map(([date, p]) => ({ date, ...p.sum.done(), byAgent: p.a, byModel: p.m, byProject: p.p })),
    agents, models, projects, hours,
    calendar: [...calendar].map(([date, v]) => ({ date, ...v })),
    billing: [...billing].map(([kind, v]) => ({ kind: kind as 'unknown', ...v })).sort((a, b) => b.total - a.total),
    plans: planValues(all, meta, from, to, today, f.agents),
    launches: [...launched.values()].map(({ ids, ...row }) => ({ ...row, sessions: ids.size })).sort((a, b) => b.total - a.total),
    insights: [],
    options: {
      agents: order(c => c.agent, agentLabel), models: order(modelOf, modelLabel), projects: order(projectOf, id => labels.get(id)!),
    },
    meta,
  }
  report.insights = insights(report, cells, before)
  return report
}

/** Plans cover an agent as a whole, so model and project filters do not narrow them. */
function planValues(all: Cell[], meta: Meta, from: string, to: string, today: string, agents?: string[]): PlanValue[] {
  const out: PlanValue[] = []
  for (const [index, p] of meta.plans.entries()) {
    if (agents?.length && !agents.includes(p.agent)) continue
    const usage = all.filter(c => c.agent === p.agent && (meta.billing[p.agent] ?? c.billing) !== 'api')
    const begin = p.from ?? (usage.length ? dateOf(usage[0].slot) : from)
    const start = begin > from ? begin : from, stop = [to, today, p.to ?? to].sort()[0]
    if (start > stop) continue
    const days = daysBetween(start, stop) + 1, t = sumOf(usage.filter(within(start, stop)))
    out.push({ index, agent: p.agent, name: p.name || 'Plan', price: p.price, from: start, to: stop, days, share: p.price * days / 30.4375, cost: t.cost, total: t.total, unpriced: t.unpriced })
  }
  return out
}

/** What a reader should know about the records behind an agent's numbers. */
export function qualityNotes(a: AgentInfo): { tone: 'warn' | 'info'; text: string }[] {
  const q = a.quality, out: { tone: 'warn' | 'info'; text: string }[] = [], n = (v: number, one: string, many = one + 's') => `${v.toLocaleString('en-US')} ${v === 1 ? one : many}`
  if (a.files && !q) out.push({ tone: 'warn', text: `${n(a.files, 'file')} found, but no usage could be read from ${a.files === 1 ? 'it' : 'them'}.` })
  if (a.errors.length) out.push({ tone: 'warn', text: `${n(a.errors.length, 'file')} could not be read. First error: ${a.errors[0].message}` })
  if (q) {
    const counted = q.records - q.duplicates
    if (q.badLines) out.push({ tone: 'warn', text: `${n(q.badLines, 'line')} held broken JSON and ${q.badLines === 1 ? 'was' : 'were'} skipped.` })
    if (q.noModel) out.push({ tone: 'warn', text: `${fmtPct(q.noModel / counted)} of records name no model, so they have no price.` })
    if (q.noProject) out.push({ tone: 'info', text: `${fmtPct(q.noProject / counted)} of records name no project.` })
    if (q.summed) out.push({ tone: 'info', text: `${n(q.summed, 'record')} each add up several calls, because that is all the agent stores.` })
    if (q.duplicates) out.push({ tone: 'info', text: `${n(q.duplicates, 'duplicate record')} left out of every total.` })
    if (q.imported) out.push({ tone: 'info', text: `${n(q.imported, 'record')} came from other computers.` })
  }
  if (a.gone) out.push({ tone: 'info', text: `${n(a.gone, 'log file')} no longer on disk. ${a.gone === 1 ? 'Its' : 'Their'} usage is still counted.` })
  return out
}

export interface SourceFile { path: string; agent: string; /** Broken lines, and repeated records folded into one, in the whole file. */ bad: number; merged: number; calls: number; tokens: number; sessions: number; first: number; last: number; duplicates: { reason: string; calls: number; tokens: number }[]; onDisk?: boolean }
export interface SourcePage { files: number; calls: number; tokens: number; merged: number; duplicates: { reason: string; calls: number; tokens: number }[]; sources: SourceFile[] }

/** The files behind a total: what each one added, and what was left out as a duplicate. */
export function listSources(rows: TraceRow[], f: Filters & { session?: string } = {}): SourcePage {
  const set = (list?: string[]) => (list?.length ? new Set(list) : undefined), a = set(f.agents), m = set(f.models), p = set(f.projects)
  const files = new Map<string, SourceFile & { ids: Set<string> }>(), all: SourcePage = { files: 0, calls: 0, tokens: 0, merged: 0, duplicates: [], sources: [] }
  const leaveOut = (list: SourceFile['duplicates'], r: TraceRow) => {
    const d = list.find(x => x.reason === r.dup)
    if (d) { d.calls += r.calls; d.tokens += r.tokens } else list.push({ reason: r.dup!, calls: r.calls, tokens: r.tokens })
  }
  for (const r of rows) {
    if ((a && !a.has(r.agent)) || (m && !m.has(r.model ? modelName(r.model) || r.model : UNKNOWN)) || (p && !p.has(r.project ?? UNKNOWN)) || (f.session && f.session !== `${r.agent}:${r.session}`)) continue
    const id = `${r.agent}|${r.path}`
    let s = files.get(id)
    if (!s) files.set(id, s = { path: r.path, agent: r.agent, bad: r.bad, merged: r.merged, calls: 0, tokens: 0, sessions: 0, first: r.first, last: r.last, duplicates: [], ids: new Set() })
    s.first = Math.min(s.first, r.first); s.last = Math.max(s.last, r.last); s.ids.add(r.session)
    if (r.dup) { leaveOut(s.duplicates, r); leaveOut(all.duplicates, r) } else { s.calls += r.calls; s.tokens += r.tokens; all.calls += r.calls; all.tokens += r.tokens }
  }
  all.files = files.size
  for (const s of files.values()) all.merged += s.merged
  all.sources = [...files.values()].map(({ ids, ...s }) => ({ ...s, sessions: ids.size })).sort((x, y) => y.tokens - x.tokens || y.last - x.last)
  return all
}

/** Share of prompt tokens served from cache. */
export const hitRate = (t: Totals) => { const prompt = t.input + t.cacheRead + t.cacheWrite; return prompt ? t.cacheRead / prompt : null }

export const fmtTokens = (n: number): string => {
  for (const [unit, size] of [['B', 1e9], ['M', 1e6], ['K', 1e3]] as const)
    if (n >= size * 0.9995) { const v = n / size; return (v >= 99.95 ? v.toFixed(0) : v >= 9.995 ? v.toFixed(1) : v.toFixed(2)) + unit }
  return String(Math.round(n))
}
export const fmtCost = (n: number): string => (n > 0 && n < 0.01 ? '<$0.01' : `$${n.toLocaleString('en-US', n >= 1000 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
export const fmtPct = (n: number) => `${(n * 100).toFixed(Math.abs(n) < 0.0995 && n !== 0 ? 1 : 0)}%`
/** Against the period before: "+14%", "2.5×", "New", or nothing when there is no such period. */
export const fmtChange = (now: number, before: number | null | undefined) => (before == null ? '' : !before ? (now ? 'New' : '') : now >= before * 2 ? `${(now / before).toFixed(1)}×` : `${now >= before ? '+' : '−'}${fmtPct(Math.abs(now / before - 1))}`)
export const fmtDuration = (ms: number) => { const m = Math.round(ms / 6e4); return m < 1 ? '<1m' : m < 60 ? `${m}m` : m < 2880 ? `${Math.floor(m / 60)}h ${pad(m % 60)}m` : `${Math.floor(m / 1440)}d ${Math.floor(m % 1440 / 60)}h` }
export const fmtDay = (date: string) => noon(date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0 }

function insights(r: Report, cells: Cell[], before: Cell[] | null): Insight[] {
  const out: Insight[] = [], t = r.totals, p = r.previous
  if (!t.total) return out
  const span = r.range.days === 1 ? 'the day before' : `the previous ${r.range.days} days`

  if (p && p.total && p.activeDays >= Math.min(2, r.range.days)) {
    const change = t.total / p.total - 1
    if (Math.abs(change) >= 0.1) {
      const movers = [...r.agents.filter(x => x.previous !== null).map(x => ({ what: x.label, by: x.total - (x.previous ?? 0) })), ...r.projects.filter(x => x.id !== UNKNOWN).map(x => ({ what: `the ${x.label} project`, by: x.total - (x.previous ?? 0) }))]
        .sort((a, b) => (change > 0 ? b.by - a.by : a.by - b.by))
      const top = movers[0]
      out.push({
        id: 'change', tone: change > 0 ? 'up' : 'down',
        title: change >= 1 ? `Token use is ${(change + 1).toFixed(1)}× ${span}` : `Token use ${change > 0 ? 'rose' : 'fell'} ${fmtPct(Math.abs(change))} from ${span}`,
        detail: `${fmtTokens(t.total)} now, ${fmtTokens(p.total)} before.${top && Math.sign(top.by) === Math.sign(change) ? ` The largest single change was ${top.what}: ${top.by > 0 ? '+' : '−'}${fmtTokens(Math.abs(top.by))}.` : ''}`,
        how: 'Tokens in this range ÷ tokens in the period of equal length just before it, minus 1. If the range includes today, the earlier period stops at the same time of day. Shown from a 10% change, and only when the busiest agent has records from the start of the earlier period or before it.',
      })
    }
  }

  // Judge spikes per day, whatever interval the chart uses.
  const daily = new Map<string, number>(), dayModel = new Map<string, Map<string, number>>()
  for (const c of cells) {
    const d = dayOf(c.slot), n = cellTotal(c)
    bump(daily, d, n)
    let m = dayModel.get(d)
    if (!m) dayModel.set(d, m = new Map())
    bump(m, `${c.agent}|${projectOf(c)}`, n)
  }
  if (daily.size >= 7) {
    const values = [...daily.values()], mid = median(values), mad = 1.4826 * median(values.map(v => Math.abs(v - mid)))
    const spikes = ranked(daily).filter(([, v]) => v > mid + 3 * mad && v >= 2 * mid)
    if (spikes.length) {
      const [date, v] = spikes[0], [who, n] = ranked(dayModel.get(date)!)[0], cut = who.indexOf('|')
      const project = r.projects.find(x => x.id === who.slice(cut + 1)), agent = r.agents.find(x => x.id === who.slice(0, cut))
      out.push({
        id: 'spike', tone: 'warn', title: `${fmtDay(date)} was an unusual spike`,
        detail: `${fmtTokens(v)} tokens, ${(v / mid).toFixed(1)}× a typical active day. ${fmtPct(n / v)} came from ${agent?.label}${project && project.id !== UNKNOWN ? ` in ${project.label}` : ''}.${spikes.length > 1 ? ` ${spikes.length - 1} other ${spikes.length === 2 ? 'day' : 'days'} also stood out.` : ''}`,
        how: 'A day counts as a spike when it is at least twice the median active day and more than 3 scaled median absolute deviations above it. Needs 7 active days.',
      })
    }
  }

  if (before?.length && p?.total) {
    const old = new Map(r.models.map(m => [m.id, (m.previous ?? 0) / p.total]))
    const shift = r.models.filter(m => m.id !== UNKNOWN).map(m => ({ m, by: m.share - old.get(m.id)! })).sort((a, b) => b.by - a.by)[0]
    if (shift && shift.by >= 0.15) out.push({
      id: 'model-shift', tone: 'info', title: `More of your work now runs on ${shift.m.label}`,
      detail: `${fmtPct(shift.m.share)} of tokens, against ${fmtPct(old.get(shift.m.id)!)} in ${span}.`,
      how: 'The model whose share of tokens grew most against the previous period. Shown from 15 percentage points.',
    })
  }

  const rate = t.cacheHitRate, prior = p && hitRate(p)
  if (rate !== null && t.cacheRead) {
    const moved = prior !== null && prior !== undefined && Math.abs(rate - prior) >= 0.05
    out.push({
      id: 'cache', tone: moved ? (rate > prior! ? 'up' : 'down') : 'info', title: `${fmtPct(rate)} of prompt tokens came from cache`,
      detail: `${moved ? `${rate > prior! ? 'Up' : 'Down'} from ${fmtPct(prior!)} in ${span}. ` : ''}${t.cacheSavings > 0.01 ? `At API prices the cache lowered the estimate by ${fmtCost(t.cacheSavings)}.` : ''}`.trim() || 'No savings could be priced.',
      how: 'Cache reads ÷ (uncached input + cache reads + cache writes). Savings are the same calls priced with every prompt token at the plain input rate, minus the estimate.',
    })
  }

  if (t.expired >= 3 && t.expiredCost >= Math.max(0.5, t.cost * 0.01)) {
    const worst = [...r.projects].filter(x => x.id !== UNKNOWN).sort((a, b) => b.expiredCost - a.expiredCost)[0]
    out.push({
      id: 'expired', tone: 'warn', title: `Long pauses added about ${fmtCost(t.expiredCost)} in expired cache`,
      detail: `${t.expired} times, a session resumed after its prompt cache had run out, and ${fmtTokens(t.expiredTokens)} tokens were sent again at full price.${worst?.expiredCost ? ` Most of it was in ${worst.label} (${fmtCost(worst.expiredCost)}).` : ''}`,
      how: 'Counts calls that follow a pause longer than the cache lifetime (5 minutes, or 1 hour in sessions that pay for the longer one), read less than half of what the call before had cached, and send a prompt at least 80% as long. The cost is those tokens at the cache-write or input price, minus the cache-read price.',
    })
  }

  const priced = r.agents.filter(a => a.cost > 0 && a.unpriced < a.total * 0.1 && a.total >= t.total * 0.02 && a.calls >= 20)
  if (priced.length >= 2) {
    const per = priced.map(a => ({ a, v: a.cost / (a.total - a.unpriced) * 1e6 })).sort((x, y) => y.v - x.v), hi = per[0], lo = per.at(-1)!
    if (hi.v >= lo.v * 1.5) out.push({
      id: 'agent-cost', tone: 'info', title: `${hi.a.label} is the most expensive agent per token`,
      detail: `An estimated ${fmtCost(hi.v)} per million tokens, against ${fmtCost(lo.v)} for ${lo.a.label}. Models and cache use explain most of the gap.`,
      how: 'Estimated API-equivalent cost ÷ priced tokens, for agents with at least 20 calls, 2% of tokens and 90% of tokens priced.',
    })
  }

  if (r.agents.length >= 2 && r.agents[0].share < 0.995) {
    const [a, b] = r.agents
    out.push({
      id: 'agents', tone: 'info', title: `${a.label} leads with ${fmtPct(a.share)} of tokens`,
      detail: `${fmtTokens(a.total / a.sessions)} per session over ${a.sessions} sessions. ${b.label} follows with ${fmtPct(b.share)} and ${fmtTokens(b.total / b.sessions)} per session.`,
      how: 'Tokens per agent ÷ all tokens in the range, and ÷ the sessions that agent had in the range.',
    })
  }

  if (daily.size >= 7) {
    const byHour = Array.from({ length: 24 }, (_, h) => r.hours.reduce((n, d) => n + d[h], 0))
    const window = byHour.map((_, h) => byHour[h] + byHour[(h + 1) % 24] + byHour[(h + 2) % 24]), best = window.indexOf(Math.max(...window))
    const byDay = r.hours.map(d => d.reduce((a, b) => a + b, 0)), day = byDay.indexOf(Math.max(...byDay))
    out.push({
      id: 'rhythm', tone: 'info', title: `Your busiest hours are ${pad(best)}:00 to ${pad((best + 3) % 24)}:00`,
      detail: `${fmtPct(window[best] / t.total)} of tokens fall in that window. ${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][day]} is the heaviest day, with ${fmtPct(byDay[day] / t.total)}.`,
      how: 'The 3-hour window and the weekday with the most tokens, in this computer\'s time zone. Needs 7 active days.',
    })
  }

  const top = r.projects.find(x => x.id !== UNKNOWN)
  if (top && r.projects.length > 2 && top.share >= 0.25) out.push({
    id: 'project', tone: 'info', title: `${top.label} used ${fmtPct(top.share)} of tokens`,
    detail: `${fmtTokens(top.total)} over ${top.sessions} sessions${top.cost ? `, about ${fmtCost(top.cost)} at API prices` : ''}.`,
    how: 'Tokens in the project ÷ all tokens in the range. Shown from 25% when there are at least 3 projects.',
  })

  if (t.unpriced >= t.total * 0.01) {
    const missing = r.models.filter(m => m.unpriced).sort((a, b) => b.unpriced - a.unpriced)
    out.push({
      id: 'unpriced', tone: 'warn', title: `${fmtPct(t.unpriced / t.total)} of tokens have no known price`,
      detail: `They are left out of the cost estimate. Largest: ${missing.slice(0, 3).map(m => m.label).join(', ')}. You can set prices in config.json.`,
      how: 'Tokens whose model has no exact match in the price list, no price in config.json and no cost recorded by the agent.',
    })
  }
  return out
}

export type SessionSort = 'last' | 'total' | 'cost' | 'duration' | 'calls'
export interface SessionPage { count: number; sessions: Session[] }

/** Sessions with usage in the range. Their numbers cover only the filtered usage. */
export function listSessions(all: Cell[], f: Filters & { sort?: SessionSort; asc?: boolean; offset?: number; limit?: number; id?: string } = {}, now = Date.now()): SessionPage {
  const { from, to } = rangeOf(all, f, now), inRange = within(from, to), match = matches(f)
  const groups = new Map<string, { sum: Sum; agent: string; session: string; project: string | null; models: Map<string, number> }>()
  for (const c of all) {
    if (f.id ? sessionOf(c) !== f.id : !inRange(c) || !match(c)) continue
    const id = sessionOf(c)
    let g = groups.get(id)
    if (!g) groups.set(id, g = { sum: new Sum(), agent: c.agent, session: c.session, project: c.project, models: new Map() })
    g.sum.add(c)
    g.project ??= c.project
    bump(g.models, modelOf(c), cellTotal(c))
  }
  const links = findLaunches(all)
  const list = [...groups].map(([id, g]): Session => ({ ...g.sum.done(), id, agent: g.agent, project: g.project, first: g.sum.first, last: g.sum.last, models: ranked(g.models), launchedBy: links.get(id) }))
  const key: (s: Session) => number = { last: (s: Session) => s.last, total: (s: Session) => s.total, cost: (s: Session) => s.cost, duration: (s: Session) => s.last - s.first, calls: (s: Session) => s.calls }[f.sort ?? 'last']
  list.sort((a, b) => (f.asc ? key(a) - key(b) : key(b) - key(a)) || b.last - a.last)
  const offset = f.offset ?? 0
  return { count: list.length, sessions: list.slice(offset, offset + (f.limit ?? 50)) }
}

/** Usage of one session over time, for its detail view. */
export function sessionTimeline(all: Cell[], id: string): { slot: number; total: number; cost: number; output: number }[] {
  const slots = new Map<number, { total: number; cost: number; output: number }>()
  for (const c of all) if (sessionOf(c) === id) {
    const s = slots.get(c.slot) ?? { total: 0, cost: 0, output: 0 }
    slots.set(c.slot, { total: s.total + cellTotal(c), cost: s.cost + c.cost, output: s.output + c.output })
  }
  return [...slots].map(([slot, v]) => ({ slot, ...v }))
}

/**
 * Sessions that another agent session started. Both did their own model calls, so both are counted;
 * this only explains where the second one came from.
 */
export function findLaunches(all: Cell[]): Map<string, Launch> {
  interface Span { id: string; agent: string; session: string; project: string | null; first: number; last: number; exec: number }
  const spans = new Map<string, Span>(), byProject = new Map<string, Span[]>()
  for (const c of all) {
    const id = sessionOf(c), s = spans.get(id)
    if (!s) spans.set(id, { id, agent: c.agent, session: c.session, project: c.project, first: c.first, last: c.last, exec: c.exec })
    else { s.first = Math.min(s.first, c.first); s.last = Math.max(s.last, c.last); s.exec ||= c.exec; s.project ??= c.project }
  }
  for (const s of spans.values()) if (s.project) { const list = byProject.get(s.project); if (list) list.push(s); else byProject.set(s.project, [s]) }
  const out = new Map<string, Launch>()
  for (const [id, s] of spans) {
    // Claude Code gives every session a scratch folder that carries the session id.
    const uuid = /[/\\]claude-\d+[/\\].*?[/\\]([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[/\\]|$)/.exec(s.project ?? '')?.[1]
    if (uuid && uuid !== s.session && spans.has(`claude:${uuid}`)) {
      out.set(id, { confidence: 'certain', candidates: [{ agent: 'claude', session: uuid }], reason: 'It ran in the scratch folder of that Claude Code session.' })
      continue
    }
    if (!s.exec || !s.project) continue
    const near = byProject.get(s.project)!.filter(c => c !== s && !c.exec && c.first <= s.first && c.last + 3e5 >= s.first)
    if (near.length) out.set(id, {
      confidence: near.length === 1 ? 'likely' : 'unclear',
      candidates: near.map(c => ({ agent: c.agent, session: c.session })),
      reason: near.length === 1
        ? 'It was started by a command, not a person, while that session was the only one active in the same project.'
        : `It was started by a command, not a person, while ${near.length} sessions were active in the same project. The logs do not say which one.`,
    })
  }
  return out
}
