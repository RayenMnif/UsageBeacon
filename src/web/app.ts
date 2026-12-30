import {
  addDays, dateOf, fmtChange, fmtCost, fmtDay, fmtDuration, fmtPct, fmtTokens, hitRate, isDate, qualityNotes, tilde, UNKNOWN,
  type AgentInfo, type Interval, type Launch, type PlanValue, type Report, type Row, type Session, type SessionPage, type SessionSort, type SourceFile, type SourcePage, type Totals,
} from '../analytics.ts'
import type { Plan } from '../pricing.ts'
import type { Support } from '../types.ts'
import { calendar, fmtBucket, historyStrip, hourGrid, matrix, proportion, ranked, shades, spark, timeBars, trend, type Look, type Series } from './charts.ts'
import { dateField, icon, longDay, menu, monthGrid, picker, shut, type Icon } from './controls.ts'
import { h, hideTip, key, rove, svg, swap, withTip, type Child } from './dom.ts'

const PAGES = { overview: 'Overview', agents: 'Agents', models: 'Models', projects: 'Projects', sessions: 'Sessions', insights: 'Insights', settings: 'Settings' }
const TABS = { general: 'General', plans: 'Plans', sources: 'Data sources' }
type Page = keyof typeof PAGES
type Tab = keyof typeof TABS
type Kind = 'agent' | 'model' | 'project'
type By = Kind | 'type'
type Metric = 'tokens' | 'cost' | 'sessions' | 'calls' | 'agents'
type Show = Look | 'table'
interface State { page: Page; tab: Tab; days: number | null; from: string; to: string; agent: string[]; model: string[]; project: string[]; interval: Interval | ''; by: By; metric: Metric; show: Show | ''; id: string; sort: SessionSort; asc: boolean; offset: number }

const $ = (id: string) => document.getElementById(id)!
const today = () => dateOf(Date.now())
const n0 = (n: number) => Math.round(n).toLocaleString('en-US')
const fmtCount = (n: number) => (n < 1e4 ? n0(n) : fmtTokens(n))
const plural = (n: number, one: string, many = one + 's') => `${n0(n)} ${n === 1 ? one : many}`
const day = (ts: number) => longDay(dateOf(ts))
const when = (ts: number) => new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const brief = (d: string) => (d.slice(0, 4) === today().slice(0, 4) ? longDay(d).replace(/, \d+$/, '') : longDay(d))
const KINDS = ['agent', 'model', 'project'] as const

let state = readHash(), report: Report | undefined, live = false, problem = ''

/* State lives in the address, so a view can be bookmarked and the back button works. */
function readHash(): State {
  const [, page = '', query = ''] = /^#\/(\w*)\??(.*)$/.exec(location.hash) ?? [], q = new URLSearchParams(query)
  const from = q.get('from') ?? '', to = q.get('to') ?? '', days = q.get('days'), one = <T extends string>(k: string, list: T[], or: T) => (list.includes(q.get(k) as T) ? q.get(k) as T : or)
  const custom = isDate(from) || isDate(to)
  return {
    // Sources was a page of its own before it moved into Settings.
    page: page === 'sources' ? 'settings' : Object.hasOwn(PAGES, page) ? page as Page : 'overview', tab: page === 'sources' ? 'sources' : one('tab', Object.keys(TABS) as Tab[], 'general'),
    days: custom || days === 'all' ? null : Math.max(1, Math.min(36500, Math.floor(Number(days)) || 30)), from: isDate(from) ? from : '', to: isDate(to) ? to : '',
    agent: q.getAll('agent'), model: q.getAll('model'), project: q.getAll('project'),
    interval: one<Interval | ''>('interval', ['day', 'week', 'month'], ''), by: one<By>('by', ['agent', 'model', 'project', 'type'], 'agent'), metric: one<Metric>('metric', ['tokens', 'cost', 'sessions', 'calls', 'agents'], 'tokens'), show: one<Show | ''>('show', ['area', 'bars', 'lines', 'table'], ''),
    id: q.get('id') ?? '', sort: one<SessionSort>('sort', ['last', 'total', 'cost', 'duration', 'calls'], 'last'), asc: q.has('asc'), offset: Math.max(0, Math.floor(Number(q.get('offset'))) || 0),
  }
}
function href(change: Partial<State>): string {
  const s = { ...state, ...change }, q = new URLSearchParams()
  if (change.page && change.page !== state.page || change.id !== undefined) Object.assign(s, { offset: 0, id: change.id ?? '' })
  if (s.page === 'settings' && s.tab !== 'general') q.set('tab', s.tab)
  if (s.from || s.to) { if (s.from) q.set('from', s.from); if (s.to) q.set('to', s.to) } else if (s.days === null) q.set('days', 'all'); else if (s.days !== 30) q.set('days', String(s.days))
  for (const k of KINDS) for (const v of s[k]) q.append(k, v)
  if (s.interval) q.set('interval', s.interval)
  if (s.by !== 'agent') q.set('by', s.by)
  if (s.metric !== 'tokens') q.set('metric', s.metric)
  if (s.show) q.set('show', s.show)
  if (s.page === 'sessions') { if (s.id) q.set('id', s.id); if (s.sort !== 'last') q.set('sort', s.sort); if (s.asc) q.set('asc', ''); if (s.offset) q.set('offset', String(s.offset)) }
  return `#/${s.page}${q.size ? `?${q}` : ''}`
}
const go = (change: Partial<State>) => { location.hash = href(change) }
function params(extra: Record<string, string> = {}): string {
  const q = new URLSearchParams(extra)
  if (state.days !== null) { q.set('from', addDays(today(), 1 - state.days)); q.set('to', today()) } else { if (state.from) q.set('from', state.from); if (state.to) q.set('to', state.to) }
  for (const k of KINDS) for (const v of state[k]) q.append(k, v)
  if (state.interval) q.set('interval', state.interval)
  return q.toString()
}
const filtered = () => KINDS.some(k => state[k].length)
const onlyDates = (from: string, to: string) => go({ from, to, days: null, offset: 0 })
async function api<T>(path: string): Promise<T> {
  const res = await fetch(path), body = await res.json()
  if (!res.ok) throw new Error(body.error)
  return body
}

/* Colors stay with the thing they name: a filter never repaints what is still on screen. */
const SHOWN = 7
const slots: Record<Kind, Map<string, number>> = { agent: new Map(), model: new Map(), project: new Map() }
const rowsOf = (r: Report, kind: Kind) => ({ agent: r.agents, model: r.models, project: r.projects })[kind]
function assignColors(r: Report) {
  const all = { agent: r.options.agents, model: r.options.models, project: r.options.projects }
  for (const kind of KINDS) {
    const map = slots[kind]
    // The options are in order of all use, whatever dates are selected, so a reload gives the same colors.
    if (!map.size) all[kind].filter(([id]) => id !== UNKNOWN).slice(0, 8).forEach(([id], i) => map.set(id, i + 1))
    const shown = rowsOf(r, kind).filter(x => x.id !== UNKNOWN).slice(0, SHOWN).map(x => x.id)
    const used = new Set(shown.flatMap(id => map.get(id) ?? []))
    for (const id of shown) if (!map.has(id)) {
      const free = Array.from({ length: 8 }, (_, i) => i + 1).find(i => !used.has(i))!
      for (const [other, slot] of map) if (slot === free) map.delete(other)
      map.set(id, free)
      used.add(free)
    }
  }
}
const color = (kind: Kind, id: string) => { const s = slots[kind].get(id); return s ? `var(--s${s})` : 'var(--other)' }
const TYPES: [string, 'input' | 'output' | 'cacheRead' | 'cacheWrite', string][] = [['Cache reads', 'cacheRead', 'var(--s1)'], ['Cache writes', 'cacheWrite', 'var(--s4)'], ['Uncached input', 'input', 'var(--s3)'], ['Output', 'output', 'var(--s2)']]

/* Shared pieces */
const link = (text: string, to: Partial<State>, cls = 'link') => h('a', { href: href(to), class: cls }, text)
/** A titled part of a page. Several of them in one `block` share a frame. */
const cell = (title: string, note: Child, ...body: Child[]) => h('section', { class: 'cell' }, h('header', null, h('h2', null, title), note && h('p', { class: 'note' }, note)), body)
const withLink = (el: HTMLElement, ...extra: Child[]) => { el.querySelector('header')!.append(h('div', { class: 'aside' }, extra)); return el }
const block = (cls: string, ...cells: Child[]) => h('div', { class: `block ${cls}` }, cells)
const choice = <T extends string>(label: string, options: [T, string, Icon?][], value: T, pick: (v: T) => void) =>
  h('div', { class: 'choice', role: 'group', 'aria-label': label }, options.map(([v, text, i]) => { const b = h('button', { type: 'button', 'aria-pressed': String(v === value), 'aria-label': i && text, onclick: () => pick(v) }, i ? icon(i) : text); return i ? withTip(b, () => [text]) : b }))
