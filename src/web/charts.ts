import { fmtDay, fmtTokens, type Interval } from '../analytics.ts'
import { h, hideTip, key, rove, showTip, svg, withTip, type Child } from './dom.ts'

export interface Series { id: string; label: string; color: string; /** null leaves a gap, for days where the value does not exist. Only for a single series. */ values: (number | null)[] }
export type Look = 'area' | 'bars' | 'lines'
type Fmt = (n: number) => string

/** The top of an axis whose steps are round numbers. */
const niceMax = (max: number, steps: number) => { const s = max * 0.999 / steps, p = 10 ** Math.floor(Math.log10(s)); return steps * p * ([1, 1.5, 2, 3, 4, 5, 6, 8].find(m => m * p >= s) ?? 10) }
/** "80.0M" reads as "80M" on an axis. */
const tick = (s: string) => s.replace(/^[\d.]+(?=[KMB]$)/, n => String(+n)).replace(/\.00$/, '')
const toDate = (d: string) => new Date(`${d}T12:00:00`)
export const fmtBucket = (d: string, interval: Interval) =>
  interval === 'month' ? toDate(d).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : interval === 'week' ? `Week of ${toDate(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : fmtDay(d)

/** Redraws at the real width, so text and lines never scale. */
function sized(cls: string, height: number, draw: (width: number) => Element) {
  // The height is known before the first drawing, so a redraw does not move the page.
  const box = h('div', { class: cls, style: { 'min-height': `${height}px` } })
  let last = 0
  new ResizeObserver(([e]) => { const w = Math.floor(e.contentRect.width); if (w && w !== last) { last = w; box.replaceChildren(draw(w)) } }).observe(box)
  return box
}
/** A column standing on its lower edge, with the upper corners rounded. */
const column = (x: number, y: number, w: number, height: number, r = 0) => { r = Math.min(r, w / 2, height); return `M${x},${y + height}V${y + r}q0,${-r} ${r},${-r}H${x + w - r}q${r},0 ${r},${r}V${y + height}z` }

/** Values over time: stacked areas or columns, or separate lines to compare. Too few points for a line become columns. */
export function trend(dates: string[], series: Series[], o: {
  fmt: Fmt; interval: Interval; label: string; look?: Look; height?: number; max?: number
  /** Counts have no use for steps like 2.5. */ whole?: boolean
  /** Names the points when they are not dates. */ name?: (i: number, short: boolean) => string
  /** The last point is still filling up. */ open?: boolean
  /** A level to compare with, drawn as a broken line. */ level?: number
  /** Called with the first and last point of a stretch the reader dragged over. */ pick?: (a: number, b: number) => void
}) {
  const n = dates.length, height = o.height ?? 300, steps = height < 220 ? 2 : 4, look = n < 3 ? 'bars' : o.look ?? 'area', bars = look === 'bars', stacked = look !== 'lines'
  const sums = dates.map((_, i) => series.reduce((t, s) => t + (s.values[i] ?? 0), 0)), peak = Math.max(...(stacked ? sums : series.flatMap(s => s.values.map(v => v ?? 0))), 1e-9)
  // A level far above the data would flatten it, so it is left out.
  const level = o.level && o.level < peak * 2.5 ? o.level : 0
  const nice = niceMax(Math.max(peak, level), steps), top = o.max ?? (o.whole ? steps * Math.ceil(nice / steps) : nice)
  const name = o.name ?? ((i, short) => (short ? toDate(dates[i]).toLocaleDateString('en-US', o.interval === 'month' ? { month: 'short', year: 'numeric' } : { month: 'short', day: 'numeric' }) : fmtBucket(dates[i], o.interval)))
  return sized('chart', height, width => {
    const m = { l: 46, r: 6, t: 10, b: 24 }, w = width - m.l - m.r, H = height - m.t - m.b, slot = w / n, bw = Math.max(1, Math.min(28, slot * 0.72))
    const x = (i: number) => m.l + (bars ? (i + 0.5) * slot : i * w / (n - 1)), y = (v: number) => m.t + H - v / top * H
    const root = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', tabindex: 0, class: o.pick && 'brush', 'aria-label': `${o.label}. Use the arrow keys to read values.` })
    const cross = svg('rect', { class: bars ? 'slot' : 'cross', y: m.t, height: H, width: bars ? slot : 1, visibility: 'hidden' }), band = svg('rect', { class: 'band', y: m.t, height: H, visibility: 'hidden' }), dots = svg('g', { class: 'dots' }), marks = svg('g', { class: 'marks' })
    if (bars) root.append(cross)
    for (let i = 0; i <= steps; i++) {
      const v = top * i / steps
      root.append(svg('line', { class: i ? 'grid' : 'base', x1: m.l, x2: width - m.r, y1: y(v), y2: y(v) }), svg('text', { class: 'tick', x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, tick(o.fmt(v))))
    }
    const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(w / 78))))
    for (let i = 0; i < n; i += step) {
      root.append(svg('text', { class: 'tick', x: x(i), y: height - 6, 'text-anchor': width - x(i) < 22 ? 'end' : 'middle' }, name(i, true)))
    }
    const base = new Array<number>(n).fill(0), highest = dates.map((_, i) => series.findLastIndex(s => s.values[i]))
    const tops: (number | null)[][] = []
    series.forEach((s, k) => {
      const lo = stacked ? [...base] : base, group = svg('g', { class: 'series', 'data-id': s.id, style: { '--c': s.color } })
      const hi = s.values.map((v, i) => (v === null ? null : lo[i] + v))
      if (stacked) hi.forEach((v, i) => { base[i] = v ?? base[i] })
      tops.push(hi)
      if (bars) {
        s.values.forEach((v, i) => {
          if (!v) return
          const from = y(lo[i]), to = y(hi[i]!), gap = lo[i] && from - to > 3 ? 1.5 : 0
          group.append(svg('path', { class: 'fill', d: column(x(i) - bw / 2, to, bw, Math.max(1, from - to - gap), k === highest[i] ? 3 : 0) }))
        })
      } else {
        const at = (v: number, i: number) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`, runs: number[][] = []
        hi.forEach((v, i) => { if (v === null) return; if (i && hi[i - 1] !== null) runs.at(-1)!.push(i); else runs.push([i]) })
        for (const run of runs) {
          if (stacked) group.append(svg('path', { class: series.length > 1 ? 'wash' : 'wash soft', d: `M${run.map(i => at(hi[i]!, i)).join('L')}L${run.map(i => at(lo[i], i)).reverse().join('L')}Z` }))
          // Where a series has nothing, its edge would only repaint the one below.
          group.append(run.length > 1 ? svg('path', { class: 'line', d: run.map((i, j) => `${j && (s.values[i] || s.values[run[j - 1]]) ? 'L' : 'M'}${at(hi[i]!, i)}`).join('') }) : svg('circle', { class: 'dot', cx: x(run[0]), cy: y(hi[run[0]]!), r: 2.5 }))
        }
      }
      marks.append(group)
    })
    root.append(marks)
    if (level) root.append(svg('line', { class: 'level', x1: m.l, x2: width - m.r, y1: y(level), y2: y(level) }))
    if (!bars) root.append(cross)
    root.append(dots, band)
    let at = -1, anchor = -1
    const show = (i: number, cx: number, cy: number) => {
      at = Math.max(0, Math.min(n - 1, i))
      cross.setAttribute('x', String(bars ? m.l + at * slot : x(at) - 0.5)); cross.setAttribute('visibility', 'visible')
      dots.replaceChildren(...(bars ? [] : series.flatMap((s, k) => (s.values[at] ? [svg('circle', { class: 'dot ring', style: { '--c': s.color }, cx: x(at), cy: y(tops[k][at]!), r: 4 })] : []))))
      const rows = series.filter(s => s.values[at]).sort((a, b) => b.values[at]! - a.values[at]!)
      showTip(cx, cy, h('b', null, name(at, false), o.open && at === n - 1 && h('span', null, ' so far')),
        h('table', null, (rows.length ? rows : series.slice(0, 1)).map(s => h('tr', null, h('td', null, s.values[at] === null ? 'None' : o.fmt(s.values[at]!)), h('td', null, rows.length > 0 && series.length > 1 && key(s.color, 'dash'), rows.length || series.length === 1 ? s.label : 'No usage'))),
          rows.length > 1 && h('tr', { class: 'sum' }, h('td', null, o.fmt(sums[at])), h('td', null, 'Total'))))
    }
    const hide = () => { at = -1; cross.setAttribute('visibility', 'hidden'); dots.replaceChildren(); hideTip() }
    const index = (e: PointerEvent) => { const px = e.clientX - root.getBoundingClientRect().left - m.l; return Math.max(0, Math.min(n - 1, bars ? Math.floor(px / slot) : Math.round(px / w * (n - 1)))) }
    const stretch = (i: number) => { const a = Math.min(anchor, i), b = Math.max(anchor, i), l = bars ? m.l + a * slot : x(a), r = bars ? m.l + (b + 1) * slot : x(b); band.setAttribute('x', String(l)); band.setAttribute('width', String(r - l)); band.setAttribute('visibility', 'visible'); return [a, b] as const }
    root.addEventListener('pointerdown', e => { if (!o.pick || (e as PointerEvent).pointerType === 'touch') return; anchor = index(e as PointerEvent); root.setPointerCapture((e as PointerEvent).pointerId) })
    root.addEventListener('pointermove', e => {
      const p = e as PointerEvent, i = index(p)
      show(i, p.clientX, p.clientY)
      if (anchor < 0 || i === anchor) return band.setAttribute('visibility', 'hidden')
      const [a, b] = stretch(i)
      showTip(p.clientX, p.clientY, h('b', null, `${name(a, false)} to ${name(b, false).replace('Week of', 'week of')}`), h('div', null, `${o.fmt(sums.slice(a, b + 1).reduce((t, v) => t + v, 0))}. Release to see only these dates.`))
    })
    const drop = () => { anchor = -1; band.setAttribute('visibility', 'hidden') }
    root.addEventListener('pointerup', e => { const from = anchor, i = index(e as PointerEvent); drop(); if (from >= 0 && from !== i) { hide(); o.pick!(Math.min(from, i), Math.max(from, i)) } })
    root.addEventListener('pointercancel', () => { drop(); hide() })
    root.addEventListener('pointerleave', () => { if (anchor < 0) hide() })
    root.addEventListener('blur', hide)
    root.addEventListener('keydown', e => {
      const move = { ArrowLeft: at < 0 ? n - 1 : at - 1, ArrowRight: at + 1, Home: 0, End: n - 1 }[(e as KeyboardEvent).key]
      if (move === undefined) return
      e.preventDefault()
      const b = root.getBoundingClientRect(), i = Math.max(0, Math.min(n - 1, move))
      show(i, b.left + x(i), b.top + height / 3)
    })
    return root
  })
}

