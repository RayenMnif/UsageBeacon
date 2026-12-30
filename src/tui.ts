import {
  addDays, dateOf, fmtChange, fmtCost, fmtDuration, fmtPct, fmtTokens, hitRate, qualityNotes, tilde, UNKNOWN,
  type Filters, type Interval, type Report, type Row, type SessionPage, type SessionSort, type SourcePage,
} from './analytics.ts'
import type { App } from './app.ts'

/** The dashboard in a terminal. Every number comes from the same calls as the browser dashboard. */

export const TABS = ['Overview', 'Agents', 'Models', 'Projects', 'Sessions', 'Insights', 'Sources'] as const
const RANGES: [days: number, label: string][] = [[1, 'Today'], [7, '7d'], [30, '30d'], [90, '90d'], [365, 'Year'], [0, 'All']]
const SORTS: [SessionSort, string][] = [['last', 'newest'], ['total', 'most tokens'], ['cost', 'highest estimate'], ['duration', 'longest'], ['calls', 'most calls']]
const SPLITS = { byAgent: 'agents', byModel: 'models', byProject: 'projects' } as const
const LIMIT = 500

export interface View {
  tab: number
  /** 0 for everything, null for the dates given on the command line. */
  days: number | null
  /** How many range lengths back in time. */
  back: number
  agent: string | null
  scroll: number
  sort: number
  interval: Interval | undefined
  split: keyof typeof SPLITS
  metric: 0 | 1
}
export interface Data { report: Report; sessions?: SessionPage; sources?: SourcePage }
export interface Screen { cols: number; rows: number; color: 0 | 16 | 256; unicode: boolean }

export const newView = (days: number | null): View => ({ tab: 0, days, back: 0, agent: null, scroll: 0, sort: 0, interval: undefined, split: 'byAgent', metric: 0 })

export function filtersOf(v: View, base: Filters, now = Date.now()): Filters {
  const f: Filters = { ...base, ...(v.agent && { agents: [v.agent] }), ...(v.interval && { interval: v.interval }) }
  if (v.days === 0) return { ...f, from: undefined, to: undefined }
  const today = dateOf(now)
  if (v.days) return { ...f, from: addDays(today, 1 - v.days * (v.back + 1)), to: addDays(today, -v.days * v.back) }
  if (!v.back || !base.from) return f
  const length = Math.round((+new Date(`${base.to ?? today}T12:00`) - +new Date(`${base.from}T12:00`)) / 864e5) + 1
  return { ...f, from: addDays(base.from, -length * v.back), to: addDays(base.to ?? today, -length * v.back) }
}

export function load(app: App, v: View, base: Filters): Data {
  const f = filtersOf(v, base)
  return { report: app.report(f), sessions: v.tab === 4 ? app.sessions({ ...f, sort: SORTS[v.sort][0], limit: LIMIT }) : undefined, sources: v.tab === 6 ? app.sources({ ...f, limit: LIMIT }) : undefined }
}