const hint = <T extends HTMLElement>(el: T, text?: string) => (text ? withTip(el, () => [text]) : el)
const exact = (n: number) => withTip(h('span', null, fmtTokens(n)), () => [`${n0(n)} tokens`])
/** Usage without a known price is never shown as free. */
const cost = (t: Pick<Totals, 'cost' | 'unpriced' | 'total'>) => {
  if (!t.unpriced) return h('span', null, fmtCost(t.cost))
  if (t.unpriced >= t.total) return withTip(h('span', { class: 'muted' }, 'No price'), () => ['No known price for these models.'])
  return withTip(h('span', null, fmtCost(t.cost), h('sup', { class: 'flag', 'aria-label': 'incomplete' }, '+')), () => [`${fmtTokens(t.unpriced)} tokens have no known price and are not included.`])
}
const meter = (part: number, text: Child, c = 'var(--other)') => h('span', { class: 'meter' }, h('i', { style: { '--w': `${Math.max(part ? 1 : 0, part * 100)}%`, '--c': c } }), h('span', null, text))
function empty(r: Report) {
  const any = !!r.range.first
  return h('div', { class: 'block blank' }, icon(any ? 'calendar' : 'agents'), h('h2', null, any ? 'No usage here' : 'No usage found yet'),
    h('p', null, any ? filtered() ? 'Nothing matches these dates and filters together.' : 'No agent was used in these dates.' : 'Use any supported agent on this computer and this page fills up by itself.'),
    h('div', { class: 'actions' }, any && filtered() && h('button', { type: 'button', class: 'button', onclick: () => go({ agent: [], model: [], project: [], offset: 0 }) }, 'Clear filters'),
      any && (state.days !== null || state.from || state.to) && h('button', { type: 'button', class: 'button', onclick: () => go({ days: null, from: '', to: '', offset: 0 }) }, 'Show all time'),
      !any && link('See where UsageBeacon looked', { page: 'settings', tab: 'sources' }, 'button')))
}

interface Col<T> { id: string; label: string; num?: boolean; /** Left out where the panel is narrow. */ extra?: boolean; hint?: string; cell: (r: T) => Node | string; by?: (r: T) => number | string }
const sorts = new Map<string, { id: string; asc: boolean }>()
function table<T>(name: string, cols: Col<T>[], rows: T[], o: { sort?: { id: string; asc: boolean }; onSort?: (id: string) => void } = {}) {
  const box = h('div', { class: 'scroll' }), cls = (c: Col<T>) => `${c.num ? 'num' : ''} ${c.extra ? 'extra' : ''}`
  const draw = () => {
    const sort = o.sort ?? sorts.get(name), col = !o.sort && sort ? cols.find(c => c.id === sort.id) : undefined
    const list = col?.by ? [...rows].sort((a, b) => { const x = col.by!(a), y = col.by!(b); return (x < y ? -1 : x > y ? 1 : 0) * (sort!.asc ? 1 : -1) }) : rows
    swap(box, h('table', { class: 'data' },
      h('thead', null, h('tr', null, cols.map(c => h('th', { class: cls(c), scope: 'col', 'aria-sort': sort?.id === c.id ? (sort.asc ? 'ascending' : 'descending') : undefined },
        hint(c.by ? h('button', { type: 'button', onclick: () => { if (o.onSort) return o.onSort(c.id); const s = sorts.get(name); sorts.set(name, { id: c.id, asc: s?.id === c.id ? !s.asc : typeof c.by!(rows[0]) === 'string' }); draw() } }, c.label, icon('down')) : h('span', null, c.label), c.hint))))),
      h('tbody', null, list.map(r => {
        const row = h('tr', null, cols.map((c, i) => h(i ? 'td' : 'th', { class: cls(c), scope: i ? undefined : 'row' }, c.cell(r)))), to = row.querySelector<HTMLAnchorElement>('th a')
        // The link is what a keyboard reaches. A mouse may use the whole row.
        if (to) { row.className = 'go'; row.addEventListener('click', e => { if (!(e.target as Element).closest('a, button') && !getSelection()!.toString()) to.click() }) }
        return row
      }))))
  }
  draw()
  return box
}
const named = (kind: Kind, r: Row) => h('span', { class: 'named' }, key(color(kind, r.id)), hint(link(r.label, { page: 'overview', [kind]: [r.id] }, ''), r.id !== r.label ? r.id : undefined))
const mix = (kind: Kind, list: [string, number][], label: (id: string) => string) => withTip(h('span', { class: 'mix' }, list.slice(0, 1).map(([id]) => h('span', null, key(color(kind, id)), label(id))), list.length > 1 && h('span', { class: 'muted' }, `+${list.length - 1}`)),
  () => [h('table', null, list.slice(0, 12).map(([id, n]) => h('tr', null, h('td', null, fmtTokens(n)), h('td', null, label(id)))))])
const label = (r: Report, list: 'agents' | 'models' | 'projects') => { const m = new Map(r.options[list]); return (id: string) => m.get(id) ?? id }