export function spark(values: number[], color: string) {
  const max = Math.max(...values, 1), n = values.length, W = 88, H = 22
  const at = (v: number, i: number) => `${(n > 1 ? i * W / (n - 1) : W / 2).toFixed(1)},${(H - 2 - v / max * (H - 4)).toFixed(1)}`
  return svg('svg', { class: 'spark', width: W, height: H, viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true', style: { '--c': color } },
    n > 1 ? [svg('path', { class: 'wash soft', d: `M0,${H}L${values.map(at).join('L')}L${W},${H}Z` }), svg('path', { class: 'line', d: `M${values.map(at).join('L')}` })] : svg('circle', { class: 'dot', cx: W / 2, cy: H / 2, r: 3 }))
}

/** Ranked horizontal bars. Each row is a link that filters by it. */
export function ranked(rows: { label: string; tip?: () => Child[]; value: number; text: string; sub?: string; color: string; href?: string }[]) {
  const max = Math.max(...rows.map(r => r.value), 1e-9)
  return h('ol', { class: 'ranked' }, rows.map(r => {
    const row = h(r.href ? 'a' : 'div', { href: r.href }, h('span', { class: 'name' }, r.label), h('span', { class: 'value' }, r.text), h('small', null, r.sub ?? ''), h('span', { class: 'track' }, h('i', { style: { width: `${Math.max(0.6, r.value / max * 100)}%`, '--c': r.color } })))
    return h('li', null, r.tip ? withTip(row, r.tip) : row)
  }))
}

/** Parts of a whole on one line. */
export function proportion(label: string, parts: { label: string; value: number; text: string; color: string }[]) {
  const shown = parts.filter(p => p.value > 0), sum = shown.reduce((t, p) => t + p.value, 0), pct = (v: number) => `${(v / sum * 100).toFixed(v / sum < 0.1 ? 1 : 0)}%`
  return h('div', { class: 'proportion', role: 'img', 'aria-label': `${label}: ${shown.map(p => `${p.label} ${pct(p.value)}`).join(', ')}` },
    shown.map(p => withTip(h('i', { style: { 'flex-grow': p.value / sum, '--c': p.color } }), () => [h('b', null, p.label), h('div', null, `${p.text}, ${pct(p.value)}`)])))
}

/** Numbers in rows and columns, shaded by size. */
export function matrix(corner: string, cols: Child[], rows: { name: Child; cells: number[] }[]) {
  const max = Math.max(...rows.flatMap(r => r.cells), 1)
  return h('div', { class: 'scroll' }, h('table', { class: 'data matrix' }, h('thead', null, h('tr', null, h('th', { scope: 'col' }, corner), cols.map(c => h('th', { scope: 'col', class: 'num' }, c)))),
    h('tbody', null, rows.map(r => h('tr', null, h('th', { scope: 'row' }, r.name), r.cells.map(v => h('td', { class: 'num' }, h('span', { style: { '--v': `${v ? 6 + Math.sqrt(v / max) * 38 : 0}%` } }, v ? fmtTokens(v) : ''))))))))
}

const STEPS = 6
/** Shade 0 is empty. The rest split the active values into equal-sized groups, so one huge day does not flatten the others. */
export function shades(values: number[]) {
  const active = values.filter(v => v > 0).sort((a, b) => a - b)
  const cuts = Array.from({ length: STEPS - 1 }, (_, i) => active[Math.floor(active.length * (i + 1) / STEPS)])
  return (v: number) => (v <= 0 ? 0 : 1 + cuts.filter(c => v > c).length)
}
const legend = () => h('p', { class: 'scale' }, 'Less', Array.from({ length: STEPS + 1 }, (_, i) => h('i', { class: `h${i}` })), 'More')

export function calendar(days: { date: string; total: number; cost: number }[], pick: (date: string) => void, cost: Fmt) {
  // A year at most, starting later when there is less to show, so the days are drawn larger.
  const year = days.slice(-371), list = year.slice(Math.max(0, Math.min(year.findIndex(d => d.total), year.length - 182))), lead = (toDate(list[0].date).getDay() + 6) % 7, shade = shades(list.map(d => d.total)), weeks = Math.ceil((lead + list.length) / 7), last = list.findLastIndex(d => d.total)
  const box = sized('year', 102, width => {
    const gap = 3, L = 30, T = 18, pitch = Math.max(12, Math.min(23, (width - L + gap) / weeks)), cell = pitch - gap, W = Math.max(width, L + weeks * pitch), H = T + 7 * pitch
    const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': 'Tokens per day. Use the arrow keys to move between days.' })
    ;['Mon', 'Wed', 'Fri'].forEach((d, i) => root.append(svg('text', { class: 'tick', x: 0, y: T + i * 2 * pitch + cell / 2 + 4 }, d)))
    let month = ''
    const months: [col: number, text: string][] = []
    const cells = list.map((d, i) => {
      const col = Math.floor((i + lead) / 7), row = (i + lead) % 7
      if (d.date.slice(0, 7) !== month) { month = d.date.slice(0, 7); months.push([col, toDate(d.date).toLocaleDateString('en-US', { month: 'short' })]) }
      const mark = svg('rect', { class: `cell h${shade(d.total)}`, x: L + col * pitch, y: T + row * pitch, width: cell, height: cell, rx: 2.5, tabindex: i === last ? 0 : -1, role: d.total ? 'button' : 'img', 'aria-label': `${fmtDay(d.date)}: ${d.total ? `${fmtTokens(d.total)} tokens` : 'no usage'}` })
      if (d.total) {
        mark.addEventListener('click', () => pick(d.date))
        mark.addEventListener('keydown', e => { if ((e as KeyboardEvent).key === 'Enter') pick(d.date) })
      }
      return withTip(mark, () => [h('b', null, fmtDay(d.date)), h('div', null, d.total ? `${fmtTokens(d.total)} tokens, about ${cost(d.cost)}` : 'No usage')])
    })
    root.append(...cells)
    // A month with only a few days at the edge has no room for its name.
    months.forEach(([col, text], i) => { if ((months[i + 1]?.[0] ?? weeks + 1) - col > 2) root.append(svg('text', { class: 'tick', x: L + col * pitch, y: 10 }, text)) })
    // Newest weeks matter most when the year does not fit.
    requestAnimationFrame(() => { box.scrollLeft = box.scrollWidth })
    return rove(root, () => cells as unknown as HTMLElement[], { ArrowDown: 1, ArrowUp: -1, ArrowRight: 7, ArrowLeft: -7 })
  })
  return h('div', null, box, legend())
}

export function hourGrid(hours: number[][]) {
  const flat = hours.flat(), shade = shades(flat), most = flat.indexOf(Math.max(...flat)), names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], hh = (n: number) => `${String(n % 24).padStart(2, '0')}:00`
  const cells = flat.map((v, i) => { const at = `${names[Math.floor(i / 24)]}, ${hh(i % 24)} to ${hh(i % 24 + 1)}`; return withTip(h('i', { class: `h${shade(v)}`, role: 'img', tabindex: i === most ? 0 : -1, 'aria-label': `${at}: ${fmtTokens(v)} tokens` }), () => [h('b', null, at), h('div', null, v ? `${fmtTokens(v)} tokens` : 'No usage')]) })
  return h('div', null, rove(h('div', { class: 'hours', role: 'group', 'aria-label': 'Tokens by weekday and hour. Use the arrow keys to move between hours.' },
    names.map((name, d) => [h('span', null, name), cells.slice(d * 24, d * 24 + 24)]),
    h('span'), Array.from({ length: 24 }, (_, hr) => h('span', { class: 'hr' }, hr % 6 ? '' : hh(hr)))), () => cells, { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 24, ArrowUp: -24 }), legend())
}