/* Text. Names come from logs, so control characters are removed before anything reaches the terminal. */
const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '')
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}\uff01-\uff60]/u
const wide = (ch: string) => (/\p{M}/u.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1)
const width = (s: string) => { let n = 0; for (const ch of s) n += wide(ch); return n }
const cut = (s: string, n: number, dots: string) => {
  if (width(s) <= n) return s
  let out = '', used = width(dots)
  for (const ch of s) { if ((used += wide(ch)) > n) break; out += ch }
  return n < width(dots) ? '' : out + dots
}
/** Shortens a line that already holds color codes. */
const clip = (s: string, n: number) => {
  let out = '', used = 0
  for (const [part] of s.matchAll(/\x1b\[[\d;]*m|[^\x1b]/gu)) {
    if (part[0] === '\x1b') out += part
    else if ((used += wide(part)) <= n) out += part
  }
  return out
}
const wrap = (s: string, n: number) => {
  const lines = ['']
  for (const word of s.split(' ')) { const last = lines.at(-1)!; if (last && width(last) + 1 + width(word) > n) lines.push(word); else lines[lines.length - 1] = last ? `${last} ${word}` : word }
  return lines
}

/** Close to the dashboard's series colors, in the 256 and the 16 color palettes. */
const SERIES: [number, number][] = [[33, 34], [208, 91], [36, 36], [178, 33], [175, 95], [34, 32], [99, 35], [167, 31]]
const OTHER: [number, number] = [245, 90]
/** Without color, each series gets its own character instead. */
const MARKS = '#=+ox%:~'

interface Column<T> { label: string; right?: boolean; /** Dropped first when the terminal is narrow. 0 always stays. */ drop: number; cell: (x: T) => string; paint?: (x: T, text: string) => string }

export function render(v: View, d: Data, base: Filters, s: Screen): string[] {
  const W = Math.max(20, s.cols), r = d.report, u = s.unicode, dots = u ? '…' : '..'
  const sgr = (code: string, text: string) => (s.color && text ? `\x1b[${code}m${text}\x1b[0m` : text)
  const bold = (t: string) => sgr('1', t), dim = (t: string) => sgr(s.color === 256 ? '38;5;245' : '90', t)
  const hue = ([rich, basic]: [number, number], t: string) => sgr(s.color === 256 ? `38;5;${rich}` : String(basic), t)
  const plain = (t: string) => { t = clean(t); return u ? t : t.replaceAll('−', '-').replaceAll('×', 'x').replaceAll('…', '..').normalize('NFKD').replace(/[^\x20-\x7e]/g, '?') }
  const fit = (t: string, n: number, right = false) => { const c = cut(plain(t), n, dots), pad = ' '.repeat(Math.max(0, n - width(c))); return right ? pad + c : c + pad }
  const para = (t: string, n = Math.min(W, 100)) => wrap(plain(t), n)

  // A series keeps its color whatever is filtered, as on the dashboard.
  const colorOf = (kind: 'agents' | 'models' | 'projects', id: string) => (id === UNKNOWN ? OTHER : SERIES[r.options[kind].findIndex(o => o[0] === id)] ?? OTHER)
  const mark = (kind: 'agents' | 'models' | 'projects', id: string) => (s.color ? '' : MARKS[r.options[kind].findIndex(o => o[0] === id)] ?? '.')
  const ramp = u ? ' ▁▂▃▄▅▆▇█' : ' .:-=+*#%'
  const spark = (values: number[], n: number) => {
    const k = Math.max(1, Math.ceil(values.length / n)), sums: number[] = []
    values.forEach((x, i) => { sums[Math.floor(i / k)] = (sums[Math.floor(i / k)] ?? 0) + x })
    const max = Math.max(...sums, 1)
    return sums.map(x => ramp[x ? Math.max(1, Math.round(x / max * 8)) : 0]).join('')
  }
  const bar = (share: number, n: number) => {
    const eighths = Math.round(share * n * 8), full = eighths >> 3
    return u ? '█'.repeat(full) + (full < n ? ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'][eighths & 7] : '') || '▏' : '#'.repeat(Math.max(1, Math.round(share * n)))
  }

  function table<T>(cols: Column<T>[], rows: T[], w = W): string[] {
    const text = rows.map(x => cols.map(c => plain(c.cell(x)))), size = cols.map((c, i) => Math.max(width(c.label), ...text.map(t => width(t[i]))))
    const keep = cols.map((_, i) => i), used = () => keep.reduce((n, i) => n + size[i] + 2, -2), least = Math.min(size[0], 16)
    while (used() - size[0] + least > w) {
      const worst = keep.reduce((a, i) => (cols[i].drop > cols[a].drop ? i : a), 0)
      if (!cols[worst].drop) break
      keep.splice(keep.indexOf(worst), 1)
    }
    size[0] = Math.max(4, Math.min(size[0], w - (used() - size[0])))
    const line = (cell: (i: number) => string) => keep.map(cell).join('  ').trimEnd()
    return [dim(line(i => fit(cols[i].label, size[i], cols[i].right))), ...rows.map((x, y) => line(i => { const t = fit(text[y][i], size[i], cols[i].right); return cols[i].paint ? cols[i].paint!(x, t) : t }))]
  }
  const columns = (left: string[], right: string[]) => {
    const w = (W - 4) >> 1
    return Array.from({ length: Math.max(left.length, right.length) }, (_, i) => { const l = clip(left[i] ?? '', w); return `${l}${' '.repeat(w - width(l.replace(/\x1b\[[\d;]*m/g, '')) + 4)}${right[i] ?? ''}` })
  }
  const pair = (left: (w: number) => string[], right: (w: number) => string[]) => (W >= 96 ? columns(left((W - 4) >> 1), right((W - 4) >> 1)) : [...left(W), '', ...right(W)])

  const cost = (x: { cost: number; unpriced: number; total: number }) => (x.total && x.unpriced >= x.total ? 'no price' : fmtCost(x.cost))
  const day = (date: string, year = false) => new Date(`${date}T12:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year && { year: 'numeric' }) })
  const bars = (kind: 'agents' | 'models' | 'projects', w: number, max = 6) => {
    const rows = r[kind].slice(0, max), name = Math.min(24, Math.max(8, ...rows.map(x => width(plain(x.label)))), Math.max(8, w - 30)), space = Math.max(4, w - name - 20)
    return [bold(kind[0].toUpperCase() + kind.slice(1)), ...rows.map(x => `${fit(x.label, name)} ${fit(fmtPct(x.share), 5, true)} ${fit(cost(x), 9, true)}  ${hue(colorOf(kind, x.id), bar(x.total / (rows[0].total || 1), space - 1))}`), ...(r[kind].length > max ? [dim(`${r[kind].length - max} more`)] : [])]
  }

  function chart(): string[] {
    const axis = 7, w = Math.max(10, W - axis - 1), H = Math.max(5, Math.min(12, s.rows - 18)), kind = SPLITS[v.split], pick = v.metric, fmt = pick ? fmtCost : fmtTokens
    const per = Math.max(1, Math.ceil(r.series.length / w)), groups: { date: string; sums: Map<string, number> }[] = []
    r.series.forEach((p, i) => {
      if (i % per === 0) groups.push({ date: p.date, sums: new Map() })
      const m = groups.at(-1)!.sums
      for (const [id, n] of Object.entries(p[v.split])) { const known = colorOf(kind, id) === OTHER ? '' : id; m.set(known, (m.get(known) ?? 0) + n[pick]) }
    })
    const order = [...r.options[kind].map(o => o[0]).slice(0, SERIES.length), ''], total = (g: typeof groups[number]) => [...g.sums.values()].reduce((a, b) => a + b, 0), max = Math.max(...groups.map(total), 1e-9)
    const step = Math.max(1, Math.min(6, Math.floor(w / groups.length))), fill = step > 1 ? step - 1 : 1
    const out: string[] = []
    for (let y = H - 1; y >= 0; y--) {
      let line = dim(`${fit(y === H - 1 ? fmt(max) : y === H >> 1 ? fmt(max * y / H) : '', axis - 1, true)} ${u ? (y ? '│' : '┤') : '|'}`)
      for (const g of groups) {
        const top = total(g) / max * H, level = u ? Math.round((top - y) * 8) : top - y >= 0.5 ? 8 : 0
        let at = 0, who = ''
        for (const id of order) { at += (g.sums.get(id) ?? 0) / max * H; if (at > y + Math.min(1, top - y) / 2) { who = id; break } }
        const glyph = level <= 0 ? (y === 0 && top > 0 ? ramp[1] : ' ') : mark(kind, who) || (u ? ramp[Math.min(8, level)] : '#')
        line += hue(who ? colorOf(kind, who) : OTHER, glyph.repeat(fill)) + ' '.repeat(step - fill)
      }
      out.push(line)
    }
    const gap = Math.max(1, Math.ceil(9 / step)), labels = groups.map((g, i) => (i % gap ? '' : r.range.interval === 'month' ? g.date.slice(0, 7) : day(g.date))).filter((_, i) => i % gap === 0)
    out.push(dim(' '.repeat(axis + 1) + labels.map(l => l.padEnd(gap * step)).join('')))
    let left = 0
    for (const id of order.filter(id => groups.some(g => g.sums.get(id)))) {
      const label = plain(id ? r.options[kind].find(o => o[0] === id)![1] : 'Other'), entry = `${hue(id ? colorOf(kind, id) : OTHER, mark(kind, id) || (u ? '■' : '#'))} ${label}`
      if (left && left + width(label) + 4 <= W) out[out.length - 1] += `  ${entry}`; else { out.push(entry); left = -2 }
      left += width(label) + 4
    }
    return [`${bold(pick ? 'Estimated cost' : 'Tokens')} ${dim(`per ${per > 1 ? `${per} ${r.range.interval}s` : r.range.interval}, by ${kind.slice(0, -1)}`)}`, ...out]
  }

  const span = v.days === 1 && !v.back ? 'today' : v.days && !v.back ? `in the last ${v.days} days` : r.range.from === r.range.to ? `on ${day(r.range.from, true)}` : `from ${day(r.range.from, true)} to ${day(r.range.to, true)}`
  const t = r.totals, before = r.previous
  const trend = (w: number): Column<Row> => ({ label: 'Trend', drop: 6, cell: x => spark(x.trend, w), paint: (_, text) => dim(text) })
  const rows = (kind: 'agents' | 'models' | 'projects', label: string, last: Column<Row>): string[] => table<Row>([
    { label, drop: 0, cell: x => x.label, paint: (x, text) => hue(colorOf(kind, x.id), text) },
    { label: 'Tokens', right: true, drop: 0, cell: x => fmtTokens(x.total) }, { label: 'Share', right: true, drop: 1, cell: x => fmtPct(x.share) },
    { label: 'Change', right: true, drop: 4, cell: x => fmtChange(x.total, x.previous) }, { label: 'API estimate', right: true, drop: 0, cell: cost },
    { label: 'Sessions', right: true, drop: 3, cell: x => x.sessions.toLocaleString('en-US') }, { label: 'From cache', right: true, drop: 2, cell: x => { const h = hitRate(x); return h === null ? '' : fmtPct(h) } },
    { label: 'Cache misses', right: true, drop: 5, cell: x => (x.expiredCost ? fmtCost(x.expiredCost) : '') }, last, trend(16),
  ], r[kind])

  const pages: (() => string[])[] = [
    () => {
      const plans = base.models?.length || base.projects?.length ? 0 : r.plans.reduce((n, p) => n + p.share, 0), change = fmtChange(t.total, before?.total)
      const stats: [string, string, string][] = [
        ['Uncached input', fmtTokens(t.input), fmtChange(t.input, before?.input)], ['Output', fmtTokens(t.output), fmtChange(t.output, before?.output)],
        ['Cache reads', fmtTokens(t.cacheRead), fmtChange(t.cacheRead, before?.cacheRead)], ['Cache writes', fmtTokens(t.cacheWrite), fmtChange(t.cacheWrite, before?.cacheWrite)],
        ['Sessions', t.sessions.toLocaleString('en-US'), fmtChange(t.sessions, before?.sessions)], ['Model calls', t.calls.toLocaleString('en-US'), fmtChange(t.calls, before?.calls)],
        ['From cache', t.cacheHitRate === null ? '' : fmtPct(t.cacheHitRate), ''], ['Active days', `${t.activeDays} of ${r.range.days}`, ''],
      ]
      const per = Math.max(1, Math.min(stats.length, Math.floor(W / 16))), size = Math.floor(W / per), grid: string[] = []
      for (let i = 0; i < stats.length; i += per) {
        const some = stats.slice(i, i + per)
        grid.push(some.map(x => dim(fit(x[0], size))).join(''), some.map(x => `${bold(fit(x[1], width(x[1])))} ${dim(fit(x[2], Math.max(0, size - width(x[1]) - 1)))}`).join(''))
      }
      return [
        ...para(`${fmtTokens(t.total)} tokens ${span}${change ? `, ${change} against the period before` : ''}.${t.cost ? ` About ${fmtCost(t.cost)} at API prices.` : ''}`).map(bold),
        ...para(`The dollar figure is an API-equivalent estimate, not a bill.${t.unpriced ? ` It leaves out ${fmtTokens(t.unpriced)} tokens that have no known price.` : ''}${plans ? ` The plans you entered cost about ${fmtCost(plans)} for these dates.` : ''}${t.recorded ? ` Agents themselves recorded ${fmtCost(t.recorded)} in charges.` : ''}`).map(dim),
        '', ...grid, '', ...chart(), '',
        ...pair(w => bars('agents', w), w => bars('models', w)), '',
        ...pair(w => bars('projects', w), w => [bold('What stands out'), ...r.insights.slice(0, 5).map(i => cut(plain(i.title), w, dots))]), '',
        bold('Every day'), ...weeks(), '',
        bold('Time of day'), ...hours(),
      ]
    },
    () => [
      ...rows('agents', 'Agent', { label: 'Models', drop: 7, cell: x => x.models.slice(0, 2).map(m => m[0]).join(', ') }),
      '', bold('Plans'), ...(r.plans.length ? table([
        { label: 'Plan', drop: 0, cell: p => `${p.name}, ${name(p.agent)}` }, { label: 'Days', right: true, drop: 1, cell: p => String(p.days) }, { label: 'Plan price', right: true, drop: 0, cell: p => fmtCost(p.share) },
        { label: 'Same usage at API prices', right: true, drop: 0, cell: cost },
      ], r.plans) : para('Add what you pay on the Agents page of the browser dashboard to compare it with API prices.').map(dim)),
      ...(r.launches.length ? ['', bold('Agents started by other agents'), ...para('Both sides made their own model calls, so both are counted.').map(dim), ...table([
        { label: 'Started by', drop: 0, cell: l => l.from.split(',').map(name).join(' or ') }, { label: 'Agent', drop: 0, cell: l => name(l.to) }, { label: 'Match', drop: 0, cell: l => l.confidence },
        { label: 'Sessions', right: true, drop: 1, cell: l => String(l.sessions) }, { label: 'Tokens', right: true, drop: 0, cell: l => fmtTokens(l.total) }, { label: 'API estimate', right: true, drop: 2, cell: l => fmtCost(l.cost) },
      ], r.launches)] : []),
    ],
    () => rows('models', 'Model', { label: 'Agents', drop: 6, cell: x => x.agents.map(a => name(a[0])).join(', ') }),
    () => rows('projects', 'Project', { label: 'Agents', drop: 6, cell: x => x.agents.map(a => name(a[0])).join(', ') }),
    () => {
      const page = d.sessions!, projects = new Map(r.options.projects)
      return [dim(`${page.count.toLocaleString('en-US')} sessions, ${SORTS[v.sort][1]} first.${page.count > page.sessions.length ? ` The first ${LIMIT} are listed.` : ''}`), '', ...table([
        { label: 'Last used', drop: 0, cell: x => new Date(x.last).toLocaleString('en-US', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) },
        { label: 'Agent', drop: 0, cell: x => name(x.agent), paint: (x, text) => hue(colorOf('agents', x.agent), text) }, { label: 'Project', drop: 2, cell: x => cut(plain(projects.get(x.project ?? UNKNOWN) ?? 'Unknown'), 28, dots) },
        { label: 'Models', drop: 5, cell: x => cut(x.models.map(m => m[0]).join(', '), 30, dots) }, { label: 'Length', right: true, drop: 4, cell: x => (x.last > x.first ? fmtDuration(x.last - x.first) : '') },
        { label: 'Calls', right: true, drop: 3, cell: x => x.calls.toLocaleString('en-US') }, { label: 'Tokens', right: true, drop: 0, cell: x => fmtTokens(x.total) }, { label: 'API estimate', right: true, drop: 1, cell: cost },
        { label: 'Started by', drop: 6, cell: x => (x.launchedBy ? `${[...new Set(x.launchedBy.candidates.map(c => name(c.agent)))].join(' or ')} (${x.launchedBy.confidence})` : '') },
      ], page.sessions)]
    },
    () => (r.insights.length ? r.insights.flatMap(i => {
      const mark = u ? { up: '↑', down: '↓', info: 'i', warn: '!' }[i.tone] : { up: '+', down: '-', info: 'i', warn: '!' }[i.tone], n = Math.min(W - 4, 96)
      return [`${i.tone === 'warn' ? hue([178, 33], mark) : dim(mark)}   ${bold(cut(plain(i.title), W - 4, dots))}`, ...para(i.detail, n).map(l => `    ${l}`), ...para(i.how, n).map(l => `    ${dim(l)}`), '']
    }) : para('Not enough usage in this range to say something useful.')),
    () => {
      const p = d.sources!
      return [
        bold(`${p.files.toLocaleString('en-US')} files add up to ${p.tokens.toLocaleString('en-US')} tokens.`),
        ...para(`${p.calls.toLocaleString('en-US')} model calls. ${p.tokens === t.total ? 'This equals the total on Overview exactly.' : `Overview shows ${t.total.toLocaleString('en-US')}, which should be the same. Please report this.`}`).map(dim),
        ...p.duplicates.flatMap(x => para(`Left out: ${x.calls.toLocaleString('en-US')} calls with ${x.tokens.toLocaleString('en-US')} tokens, ${x.reason}.`)),
        '', ...table([
          { label: 'File', drop: 0, cell: f => tilde(f.path, r.meta.home) }, { label: 'Agent', drop: 1, cell: f => name(f.agent) }, { label: 'Calls', right: true, drop: 2, cell: f => f.calls.toLocaleString('en-US') },
          { label: 'Tokens', right: true, drop: 0, cell: f => f.tokens.toLocaleString('en-US') },
        ], p.sources), ...(p.files > p.sources.length ? [dim(`The ${LIMIT} largest are listed.`)] : []),
        '', bold('Data quality'), ...r.meta.agents.flatMap(a => qualityNotes(a).flatMap(q => para(`${a.name}: ${q.text}`))),
      ]
    },
  ]
  const name = (id: string) => r.meta.agents.find(a => a.id === id)?.name ?? id
  function weeks(): string[] {
    const fits = Math.min(53, Math.floor((W - 5) / 2)), start = Math.max(0, r.calendar.length - fits * 7), all = r.calendar.slice(start - (start % 7)), max = Math.max(...all.map(c => c.total), 1)
    // The calendar starts on a Monday, so every seventh day begins a column.
    return ['Mon', '', 'Wed', '', 'Fri', '', 'Sun'].map((label, y) => `${dim(label.padEnd(4))}${all.filter((_, i) => i % 7 === y).map(c => heat(c.total / max)).join('')}`)
  }
  function heat(share: number, n = 2) {
    const level = share <= 0 ? 0 : Math.min(4, Math.ceil(Math.sqrt(share) * 4))
    return s.color === 256 ? sgr(`38;5;${[238, 24, 31, 39, 117][level]}`, (u ? '■' : '#').padEnd(n)) : (u ? '·░▒▓█' : '.-+*#')[level].padEnd(n)
  }
  function hours(): string[] {
    const n = W >= 78 ? 3 : 2, max = Math.max(...r.hours.flat(), 1)
    return [...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((label, y) => `${dim(`${label} `)}${r.hours[y].map(x => heat(x / max, n)).join('')}`), dim(`    ${[0, 6, 12, 18].map(h => String(h).padStart(2, '0').padEnd(6 * n)).join('')}`)]
  }

  const picked = v.agent ?? (base.agents?.length ? base.agents.join(', ') : null)
  const extra = [...(base.models ?? []), ...(base.projects ?? [])]
  const chosen = (on: boolean, label: string) => (on ? (s.color ? sgr('7', ` ${label} `) : `[${label}]`) : dim(` ${label} `))
  // Narrow terminals show the current tab and its neighbours instead of a cut-off row.
  const tabs = W >= 78 ? TABS.map((x, i) => chosen(i === v.tab, x)).join('') : `${chosen(true, TABS[v.tab])} ${dim(`${v.tab + 1} of ${TABS.length}`)}`
  const head = [
    `${W >= 94 ? `${bold('UsageBeacon')}  ` : ''}${tabs}`,
    `${W >= 78 ? `${RANGES.map(([n, label]) => chosen(n === v.days, label)).join('')}  ` : ''}${day(r.range.from, true)} to ${day(r.range.to, true)}  ${dim(plain([picked ? name(picked) : 'All agents', ...extra].join(', ')))}`,
    dim((u ? '─' : '-').repeat(W)),
  ]
  const body = t.total || v.tab === 6 ? pages[v.tab]() : para(r.range.first ? `No usage ${span}. Choose other dates with [ and ], or another agent with a.` : 'No usage found yet. Use any supported agent on this computer and this screen updates by itself.')
  if (!Number.isFinite(s.rows)) return [...head, ...body].map(l => clip(l, W).trimEnd())
  const room = Math.max(1, s.rows - head.length - 2), most = Math.max(0, body.length - room)
  v.scroll = Math.max(0, Math.min(v.scroll, most))
  // The most needed keys come first, because the last ones are left out when there is no room.
  const keys: string[] = []
  for (const k of ['q quit', '1-7 page', ...(most ? [`${u ? '↑↓' : 'j/k'} scroll ${v.scroll + 1}-${Math.min(body.length, v.scroll + room)} of ${body.length}`] : []), '[ ] range', 'a agent', ...(v.tab === 0 ? ['b split', 'c cost', 'i interval'] : v.tab === 4 ? ['s sort'] : []), ', . earlier/later']) if ([...keys, k].join('   ').length <= W) keys.push(k)
  const shown = body.slice(v.scroll, v.scroll + room)
  return [...head, ...shown, ...Array<string>(room - shown.length).fill(''), '', dim(keys.join('   '))].slice(0, s.rows).map(l => clip(l, W))
}

/** Applies a key. Returns false to quit. */
export function press(key: string, v: View, agents: string[], rows: number): boolean {
  const tab = (n: number) => { v.tab = (n + TABS.length) % TABS.length; v.scroll = 0 }
  const range = (step: number) => { const at = RANGES.findIndex(x => x[0] === v.days); v.days = RANGES[Math.max(0, Math.min(RANGES.length - 1, at < 0 ? 2 : at + step))][0]; v.back = 0; v.scroll = 0 }
  const page = Math.max(1, rows - 6)
  switch (key) {
    case 'q': case '\x03': case '\x04': case '\x1b': return false
    case '\x1b[C': case '\t': case 'l': tab(v.tab + 1); break
    case '\x1b[D': case '\x1b[Z': case 'h': tab(v.tab - 1); break
    case '\x1b[A': case 'k': v.scroll--; break
    case '\x1b[B': case 'j': v.scroll++; break
    case '\x1b[5~': v.scroll -= page; break
    case '\x1b[6~': case ' ': v.scroll += page; break
    case '\x1b[H': case '\x1b[1~': case 'g': v.scroll = 0; break
    case '\x1b[F': case '\x1b[4~': case 'G': v.scroll = Infinity; break
    case '[': range(-1); break
    case ']': range(1); break
    case ',': if (v.days !== 0) v.back++; break
    case '.': v.back = Math.max(0, v.back - 1); break
    case 'a': v.agent = [null, ...agents][(agents.indexOf(v.agent ?? '') + 2) % (agents.length + 1)]; v.scroll = 0; break
    case 'i': v.interval = ({ day: 'week', week: 'month', month: undefined } as const)[v.interval as 'day'] ?? (v.interval ? undefined : 'day'); break
    case 'b': v.split = ({ byAgent: 'byModel', byModel: 'byProject', byProject: 'byAgent' } as const)[v.split]; break
    case 'c': v.metric = v.metric ? 0 : 1; break
    case 's': v.sort = (v.sort + 1) % SORTS.length; v.scroll = 0; break
    default: if (key >= '1' && key <= String(TABS.length)) tab(Number(key) - 1)
  }
  return true
}

export function screenOf(out: NodeJS.WriteStream, env = process.env): Screen {
  const depth = env.NO_COLOR || env.TERM === 'dumb' ? 1 : env.FORCE_COLOR ? 8 : out.isTTY ? out.getColorDepth(env) : 1
  const unicode = process.platform === 'win32' ? Boolean(env.WT_SESSION || env.TERM_PROGRAM) : /utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '') && env.TERM !== 'linux'
  return { cols: out.columns || 100, rows: out.isTTY ? out.rows || 24 : Infinity, color: depth >= 8 ? 256 : depth >= 4 ? 16 : 0, unicode }
}

export async function runTui(app: App, base: Filters, days?: number): Promise<void> {
  const { stdin, stdout } = process
  const v = newView(days ?? (base.from || base.to ? null : 0))
  // Piped, or without a keyboard: print the overview once.
  if (!stdout.isTTY || !stdin.isTTY) {
    await Promise.race([app.updatePrices(), new Promise(r => setTimeout(r, 4000).unref())])
    stdout.write(render(v, load(app, v, base), base, { ...screenOf(stdout), rows: Infinity }).join('\n') + '\n')
    return app.close()
  }
  let data = load(app, v, base), today = dateOf(Date.now()), timer: NodeJS.Timeout | undefined, done = false
  const draw = () => { if (!done) stdout.write(`\x1b[H${render(v, data, base, screenOf(stdout)).join('\x1b[K\r\n')}\x1b[K\x1b[J`) }
  const reload = () => { today = dateOf(Date.now()); data = load(app, v, base); draw() }
  const restore = () => { if (!done) { done = true; clearTimeout(timer); stdin.setRawMode(false); stdout.write('\x1b[?25h\x1b[?1049l') } }
  await new Promise<void>((resolve, reject) => {
    const poll = async () => {
      try { if (await app.update() || today !== dateOf(Date.now())) reload() } catch { /* Tried again in two seconds; the last numbers stay on screen. */ }
      if (!done) timer = setTimeout(poll, 2000)
    }
    const key = (chunk: string) => {
      try {
        for (const [k] of chunk.matchAll(/\x1b(?:\[[\d;]*[A-Za-z~]|O[A-Za-z])?|[^\x1b]/g)) {
          const was = v.scroll, before = JSON.stringify({ ...v, scroll: 0 })
          if (!press(k.replace(/^\x1bO/, '\x1b['), v, data.report.options.agents.map(a => a[0]), stdout.rows)) return resolve()
          if (JSON.stringify({ ...v, scroll: 0 }) !== before) data = load(app, v, base)
          else if (v.scroll === was) continue
        }
        draw()
      } catch (e) { reject(e as Error) }
    }
    process.once('SIGTERM', resolve); process.once('SIGHUP', resolve); process.once('exit', restore)
    stdin.setRawMode(true).setEncoding('utf8').on('data', key).resume()
    stdout.on('resize', draw).write('\x1b[?1049h\x1b[?25l')
    draw()
    app.updatePrices().then(changed => { if (changed) reload() }, () => {})
    timer = setTimeout(poll, 2000)
  }).finally(restore)
  stdin.pause()
  app.close()
  process.exit(0)
}