/* The main chart */
const FMT: Record<Metric, (n: number) => string> = { tokens: fmtTokens, cost: fmtCost, sessions: fmtCount, calls: fmtCount, agents: fmtCount }
const NAMES: Record<Metric, string> = { tokens: 'Tokens', cost: 'Estimated cost', sessions: 'Active sessions', calls: 'Model calls', agents: 'Active agents' }
function chartSeries(r: Report, by: By, metric: Metric): Series[] {
  // One measure without parts is plain use over time, which is always amber.
  if (metric !== 'tokens' && metric !== 'cost') return [{ id: metric, label: NAMES[metric], color: 'var(--lamp)', values: r.series.map(p => (metric === 'agents' ? Object.keys(p.byAgent).length : p[metric])) }]
  if (by === 'type') return TYPES.map(([label, id, c]) => ({ id, label, color: c, values: r.series.map(p => p[id]) }))
  const at = metric === 'cost' ? 1 : 0, field = ({ agent: 'byAgent', model: 'byModel', project: 'byProject' } as const)[by], rows = rowsOf(r, by)
  const shown = rows.filter(x => slots[by].has(x.id)).slice(0, SHOWN).sort((a, b) => slots[by].get(a.id)! - slots[by].get(b.id)!)
  const list = shown.map(x => ({ id: x.id, label: x.label, color: color(by, x.id), values: r.series.map(p => p[field][x.id]?.[at] ?? 0) }))
  const rest = r.series.map((p, i) => Math.max(0, (at ? p.cost : p.total) - list.reduce((t, s) => t + s.values[i], 0)))
  if (rows.length > shown.length) list.push({ id: '', label: rows.length - shown.length === 1 ? rows.find(x => !shown.includes(x))!.label : `${rows.length - shown.length} others`, color: 'var(--other)', values: rest })
  return list
}
const total = (s: Series) => s.values.reduce<number>((t, v) => t + (v ?? 0), 0)
const hidden = new Set<string>()
/** Usage over time. `kind` fixes what it is split by, on the page about that kind. */
function mainChart(r: Report, kind?: Kind) {
  const parts = state.metric === 'tokens' || state.metric === 'cost', metric = kind && !parts ? 'tokens' : state.metric, by = kind ?? (state.by === 'type' && metric === 'cost' ? 'agent' : state.by), split = !!kind || parts
  const dates = r.series.map(p => p.date), fmt = FMT[metric], box = h('div')
  if (r.range.days === 1 && !kind) {
    // One day has no trend, but its hours do.
    const hours = r.hours.reduce((sum, d) => sum.map((v, i) => v + d[i])), hour = (i: number) => `${String(i).padStart(2, '0')}:00`
    return h('div', { class: 'lead' }, h('p', { class: 'note' }, 'Tokens by hour'), trend(hours.map(() => dates[0]), [{ id: 'hours', label: 'Tokens', color: 'var(--lamp)', values: hours }], { fmt: fmtTokens, interval: 'day', look: 'bars', label: 'Tokens by hour', name: (i, short) => (short ? hour(i) : `${hour(i)} to ${hour(i + 1)}`) }))
  }
  const all = chartSeries(r, by, metric), show: Show = state.show || (dates.length <= 45 ? 'bars' : 'area'), open = r.range.to === today()
  const end = (d: string) => { const last = r.range.interval === 'day' ? d : r.range.interval === 'week' ? addDays(d, 6) : addDays(`${addDays(`${d.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1); return last > r.range.to ? r.range.to : last }
  const before = r.previous && r.range.interval === 'day' && show !== 'lines' && (metric === 'tokens' ? r.previous.total : metric === 'cost' ? r.previous.cost : metric === 'calls' ? r.previous.calls : 0) / r.range.days
  const draw = () => {
    const shown = all.filter(s => !hidden.has(`${by}:${s.id}`)), list = shown.length ? shown : all
    const chart = show === 'table'
      ? table('main', [{ id: 'date', label: 'Date', cell: i => fmtBucket(dates[i], r.range.interval) }, ...list.map((s): Col<number> => ({ id: s.id, label: s.label, num: true, cell: i => fmt(s.values[i]!) }))], dates.map((_, i) => i).reverse())
      : trend(dates, list, { fmt, interval: r.range.interval, look: show, open, whole: !split, label: `${NAMES[metric]} over time`, level: before && shown.length === all.length ? before : undefined, pick: (a, b) => onlyDates(dates[a] < r.range.from ? r.range.from : dates[a], end(dates[b])) })
    const dim = (id?: string) => { for (const g of chart.querySelectorAll<SVGElement>('.series')) g.classList.toggle('dim', id !== undefined && g.dataset.id !== id) }
    swap(box, all.length > 1 || before ? h('div', { class: 'legend' }, all.length > 1 && all.map(s => h('button', { type: 'button', 'aria-pressed': String(list.includes(s)), onpointerenter: () => dim(s.id), onpointerleave: () => dim(), onclick: () => { const k = `${by}:${s.id}`; if (!hidden.delete(k)) hidden.add(k); draw() } }, key(s.color), s.label, h('span', null, fmt(total(s))))), before && show !== 'table' && hint(h('span', null, key('var(--muted)', 'broken'), 'Average before', h('span', { class: 'muted' }, fmt(before))), `The average day in ${compared(r).slice(14)}`)) : '', chart)
  }
  draw()
  return h('div', { class: 'lead' },
    h('div', { class: 'controls' },
      kind ? choice<Metric>('Measure', [['tokens', 'Tokens'], ['cost', 'Estimated cost']], metric, v => go({ metric: v }))
        : split && choice<By>('Group by', [['agent', 'Agents'], ['model', 'Models'], ['project', 'Projects'], ...(metric === 'tokens' ? [['type', 'Token types'] as [By, string]] : [])], by, v => go({ by: v })),
      choice<Interval>('Interval', [['day', 'Day'], ['week', 'Week'], ['month', 'Month']], r.range.interval, v => go({ interval: v })),
      choice<Show>('Show as', [['bars', 'Bars', 'bars'], ['area', 'Area', 'area'], ...(all.length > 1 ? [['lines', 'Lines, to compare', 'lines'] as [Show, string, Icon]] : []), ['table', 'Table', 'table']], show, v => go({ show: v }))),
    box)
}
/** Empty for a single day, which has no trend. */
const small = (r: Report, label: string, c: string, value: (t: Totals) => number | null, fmt = fmtTokens, max?: number) =>
  r.series.length > 1 && trend(r.series.map(p => p.date), [{ id: label, label, color: c, values: r.series.map(value) }], { fmt, interval: r.range.interval, height: 168, label, max, open: r.range.to === today() })

/* Pages */
const compared = (r: Report) => (r.previous ? `Compared with the ${r.range.days === 1 ? 'day' : `${n0(r.range.days)} days`} before` : '')
function kpis(r: Report) {
  const t = r.totals, p = r.previous, found = r.meta.agents.filter(a => a.quality).length, from = (fmt: (n: number) => string, now: number, before?: number) => { const c = fmtChange(now, p && before); return c && hint(h('span', null, h('b', null, c), before ? ` from ${fmt(before)}` : ''), compared(r)) }
  const list: [Metric, string, Child][] = [
    ['tokens', fmtTokens(t.total), from(fmtTokens, t.total, p?.total)], ['cost', t.total && t.unpriced >= t.total ? 'No price' : fmtCost(t.cost), from(fmtCost, t.cost, p?.cost) || 'At API prices, not a bill'],
    ['sessions', n0(t.sessions), from(n0, t.sessions, p?.sessions)], ['calls', fmtCount(t.calls), from(fmtCount, t.calls, p?.calls)], ['agents', n0(r.agents.length), found > 0 && `of ${found} found here`],
  ]
  return h('div', { class: 'kpis', role: 'group', 'aria-label': 'Show in the chart' }, list.map(([id, value, note]) =>
    h('button', { type: 'button', 'aria-pressed': String(state.metric === id), onclick: () => go({ metric: id }) }, h('span', null, id === 'sessions' ? 'Sessions' : NAMES[id]), h('strong', null, value), h('small', null, note))))
}
const stats = (items: [label: string, value: Child, note?: Child][]) => h('dl', { class: 'kpis' }, items.map(([label, value, note]) => h('div', null, h('dt', null, label), h('dd', null, h('strong', null, value)), h('dd', null, h('small', null, note ?? '')))))
function top(r: Report, kind: Kind, title: string, page: Page) {
  const byCost = state.metric === 'cost', rows = [...rowsOf(r, kind)].sort((a, b) => (byCost ? b.cost - a.cost : 0)).slice(0, 6), n = rowsOf(r, kind).length
  return withLink(cell(title, null, ranked(rows.map(x => ({
    label: x.label, value: byCost ? x.cost : x.total, text: byCost ? x.unpriced >= x.total ? 'No price' : fmtCost(x.cost) : fmtTokens(x.total), sub: byCost ? r.totals.cost ? fmtPct(x.cost / r.totals.cost) : '' : fmtPct(x.share), color: color(kind, x.id), href: href({ [kind]: [x.id] }),
    tip: () => [h('b', null, x.id), h('table', null, [[fmtTokens(x.total), 'Tokens'], [x.unpriced >= x.total ? 'None' : fmtCost(x.cost), 'Estimated cost'], [n0(x.sessions), 'Sessions'], [fmtChange(x.total, x.previous), 'Change in tokens']].filter(([v]) => v).map(([v, l]) => h('tr', null, h('td', null, v), h('td', null, l))))],
  })))), link(n > 6 ? `All ${n0(n)}` : 'Details', { page }))
}
const TONES: Record<Report['insights'][number]['tone'], Icon> = { up: 'up', down: 'fall', info: 'info', warn: 'warn' }
const insightItem = (r: Report, i: Report['insights'][number], full: boolean) => h('li', { class: i.tone }, h('span', { class: 'tone' }, icon(TONES[i.tone])), h('div', null, h('h3', null, i.title), h('p', null, i.detail), full && [insightLink(r, i.id), h('details', null, h('summary', null, 'How this is worked out', icon('down')), h('p', null, i.how))]))
function insightLink(r: Report, id: string) {
  if (id === 'spike') { const top = r.calendar.filter(d => d.date >= r.range.from && d.date <= r.range.to).reduce((a, b) => (b.total > a.total ? b : a)); return link(`Show ${fmtDay(top.date)}`, { page: 'overview', from: top.date, to: top.date, days: null }) }
  const to: Record<string, [string, Partial<State>]> = { 'model-shift': ['Compare models', { page: 'models' }], unpriced: ['See models without a price', { page: 'models' }], expired: ['See the longest sessions', { page: 'sessions', sort: 'duration', asc: false }], 'agent-cost': ['Compare agents', { page: 'agents' }], agents: ['Compare agents', { page: 'agents' }], project: ['Compare projects', { page: 'projects' }] }
  return to[id] && link(...to[id])
}
/** The four kinds of tokens as one bar, and as rows. */
const breakdown = (t: Totals, r?: Report) => [
  proportion('Tokens by type', TYPES.map(([label, id, c]) => ({ label, value: t[id], text: fmtTokens(t[id]), color: c }))),
  h('table', { class: 'mini' }, h('tbody', null, TYPES.map(([label, id, c]) => h('tr', null, h('th', { scope: 'row' }, h('span', { class: 'named' }, key(c), label)), r && h('td', null, spark(r.series.map(p => p[id]), c)), h('td', { class: 'num muted' }, t.total ? fmtPct(t[id] / t.total) : ''), h('td', { class: 'num' }, exact(t[id]))))))]
function runningCost(r: Report) {
  const t = r.totals
  let sum = 0
  // A plan covers every model and project, so its price says nothing about some of them.
  const plans = state.model.length || state.project.length ? 0 : r.plans.reduce((s, x) => s + x.share, 0)
  return cell('Running cost', 'What the same usage would cost at public API prices. An estimate, not a bill.',
    trend(r.series.map(p => p.date), [{ id: 'sum', label: 'Estimated cost so far', color: 'var(--lamp)', values: r.series.map(p => (sum += p.cost)) }], { fmt: fmtCost, interval: r.range.interval, height: 168, label: 'Estimated cost, added up' }),
    h('ul', { class: 'facts' }, t.unpriced > 0 && h('li', null, `${fmtTokens(t.unpriced)} tokens have no known price and are left out.`), plans > 0 && h('li', null, `Your plans cost about ${fmtCost(plans)} for these dates.`), t.recorded > 0 && h('li', null, `Agents recorded ${fmtCost(t.recorded)} in charges themselves.`)))
}
function promptCache(r: Report) {
  const t = r.totals, rate = hitRate(t)
  return cell('Prompt cache', rate === null ? 'No prompt tokens in these dates.' : `${fmtPct(rate)} of prompt tokens were read from cache${t.cacheSavings > 0.01 ? `, which lowered the estimate by about ${fmtCost(t.cacheSavings)}` : ''}.`,
    small(r, 'Read from cache', 'var(--s1)', x => { const y = hitRate(x); return y === null ? null : y * 100 }, v => `${Math.round(v)}%`, 100),
    h('ul', { class: 'facts' }, h('li', null, t.expired ? `${plural(t.expired, 'time')}, a session resumed after its cache had expired and sent ${fmtTokens(t.expiredTokens)} tokens again, adding about ${fmtCost(t.expiredCost)}.` : 'No session had to resend an expired cache.')))
}
function overview(r: Report) {
  if (!r.totals.total) return [empty(r)]
  return [
    block('hero', h('div', null, kpis(r), mainChart(r)),
      withLink(cell('What stands out', null, r.insights.length ? h('ul', { class: 'insights' }, r.insights.slice(0, 4).map(i => insightItem(r, i, false))) : h('p', { class: 'note' }, 'Nothing unusual in these dates.')), r.insights.length > 4 && link(`All ${r.insights.length}`, { page: 'insights' }))),
    block('three', top(r, 'agent', 'Agents', 'agents'), top(r, 'model', 'Models', 'models'), top(r, 'project', 'Projects', 'projects')),
    block('three', cell('Kinds of tokens', r.range.days > 1 ? `${fmtTokens(r.totals.total / Math.max(1, r.totals.activeDays))} on a typical active day, ${r.totals.activeDays} of ${n0(r.range.days)} days active.` : null, breakdown(r.totals, r.series.length > 1 ? r : undefined)), promptCache(r), runningCost(r)),
    block('wide', cell('Every day', 'Select a day to see only that day.', calendar(r.calendar, d => onlyDates(d, d), fmtCost)), cell('Time of day', 'By weekday and hour, in this computer\'s time zone.', hourGrid(r.hours))),
  ]
}

const common = (kind: Kind): Col<Row>[] => [
  { id: 'total', label: 'Tokens', num: true, by: r => r.total, cell: r => exact(r.total) },
  { id: 'share', label: 'Share', num: true, by: r => r.share, cell: r => meter(r.share, fmtPct(r.share), color(kind, r.id)) },
  { id: 'change', label: 'Change', num: true, hint: 'Against the period of equal length just before.', by: r => (r.previous === null ? -1 : r.previous ? r.total / r.previous : Infinity), cell: r => fmtChange(r.total, r.previous) },
  { id: 'cost', label: 'Estimated cost', num: true, hint: 'At public API prices. Not a bill.', by: r => r.cost, cell: r => cost(r) },
  { id: 'sessions', label: 'Sessions', num: true, by: r => r.sessions, cell: r => n0(r.sessions) },
  { id: 'per', label: 'Per session', num: true, hint: 'Tokens per session', by: r => r.total / r.sessions, cell: r => fmtTokens(r.total / r.sessions) },
  { id: 'cache', label: 'From cache', num: true, hint: 'Share of prompt tokens read from cache', by: r => hitRate(r) ?? -1, cell: r => { const x = hitRate(r); return x === null ? '' : fmtPct(x) } },
  { id: 'expired', label: 'Cache misses', num: true, hint: 'Estimated cost of prompts sent again because the cache expired during a pause', by: r => r.expiredCost, cell: r => (r.expired ? withTip(h('span', null, r.expiredCost ? fmtCost(r.expiredCost) : plural(r.expired, 'miss', 'misses')), () => [`${plural(r.expired, 'expired cache')}, ${fmtTokens(r.expiredTokens)} tokens sent again`]) : h('span', { class: 'muted' }, 'None')) },
]
const trendCol = (kind: Kind): Col<Row> => ({ id: 'trend', label: 'Trend', extra: true, cell: x => spark(x.trend, color(kind, x.id)) })
const byAgents = (r: Report): Col<Row> => ({ id: 'agents', label: 'Agents', cell: x => mix('agent', x.agents, label(r, 'agents')) })
/** The same rows by three measures, so a cheap one that is used a lot does not look like an expensive one. */
function shares(r: Report, kind: Kind) {
  const rows = rowsOf(r, kind), lead = rows.filter(x => slots[kind].has(x.id)).slice(0, SHOWN), rest = rows.filter(x => !lead.includes(x)), others = rest.length === 1 ? rest[0].label : `${rest.length} others`
  const line = (name: string, value: (x: Row) => number, fmt: (n: number) => string) => [h('span', null, name), proportion(name, [...lead.map(x => ({ label: x.label, value: value(x), text: fmt(value(x)), color: color(kind, x.id) })), { label: others, value: rest.reduce((t, x) => t + value(x), 0), text: fmt(rest.reduce((t, x) => t + value(x), 0)), color: 'var(--other)' }])]
  return [h('div', { class: 'shares' }, line('Tokens', x => x.total, fmtTokens), line('Estimated cost', x => x.cost, fmtCost), line('Output', x => x.output, fmtTokens), line('Sessions', x => x.sessions, fmtCount)),
    h('div', { class: 'legend' }, lead.map(x => h('span', null, key(color(kind, x.id)), x.label)), rest.length > 0 && h('span', null, key('var(--other)'), others))]
}
const rates = (rows: Row[], kind: Kind) => ranked(rows.map(x => ({ x, rate: x.cost / Math.max(1, x.total - x.unpriced) * 1e6 })).filter(v => v.rate > 0).sort((a, b) => b.rate - a.rate).slice(0, 8).map(({ x, rate }) => ({ label: x.label, value: rate, text: fmtCost(rate), color: color(kind, x.id), href: href({ [kind]: [x.id] }) })))
/** The page about one kind of thing: its chart, its table, then what is special about it. */
const kindPage = (r: Report, kind: Kind, cols: Col<Row>[], ...rest: Child[]) => (!r.totals.total ? [empty(r)] : [
  r.series.length > 1 && block('', mainChart(r, kind)),
  block('', table(kind, [{ id: 'name', label: PAGES[state.page].slice(0, -1), by: x => x.label.toLowerCase(), cell: x => named(kind, x) }, trendCol(kind), ...common(kind).filter(c => c.id !== 'change' || r.previous), ...cols], rowsOf(r, kind))), rest])

function agentsPage(r: Report) {
  const models = r.models.slice(0, 8)
  return kindPage(r, 'agent', [{ id: 'models', label: 'Models', cell: x => mix('model', x.models, label(r, 'models')) }],
    r.agents.length > 1 && block('two', cell('How they compare', 'The same agents by four measures.', shares(r, 'agent')), cell('Cost per million tokens', 'Everything counted, cache reads included. A low number mostly means a well used cache.', rates(r.agents, 'agent'))),
    block('', cell('Which agent used which model', r.models.length > 8 ? 'Tokens, for the 8 most used models.' : 'Tokens', matrix('Agent', models.map(m => m.label), r.agents.map(a => ({ name: h('span', { class: 'named' }, key(color('agent', a.id)), a.label), cells: models.map(m => a.models.find(([id]) => id === m.id)?.[1] ?? 0) }))))),
    block('', planValue(r)), launchSection(r))
}
function planValue(r: Report) {
  const names = label(r, 'agents'), plans = r.meta.plans.length
  const row = (v: PlanValue) => {
    const max = Math.max(v.share, v.cost, 0.01), bar = (n: number, c: string, text: string) => [h('span', null, text), h('span', { class: 'track' }, h('i', { style: { width: `${Math.max(0.4, n / max * 100)}%`, '--c': c } })), h('b', null, fmtCost(n))]
    return h('li', null, h('h3', null, `${v.name} for ${names(v.agent)}`, h('span', { class: 'muted' }, ` ${fmtCost(v.price)} a month`)),
      h('div', { class: 'pairs' }, bar(v.share, 'var(--other)', `Plan price for ${plural(v.days, 'day')}`), bar(v.cost, color('agent', v.agent), 'Same usage at API prices')),
      h('p', { class: 'note' }, v.share && v.cost ? `API prices would come to ${(v.cost / v.share).toFixed(1)}× the plan.` : '', v.unpriced ? ` ${fmtTokens(v.unpriced)} tokens have no known price and are not counted.` : ''))
  }
  return withLink(cell('What your plans get you', r.plans.length ? 'The price of a plan next to the same usage at API prices. Use outside these agents is not counted.' : plans ? 'None of your plans cover the selected dates and agents.' : 'Logs do not say what you pay. Add your plan, and this compares its price with the same usage at API prices.',
    r.plans.length > 0 && h('ul', { class: 'plans' }, r.plans.map(row))), link(plans ? 'Edit plans' : 'Add a plan', { page: 'settings', tab: 'plans' }))
}
const CONFIDENCE: Record<Launch['confidence'], string> = { certain: 'Certain', likely: 'Likely', unclear: 'Unclear, several sessions fit' }
function launchSection(r: Report) {
  const names = label(r, 'agents'), mirrored = r.meta.duplicates.filter(d => d.reason === 'also logged by Claude Code')
  if (!r.launches.length && !mirrored.length) return null
  return block('', cell('Agents started by other agents', 'Both sides made their own model calls, so both are counted. The link only shows where a session came from.',
    mirrored.length > 0 && h('p', { class: 'note' }, mirrored.map(d => `${plural(d.calls, 'call')} (${fmtTokens(d.tokens)} tokens) in ${names(d.agent)} logs also appear in Claude Code logs. They are counted once, under Claude Code.`).join(' ')),
    r.launches.length > 0 && table('launches', [
      { id: 'from', label: 'Started by', cell: x => x.from.split(',').map(names).join(' or ') }, { id: 'to', label: 'Agent', cell: x => names(x.to) }, { id: 'confidence', label: 'Match', cell: x => CONFIDENCE[x.confidence] },
      { id: 'sessions', label: 'Sessions', num: true, cell: x => n0(x.sessions) }, { id: 'total', label: 'Tokens', num: true, cell: x => exact(x.total) }, { id: 'cost', label: 'Estimated cost', num: true, cell: x => fmtCost(x.cost) },
    ], r.launches)))
}

const fmtPrice = (n: number) => `$${+n.toFixed(4)}`
function modelsPage(r: Report) {
  const matched = new Map<string, Report['meta']['pricing']['matched'][number]>()
  for (const m of r.meta.pricing.matched) for (const row of r.models) if (row.id === m.model || (!matched.has(row.id) && m.key && m.model.toLowerCase().includes(row.id))) matched.set(row.id, m)
  const used = r.models.filter(m => matched.get(m.id)?.key), prices = (id: string, pick: 'input' | 'output' | 'cacheRead') => h('span', { class: 'lines' }, matched.get(id)!.prices.map(p => h('span', null, fmtPrice(p[pick]))))
  return kindPage(r, 'model', [byAgents(r)],
    r.models.length > 1 && block('two', cell('How they compare', 'The same models by four measures.', shares(r, 'model')), cell('Cost per million tokens', 'The average at API prices, with your own mix of input, output and cache.', rates(r.models, 'model'))),
    used.length > 0 && block('', withLink(cell('Prices used', `US dollars per million tokens. Each call is priced at the rate on its own date. The list is ${r.meta.pricing.source}, dated ${day(Date.parse(r.meta.pricing.updated))}.`,
      table('prices', [
        { id: 'model', label: 'Model', cell: x => h('span', { class: 'named' }, key(color('model', x.id)), x.label) }, { id: 'key', label: 'Priced as', cell: x => matched.get(x.id)!.key! },
        { id: 'since', label: 'From', cell: x => h('span', { class: 'lines muted' }, matched.get(x.id)!.prices.map((p, i) => h('span', null, i ? day(p.since) : 'The start'))) },
        { id: 'input', label: 'Input', num: true, cell: x => prices(x.id, 'input') }, { id: 'output', label: 'Output', num: true, cell: x => prices(x.id, 'output') }, { id: 'cached', label: 'From cache', num: true, cell: x => prices(x.id, 'cacheRead') },
      ], used)), link('Set your own', { page: 'settings', tab: 'general' }))))
}
function projectsPage(r: Report) {
  const rows = r.projects.slice(0, 12), agents = r.agents.slice(0, 8)
  return kindPage(r, 'project', [byAgents(r), { id: 'last', label: 'Last used', num: true, by: x => x.last, cell: x => withTip(h('span', null, brief(dateOf(x.last))), () => [when(x.last)]) }],
    r.projects.length > 1 && block('two', cell('How they compare', 'The same projects by four measures.', shares(r, 'project')), cell('Estimated cost by project', 'At public API prices.', ranked(r.projects.filter(p => p.cost > 0).sort((a, b) => b.cost - a.cost).slice(0, 10).map(p => ({ label: p.label, tip: p.id !== p.label ? () => [p.id] : undefined, value: p.cost, text: fmtCost(p.cost), sub: fmtPct(p.cost / r.totals.cost), color: color('project', p.id), href: href({ project: [p.id] }) }))))),
    block('', cell('Which agent worked where', r.projects.length > 12 ? 'Tokens, for the 12 most used projects.' : 'Tokens', matrix('Project', agents.map(a => a.label), rows.map(p => ({ name: h('span', { class: 'named' }, key(color('project', p.id)), p.label), cells: agents.map(a => p.agents.find(([id]) => id === a.id)?.[1] ?? 0) }))))),
    h('p', { class: 'note' }, 'Subfolders and Git worktrees are counted under the repository they belong to.'))
}

const sessionName = (r: Report, s: { agent: string; project: string | null }) => `${label(r, 'agents')(s.agent)}${s.project ? ` in ${label(r, 'projects')(s.project)}` : ''}`
const badge = (s: Session, r: Report) => s.launchedBy && withTip(h('span', { class: 'badge' }, s.launchedBy.confidence === 'unclear' ? 'Started by an agent?' : `Started by ${label(r, 'agents')(s.launchedBy.candidates[0].agent)}`), () => [s.launchedBy!.reason])
async function sessionsPage(r: Report) {
  if (state.id) return sessionDetail(r)
  const t = r.totals, p = r.previous
  if (!t.total) return [empty(r)]
  const size = 50, page = await api<SessionPage>(`/api/sessions?${params({ sort: state.sort, limit: String(size), offset: String(state.offset), ...(state.asc && { asc: '' }) })}`)
  const by = (id: SessionSort) => ({ id, by: () => 0 }), last = Math.min(state.offset + size, page.count), most = Math.max(...page.sessions.map(s => s.total), 1)
  const each = (name: string, k: 'total' | 'calls' | 'cost', fmt: (n: number) => string): [string, string, Child] => [name, fmt(t[k] / t.sessions), h('b', null, fmtChange(t[k] / t.sessions, p?.sessions ? p[k] / p.sessions : null))]
  return [
    block('', stats([['Sessions', n0(t.sessions), h('b', null, fmtChange(t.sessions, p && p.sessions))], each('Tokens per session', 'total', fmtTokens), each('Calls per session', 'calls', n0), each('Est. cost per session', 'cost', fmtCost)]),
      r.series.length > 1 && cell(`Active sessions per ${r.range.interval}`, null, trend(r.series.map(x => x.date), [{ id: 'sessions', label: 'Active sessions', color: 'var(--lamp)', values: r.series.map(x => x.sessions) }], { fmt: fmtCount, interval: r.range.interval, height: 168, look: r.series.length <= 45 ? 'bars' : 'area', whole: true, open: r.range.to === today(), label: 'Active sessions over time' }))),
    block('', table<Session>('sessions', [
      { ...by('last'), label: 'Last active', cell: s => link(when(s.last), { id: s.id }, '') },
      { id: 'agent', label: 'Agent', cell: s => h('span', { class: 'named' }, key(color('agent', s.agent)), label(r, 'agents')(s.agent), badge(s, r)) },
      { ...by('total'), label: 'Tokens', num: true, cell: s => meter(s.total / most, exact(s.total), 'var(--lamp)') },
      { ...by('cost'), label: 'Estimated cost', num: true, hint: 'At public API prices. Not a bill.', cell: s => cost(s) },
      { id: 'project', label: 'Project', cell: s => hint(h('span', null, s.project ? label(r, 'projects')(s.project) : ''), s.project ?? '') },
      { id: 'models', label: 'Models', cell: s => mix('model', s.models, label(r, 'models')) },
      { ...by('duration'), label: 'Length', num: true, hint: 'Empty when the agent logs one time for the whole session', cell: s => (s.last > s.first ? fmtDuration(s.last - s.first) : '') },
      { ...by('calls'), label: 'Calls', num: true, cell: s => n0(s.calls) },
    ], page.sessions, { sort: { id: state.sort, asc: state.asc }, onSort: id => go({ sort: id as SessionSort, asc: state.sort === id && !state.asc, offset: 0 }) }),
    page.count > size && h('nav', { class: 'pages', 'aria-label': 'Pages' }, h('span', null, `${n0(state.offset + 1)} to ${n0(last)} of ${n0(page.count)}`), state.offset > 0 ? link('Previous', { offset: Math.max(0, state.offset - size) }, 'button') : '', last < page.count ? link('Next', { offset: state.offset + size }, 'button') : '')),
  ]
}
async function sessionDetail(r: Report) {
  const d = await api<{ session: Session; timeline: { slot: number; total: number; cost: number }[]; sources: SourcePage; started: { id: string; confidence: string }[] }>(`/api/session?id=${encodeURIComponent(state.id)}`), s = d.session, rate = hitRate(s)
  const other = (id: string, agent: string) => link(`${label(r, 'agents')(agent)} session ${id.slice(id.indexOf(':') + 1).slice(0, 13)}`, { page: 'sessions', id })
  heading = sessionName(r, s)
  return [
    h('p', { class: 'note' }, `${when(s.first)} to ${when(s.last)}. Session ${s.id.slice(s.id.indexOf(':') + 1)}. The whole session is shown, whatever dates are selected.`),
    block('', stats([['Tokens', exact(s.total)], ['Estimated cost', s.unpriced >= s.total ? 'No price' : fmtCost(s.cost), s.unpriced ? `${fmtTokens(s.unpriced)} not priced` : 'At API prices, not a bill'], ['Model calls', n0(s.calls)], ['Length', s.last > s.first ? fmtDuration(s.last - s.first) : 'Not logged'], ['From cache', rate === null ? 'None' : fmtPct(rate)]]),
      cell('Over time', 'Tokens in steps of 15 minutes.', timeBars(d.timeline, s.first, s.last, fmtCost), s.expired > 0 && h('ul', { class: 'facts' }, h('li', null, `After ${plural(s.expired, 'long pause')}, the prompt cache had expired and ${fmtTokens(s.expiredTokens)} tokens were sent again${s.expiredCost ? `, about ${fmtCost(s.expiredCost)} extra` : ''}.`)))),
    block('two', cell('Kinds of tokens', null, breakdown(s)), cell('Models', null, ranked(s.models.map(([id, v]) => ({ label: label(r, 'models')(id), value: v, text: fmtTokens(v), sub: s.total ? fmtPct(v / s.total) : '', color: color('model', id) }))))),
    (s.launchedBy || d.started.length > 0) && block(s.launchedBy && d.started.length ? 'two' : '',
      s.launchedBy && cell(s.launchedBy.confidence === 'unclear' ? 'May have been started by one of these' : 'Started by', s.launchedBy.reason, h('ul', { class: 'plain' }, s.launchedBy.candidates.slice(0, 10).map(c => h('li', null, other(`${c.agent}:${c.session}`, c.agent))))),
      d.started.length > 0 && cell('Sessions it started', null, h('ul', { class: 'plain' }, d.started.map(c => h('li', null, other(c.id, c.id.slice(0, c.id.indexOf(':'))), h('span', { class: 'muted' }, ` ${CONFIDENCE[c.confidence as Launch['confidence']] ?? c.confidence}`)))))),
    block('', cell('Where these numbers come from', null, sourceTable(r, d.sources.sources))),
  ]
}

function insightsPage(r: Report) {
  if (!r.totals.total) return [empty(r)]
  const groups: [string, string[]][] = [['Worth a look', ['warn']], ['What changed', ['up', 'down']], ['Good to know', ['info']]]
  return [h('p', { class: 'note' }, 'Every line comes from a fixed formula over the records in the selected dates. No model writes them.'),
    r.insights.length ? groups.map(([title, tones]) => { const list = r.insights.filter(i => tones.includes(i.tone)); return list.length > 0 && block('', cell(title, null, h('ul', { class: 'insights full' }, list.map(i => insightItem(r, i, true))))) })
      : h('div', { class: 'block blank' }, icon('insights'), h('h2', null, 'Nothing stands out'), h('p', null, 'These dates look like the ones before. A longer range has more to compare.'))]
}

/* Settings */
const THEMES: [Theme, string, Icon][] = [['auto', 'Same as system', 'auto'], ['light', 'Light', 'light'], ['dark', 'Dark', 'dark']]
type Theme = 'auto' | 'light' | 'dark'
let theme = (document.documentElement.dataset.theme ?? 'auto') as Theme
const themeChoice = (icons: boolean) => choice<Theme>('Theme', icons ? THEMES : THEMES.map(([id, text]) => [id, text]), theme, v => { theme = v; if (v === 'auto') { localStorage.removeItem('theme'); delete document.documentElement.dataset.theme } else { localStorage.setItem('theme', v); document.documentElement.dataset.theme = v } render() })
function settingsPage(r: Report) {
  return [h('nav', { class: 'tabs', 'aria-label': 'Settings' }, (Object.keys(TABS) as Tab[]).map(t => h('a', { href: href({ page: 'settings', tab: t }), 'aria-current': t === state.tab ? 'page' : undefined }, TABS[t]))), { general: generalTab, plans: plansTab, sources: sourcesTab }[state.tab](r)]
}
function generalTab(r: Report) {
  const row = (title: string, note: string, value: Child) => h('div', { class: 'row' }, h('div', null, h('h3', null, title), h('p', { class: 'note' }, note)), h('div', null, value))
  const agents = r.meta.agents.filter(a => a.capabilities.tokens !== 'none'), found = agents.filter(a => a.quality).length, config = h('code', null, tilde(r.meta.configFile, r.meta.home))
  return block('rows', row('Theme', 'Saved in this browser.', themeChoice(false)),
    row('Agents found', `${found} of ${agents.length} supported agents have records on this computer.`, link('See the files', { page: 'settings', tab: 'sources' })),
    row('On record', 'UsageBeacon keeps its own count, so usage stays here after an agent deletes its logs.', r.range.first ? `Since ${longDay(r.range.first)}` : 'Nothing yet'),
    row('Price list', 'Public API prices, used for every estimate.', `${r.meta.pricing.source}, ${day(Date.parse(r.meta.pricing.updated))}`),
    row('Your own prices', 'Set prices, names for models and how you pay in this file. Changes are read at the next start.', config),
    row('Privacy', 'Usage is read and counted on this computer. Prompts, answers and code are never stored, and nothing is uploaded.', 'Local only'))
}
function plansTab(r: Report) {
  const plans = r.meta.plans, names = label(r, 'agents'), known = r.meta.agents.filter(a => a.quality), message = h('p', { class: 'error', role: 'alert' })
  const save = async (next: Plan[]) => {
    const res = await fetch('/api/plans', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next) }).catch(() => null)
    if (res?.ok) return load()
    message.textContent = res ? `The plan was not saved: ${(await res.json()).error}` : 'The plan was not saved, because UsageBeacon is not running.'
  }
  const price = h('input', { name: 'price', inputmode: 'decimal', placeholder: '20', autocomplete: 'off' })
  const form = h('form', { novalidate: true, onsubmit: (e: Event) => {
    e.preventDefault()
    const d = new FormData(e.target as HTMLFormElement), text = (k: string) => String(d.get(k) ?? '').trim(), dollars = Number(text('price').replace(/^\$/, '').replace(',', '.'))
    if (!text('price') || !(dollars >= 0)) { message.textContent = 'Enter what the plan costs in US dollars a month, like 20.'; price.setAttribute('aria-invalid', 'true'); return price.focus() }
    save([...plans, { agent: text('agent'), price: dollars, ...(text('name') && { name: text('name') }), ...(text('from') && { from: text('from') }) }])
  } },
    h('div', { class: 'label' }, h('span', null, 'Agent'), known.length > 0 && picker('agent', 'Agent', known.map(a => [a.id, a.name]))),
    h('label', { class: 'label' }, h('span', null, 'Plan name'), h('input', { name: 'name', placeholder: 'Pro', autocomplete: 'off' })),
    h('label', { class: 'label' }, h('span', null, 'US dollars a month'), price),
    h('div', { class: 'label' }, h('span', null, 'Paid since'), dateField('from', 'Paid since', 'The start', today())),
    h('button', { type: 'submit', class: 'button primary' }, 'Add plan'))
  return [
    block('', withLink(cell('Your plans', plans.length ? null : 'No plans yet. Logs do not say what you pay, so enter it below. UsageBeacon then compares the price with the same usage at API prices.', plans.length > 0 && table('plans', [
      { id: 'agent', label: 'Agent', cell: x => h('span', { class: 'named' }, key(color('agent', x.p.agent)), names(x.p.agent)) }, { id: 'name', label: 'Plan', cell: x => x.p.name ?? 'Plan' }, { id: 'price', label: 'A month', num: true, cell: x => fmtCost(x.p.price) },
      { id: 'from', label: 'Paid since', cell: x => (x.p.from ? longDay(x.p.from) : 'The start') }, { id: 'to', label: 'Until', cell: x => (x.p.to ? longDay(x.p.to) : 'Now') },
      { id: 'remove', label: '', num: true, cell: x => h('button', { type: 'button', class: 'link', 'aria-label': `Remove ${x.p.name ?? 'plan'} for ${names(x.p.agent)}`, onclick: () => save(plans.filter((_, j) => j !== x.i)) }, 'Remove') },
    ], plans.map((p, i) => ({ p, i })))), plans.length > 0 && link('See what they get you', { page: 'agents' }))),
    block('open', cell('Add a plan', known.length ? 'When a price changes, add the plan again with a new start.' : 'A plan can be added once an agent has some usage.', known.length > 0 && form, message)),
  ]
}
const sourceTable = (r: Report, files: SourceFile[]) => table<SourceFile>('sources', [
  { id: 'path', label: 'File', by: f => f.path, cell: f => h('span', { class: 'path' }, f.path.startsWith('machine:') ? `Imported from ${f.path.slice(8)}` : tilde(f.path, r.meta.home)) },
  { id: 'agent', label: 'Agent', by: f => f.agent, cell: f => label(r, 'agents')(f.agent) },
  { id: 'calls', label: 'Calls counted', num: true, by: f => f.calls, cell: f => n0(f.calls) },
  { id: 'tokens', label: 'Tokens', num: true, by: f => f.tokens, cell: f => n0(f.tokens) },
  { id: 'dup', label: 'Duplicates left out', num: true, by: f => f.duplicates.reduce((t, d) => t + d.calls, 0), cell: f => (f.duplicates.length ? withTip(h('span', null, n0(f.duplicates.reduce((t, d) => t + d.calls, 0))), () => [f.duplicates.map(d => h('div', null, `${plural(d.calls, 'call')} ${d.reason}`))]) : '') },
  { id: 'state', label: 'State', cell: f => [f.onDisk === false && 'Deleted, usage kept', f.bad && plural(f.bad, 'broken line')].filter(Boolean).join(', ') || 'Readable' },
], files)
const SUPPORT: Record<Support, string> = { exact: 'Recorded', partial: 'Partly', estimated: 'Estimated', none: 'Not recorded' }
let allFiles = false
async function sourcesTab(r: Report) {
  const s = await api<SourcePage>(`/api/sources?${params({ limit: allFiles ? '2000' : '25' })}`), same = s.tokens === r.totals.total && s.calls === r.totals.calls, dup = s.duplicates.reduce((t, d) => t + d.calls, 0)
  const notes = r.meta.agents.map(a => ({ a, notes: qualityNotes(a) })).filter(x => x.notes.length), looked = r.meta.agents.filter(a => a.detected), found = r.meta.agents.filter(a => a.detected || a.quality), missing = r.meta.agents.filter(a => !a.detected && !a.quality)
  return [
    block('', h('div', { class: `cell proof ${same ? '' : 'off'}` }, icon(same ? 'check' : 'warn'), h('div', null, h('h2', null, same ? `${plural(s.files, 'file')} add up to ${n0(s.tokens)} tokens` : `The files add up to ${n0(s.tokens)} tokens, but the report says ${n0(r.totals.total)}`),
      h('p', { class: 'note' }, same ? `That is ${plural(s.calls, 'model call')}, and it equals the total on Overview exactly. The sum is computed separately, from the stored records.` : 'New usage may have arrived between the two. If this stays after a reload, please report it.'))),
      s.files > 0 && cell('Files', s.files > s.sources.length ? `The ${s.sources.length} largest of ${n0(s.files)}. "usagebeacon --json" lists all of them.` : null, sourceTable(r, s.sources), s.files > s.sources.length && !allFiles && h('div', { class: 'pages' }, h('button', { type: 'button', class: 'button', onclick: () => { allFiles = true; render() } }, `Show ${s.files > 2000 ? 'the 2,000 largest' : `all ${n0(s.files)}`}`)))),
    (dup > 0 || s.merged > 0 || notes.length > 0) && block((dup > 0 || s.merged > 0) && notes.length ? 'two' : '',
      (dup > 0 || s.merged > 0) && cell('Left out so nothing counts twice', null, h('ul', { class: 'facts' },
        s.merged > 0 && h('li', null, `${plural(s.merged, 'repeated record')} of a call already read from the same file, over the whole life of these files`),
        s.duplicates.map(d => h('li', null, `${plural(d.calls, 'call')}, ${fmtTokens(d.tokens)} tokens: ${d.reason}`)))),
      notes.length > 0 && cell('Data quality', 'For everything on record, whatever dates are selected.', h('dl', { class: 'quality' }, notes.map(x => h('div', null, h('dt', null, x.a.name), x.notes.map(q => h('dd', { class: q.tone }, q.text))))))),
    block('', cell('What each agent records', 'UsageBeacon shows only what an agent writes to its logs. Nothing is guessed to fill a gap.',
      table<AgentInfo>('coverage', [
        { id: 'name', label: 'Agent', cell: a => a.name }, ...([['tokens', 'Tokens'], ['cache', 'Cache'], ['models', 'Models'], ['timestamps', 'Times'], ['projects', 'Projects'], ['cost', 'Own cost']] as const).map(([k, l]): Col<AgentInfo> => ({ id: k, label: l, cell: a => h('span', { class: a.capabilities[k] === 'none' ? 'muted' : '' }, SUPPORT[a.capabilities[k]]) })),
        { id: 'notes', label: 'Good to know', cell: a => h('span', { class: 'wrap' }, a.notes) },
      ], found)), missing.length > 0 && cell('Supported, but not found on this computer', missing.map(a => a.name).join(', ') + '.')),
    block('', cell('Folders read', looked.length ? 'These are only read, never changed.' : 'No agent folders were found.', h('dl', { class: 'quality folders' }, looked.map(a => h('div', null, h('dt', null, a.name), a.paths.map(p => h('dd', { class: 'path' }, tilde(p, r.meta.home))))))),
      cell('Other computers', r.meta.machines.length ? null : 'Run "usagebeacon export" on another computer, copy the file here, and run "usagebeacon import" with it. Nothing is uploaded.',
        r.meta.machines.length > 0 && table('machines', [{ id: 'name', label: 'Computer', cell: m => m.name }, { id: 'calls', label: 'Calls counted', num: true, cell: m => n0(m.calls) }, { id: 'dup', label: 'Already here', num: true, cell: m => n0(m.duplicates) }, { id: 'last', label: 'Newest record', cell: m => when(m.last) }], r.meta.machines))),
  ]
}