/** Usage of one session on a real time axis. */
export function timeBars(points: { slot: number; total: number; cost: number }[], first: number, last: number, cost: Fmt) {
  const span = Math.max(last - first, 9e5), start = points[0]?.slot ?? first, end = Math.max(start + span, (points.at(-1)?.slot ?? last) + 9e5), max = niceMax(Math.max(...points.map(p => p.total), 1), 2)
  const time = (t: number) => new Date(t).toLocaleString('en-US', { ...(span > 864e5 && { month: 'short', day: 'numeric' }), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return sized('chart', 200, width => {
    const m = { l: 46, r: 6, t: 10, b: 24 }, w = width - m.l - m.r, H = 200 - m.t - m.b, bw = Math.max(3, Math.min(28, w * 9e5 / (end - start) - 2))
    const x = (t: number) => m.l + (t - start) / (end - start) * w, y = (v: number) => m.t + H - v / max * H
    const root = svg('svg', { width, height: 200, viewBox: `0 0 ${width} 200`, role: 'img', 'aria-label': 'Tokens over the session, in steps of 15 minutes' })
    for (const v of [0, max / 2, max]) root.append(svg('line', { class: v ? 'grid' : 'base', x1: m.l, x2: width - m.r, y1: y(v), y2: y(v) }), svg('text', { class: 'tick', x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, tick(fmtTokens(v))))
    root.append(svg('text', { class: 'tick', x: m.l, y: 194 }, time(start)), svg('text', { class: 'tick', x: width - m.r, y: 194, 'text-anchor': 'end' }, time(end)))
    for (const p of points) {
      const hit = svg('g', { class: 'hit' }, svg('rect', { class: 'slot', x: x(p.slot) - 1, y: m.t, width: Math.max(bw + 4, 8), height: H }), svg('path', { class: 'fill', style: { '--c': 'var(--lamp)' }, d: column(x(p.slot) + 1, y(p.total), bw, m.t + H - y(p.total), 3) }))
      root.append(withTip(hit, () => [h('b', null, time(p.slot)), h('div', null, `${fmtTokens(p.total)} tokens, about ${cost(p.cost)}`)]))
    }
    return root
  })
}

/** The whole history as thin columns, with the selected dates lit. Dragging across it, or from an end of the lit part, sets the date range. */
export function historyStrip(all: { date: string; total: number }[], range: { from: string; to: string }, first: string | null, pick: (from: string, to: string) => void) {
  const start = Math.max(0, Math.min(all.findIndex(d => d.date >= (first ?? '')), all.length - 120)), days = all.slice(start), n = days.length, max = Math.max(...days.map(d => d.total), 1), H = 36
  return sized('history', 54, width => {
    const step = width / n, root = svg('svg', { width, height: H + 18, viewBox: `0 0 ${width} ${H + 18}`, role: 'img', 'aria-label': `Tokens per day since ${fmtDay(days[0].date)}. Drag to choose dates, or use the date button above.` })
    // The square root keeps quiet days visible next to a huge one.
    const size = (v: number) => (v ? Math.max(2, Math.sqrt(v / max) * (H - 5)) : 0)
    const beam = svg('rect', { class: 'beam', y: 0, height: H }), ends = [0, 1].map(() => svg('rect', { class: 'end', y: 0, width: 2, height: H, rx: 1 })), bars = days.map((d, i) => svg('rect', { x: i * step, width: Math.max(1, step - (step > 3 ? 1 : 0)), y: H - size(d.total), height: size(d.total) }))
    const paint = (a: number, b: number) => { bars.forEach((r, i) => r.setAttribute('class', i >= a && i <= b ? 'in' : 'out')); beam.setAttribute('x', String(a * step)); beam.setAttribute('width', String(Math.max(0, (b - a + 1) * step))); ends[0].setAttribute('x', String(a * step - 1)); ends[1].setAttribute('x', String((b + 1) * step - 1)) }
    const from = Math.max(0, days.findIndex(d => d.date >= range.from)), to = days.findLastIndex(d => d.date <= range.to)
    paint(from, to)
    root.append(beam, ...bars, svg('line', { class: 'base', x1: 0, x2: width, y1: H, y2: H }), ...ends)
    let shown = -99
    days.forEach((d, i) => { if (d.date.endsWith('-01') && i * step - shown > 56 && width - i * step > 40) { shown = i * step; root.append(svg('text', { class: 'tick', x: shown, y: H + 14 }, toDate(d.date).toLocaleDateString('en-US', d.date.slice(5, 7) === '01' ? { month: 'short', year: 'numeric' } : { month: 'short' }))) } })
    let anchor = -1
    const place = (e: Event) => (e as PointerEvent).clientX - root.getBoundingClientRect().left, index = (e: Event) => Math.max(0, Math.min(n - 1, Math.floor(place(e) / step)))
    const end = (e: Event) => { const px = place(e); return Math.abs(px - from * step) < 7 ? to : Math.abs(px - (to + 1) * step) < 7 ? from : -1 }
    root.addEventListener('pointerdown', e => { const other = end(e); anchor = other < 0 ? index(e) : other; root.setPointerCapture((e as PointerEvent).pointerId); if (other < 0) paint(anchor, anchor) })
    root.addEventListener('pointermove', e => {
      const i = index(e), { clientX, clientY } = e as PointerEvent
      if (anchor < 0) { root.style.cursor = end(e) < 0 ? '' : 'ew-resize'; return showTip(clientX, clientY, h('b', null, fmtDay(days[i].date)), h('div', null, days[i].total ? `${fmtTokens(days[i].total)} tokens` : 'No usage')) }
      const [a, b] = anchor < i ? [anchor, i] : [i, anchor]
      paint(a, b)
      showTip(clientX, clientY, h('b', null, `${fmtDay(days[a].date)} to ${fmtDay(days[b].date)}`), h('div', null, `${fmtTokens(days.slice(a, b + 1).reduce((t, d) => t + d.total, 0))} tokens`))
    })
    root.addEventListener('pointerup', e => { if (anchor < 0) return; const i = index(e), [a, b] = anchor < i ? [anchor, i] : [i, anchor]; anchor = -1; hideTip(); pick(days[a].date, days[b].date) })
    root.addEventListener('pointercancel', () => { anchor = -1; paint(from, to); hideTip() })
    root.addEventListener('pointerleave', () => { if (anchor < 0) hideTip() })
    return root
  })
}