/* Frame */
const frame = document.querySelector<HTMLElement>('.frame')!
/** Opens and closes the navigation on small screens, where it covers the page. */
function drawer(open: boolean) {
  if (open === document.body.classList.contains('nav')) return
  document.body.classList.toggle('nav', open)
  frame.inert = open
  document.querySelector<HTMLElement>(open ? '#side a' : '.burger')?.focus()
}
function drawSide() {
  const mark = svg('svg', { class: live ? 'mark on' : 'mark', width: 24, height: 24, viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: 'M12 12 1 6.5v11zM12 12l11-5.5v11z' }), svg('circle', { cx: 12, cy: 12, r: 4.5 }))
  swap($('side'), h('a', { class: 'brand', href: href({ page: 'overview' }) }, mark, 'UsageBeacon'),
    h('nav', { 'aria-label': 'Pages' }, (Object.keys(PAGES) as Page[]).map(p => h('a', { href: href({ page: p, ...(p === 'settings' && { tab: 'general' }) }), 'aria-current': p === state.page ? 'page' : undefined, onclick: () => drawer(false) }, icon(p), PAGES[p]))),
    h('footer', null, h('span', { class: live ? 'status on' : 'status', role: 'status' }, live ? 'Live' : 'Not connected'), themeChoice(true)))
}
let heading = ''
function drawTitle() {
  const inside = state.page === 'sessions' && state.id
  swap($('title'), h('button', { type: 'button', class: 'burger', 'aria-label': 'Open navigation', onclick: () => drawer(true) }, icon('menu')), inside ? h('nav', { 'aria-label': 'Breadcrumb' }, link('Sessions', { page: 'sessions', id: '' }), icon('right')) : '', h('h1', null, inside ? heading || 'Session' : PAGES[state.page]))
  document.title = `${inside && heading || PAGES[state.page]} | UsageBeacon`
}
/** Some views show the same thing whatever dates and filters are selected. */
const dateless = () => state.page === 'settings' && state.tab !== 'sources' || state.page === 'sessions' && !!state.id
const PRESETS: [number | null, string][] = [[1, 'Today'], [7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days'], [365, 'Last 12 months'], [null, 'All time']]
function drawFilters(r: Report) {
  const bar = $('filters')
  // Rebuilding would close the menu someone is choosing in.
  if (bar.querySelector('details[open]')) return
  if (dateless()) return bar.replaceChildren()
  const custom = !!(state.from || state.to)
  const span = custom ? r.range.from === r.range.to ? brief(r.range.from) : `${brief(r.range.from)} to ${brief(r.range.to)}` : PRESETS.find(([d]) => d === state.days)?.[1] ?? `Last ${state.days} days`
  const dates: HTMLDetailsElement = menu(`Dates: ${span}`, [icon('calendar'), h('span', null, span)], () => {
    const shade = shades(r.calendar.map(d => d.total)), used = new Map(r.calendar.map(d => [d.date, d.total])), pick = (change: Partial<State>) => { shut(dates); go({ ...change, offset: 0 }) }
    return h('div', { class: 'when' }, rove(h('div', { class: 'items' }, PRESETS.map(([days, text]) => { const on = !custom && state.days === days; return h('button', { type: 'button', 'aria-pressed': String(on), onclick: () => pick({ days, from: '', to: '' }) }, h('span', null, text), on && icon('check')) })), () => [...dates.querySelectorAll<HTMLElement>('.items button')], { ArrowDown: 1, ArrowUp: -1 }),
      monthGrid({ from: r.range.from, to: r.range.to, max: today(), shade: d => shade(used.get(d) ?? 0), pick: (from, to) => pick({ from, to, days: null }) }))
  }, { cls: 'dates', closed: () => report && drawFilters(report) })
  const filter = (kind: Kind, name: string, options: [string, string][]) => {
    const face = h('span'), text = () => { const now = state[kind]; face.textContent = now.length === 1 ? options.find(o => o[0] === now[0])?.[1] ?? now[0] : now.length ? `${now.length} ${name.toLowerCase()}` : name }
    text()
    const box: HTMLDetailsElement = menu(`${name}: ${state[kind].length ? `${state[kind].length} selected` : 'all'}`, face, () => {
      const items = options.map(([id, l]) => hint(h('label', null, h('input', { type: 'checkbox', checked: state[kind].includes(id), onchange: (e: Event) => { const now = state[kind].filter(x => x !== id); go({ [kind]: (e.target as HTMLInputElement).checked ? [...now, id] : now, offset: 0 }); setTimeout(text, 0) } }), key(color(kind, id)), h('span', null, l)), l !== id ? id : undefined))
      const none = h('p', { class: 'note', hidden: true }, 'Nothing matches.')
      return [options.length > 9 && h('input', { type: 'search', placeholder: `Find ${name.toLowerCase()}`, 'aria-label': `Find ${name.toLowerCase()}`, oninput: (e: Event) => { const v = (e.target as HTMLInputElement).value.toLowerCase(); items.forEach((el, i) => { el.hidden = !`${options[i][1]} ${options[i][0]}`.toLowerCase().includes(v) }); none.hidden = items.some(el => !el.hidden) } }),
        rove(h('div', { class: 'items' }, items, none), () => [...box.querySelectorAll<HTMLElement>('label:not([hidden]) input')], { ArrowDown: 1, ArrowUp: -1 })]
    }, { cls: state[kind].length ? 'on' : '', closed: () => report && drawFilters(report) })
    return box
  }
  swap(bar, filtered() ? h('button', { type: 'button', class: 'button clear', onclick: () => go({ agent: [], model: [], project: [], offset: 0 }) }, icon('close'), 'Clear') : '',
    ...(r.options.agents.length ? [filter('agent', 'Agents', r.options.agents), filter('model', 'Models', r.options.models), filter('project', 'Projects', r.options.projects)] : []), dates)
}

const failed = (title: string, text: string) => h('div', { class: 'block blank', role: 'alert' }, icon('warn'), h('h2', null, title), h('p', null, text), h('div', { class: 'actions' }, h('button', { type: 'button', class: 'button', onclick: () => load() }, 'Try again')))
let turn = 0
async function render(top = false) {
  const r = report, mine = ++turn, main = $('main')
  if (!r) return drawSide()
  if (top) heading = ''
  drawSide()
  drawTitle()
  drawFilters(r)
  document.body.classList.add('loading')
  let body: Child
  try { body = await Promise.all((await ({ overview, agents: agentsPage, models: modelsPage, projects: projectsPage, sessions: sessionsPage, insights: insightsPage, settings: settingsPage })[state.page](r)) as Child[]) } catch (e) { body = failed('This view could not be loaded', (e as Error).message) }
  if (mine !== turn) return
  document.body.classList.remove('loading')
  hideTip()
  drawTitle()
  const box = h('div', { class: top ? 'page enter' : 'page' }, problem && h('p', { class: 'banner', role: 'alert' }, icon('warn'), `Numbers are not updating: ${problem}`), body)
  // Keeps an open explanation, a form, and where the reader is, through a live update.
  const open = [...main.querySelectorAll('.insights details')].map(d => (d as HTMLDetailsElement).open)
  if (top) main.replaceChildren(box); else { swap(main, box); main.querySelectorAll<HTMLDetailsElement>('.insights details').forEach((d, i) => { d.open = !!open[i] }) }
  $('strip').replaceChildren(r.range.first && !dateless() ? historyStrip(r.calendar, r.range, r.range.first, onlyDates) : '')
  // The marks grow once, on arrival. A later redraw must not repeat it.
  if (top) { scrollTo(0, 0); setTimeout(() => box.classList.remove('enter'), 700) }
}
let request = 0
async function load(top = false) {
  const mine = ++request
  document.body.classList.add('loading')
  try {
    const next = await api<Report>(`/api/report?${params()}`)
    if (mine !== request) return
    const first = !report
    report = next
    assignColors(next)
    await render(top || first)
  } catch (e) {
    if (mine !== request) return
    document.body.classList.remove('loading')
    if (report) { problem = 'UsageBeacon is not running. Start it again in your terminal.'; render() } else $('main').replaceChildren(h('div', { class: 'page' }, failed('UsageBeacon is not running', `Start it again in your terminal. (${(e as Error).message})`)))
  }
}

drawSide()
drawTitle()
addEventListener('hashchange', async () => {
  const old = state, before = params()
  state = readHash()
  const moved = state.page !== old.page || state.id !== old.id || state.tab !== old.tab
  drawer(false)
  // A new view of the same records needs no new report.
  await (report && params() === before ? render(moved) : load(moved))
  if (moved) $('main').focus({ preventScroll: true })
})
matchMedia('(min-width: 900px)').addEventListener('change', () => drawer(false))
const menus = () => document.querySelectorAll<HTMLDetailsElement>('details.menu[open]')
document.addEventListener('pointerdown', e => { const at = e.target as Element; for (const d of menus()) if (!d.contains(at)) d.open = false; if (!at.closest('#side')) drawer(false) })
document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; hideTip(); menus().forEach(shut); drawer(false) })
let seen = 0, stale = false
// Typing in a form, reading a chart with the keyboard, and dragging must survive new usage arriving. The page catches up afterwards.
const catchUp = () => { if (!stale || document.querySelector('form:focus-within, form details[open], :is(.chart, .year, .hours) :focus-visible, svg:active')) return; stale = false; load() }
for (const type of ['focusout', 'pointerup']) document.addEventListener(type, () => setTimeout(catchUp, 0))
const events = new EventSource('/api/events')
events.onmessage = e => {
  const m = JSON.parse(e.data) as { at: number; problem?: string }, news = m.at !== seen || (m.problem ?? '') !== problem
  live = true; problem = m.problem ?? ''; seen = m.at
  if (news) stale = true
  drawSide()
  catchUp()
}
events.onerror = () => { live = false; drawSide() }
load()
