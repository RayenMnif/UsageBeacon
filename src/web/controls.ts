import { addDays, fmtDay } from '../analytics.ts'
import { h, rove, svg, type Child } from './dom.ts'

const ICONS = {
  overview: 'M2.5 2.5H7v6H2.5zM9 2.5h4.5V6H9zM9 8h4.5v5.5H9zM2.5 10.5H7v3H2.5z',
  agents: 'M2 3h12v10H2zM4.8 6.2l2 1.8-2 1.8M8.6 10h2.6',
  models: 'M8 1.8 13.5 5v6L8 14.2 2.5 11V5zM2.7 5.1 8 8.1l5.3-3M8 8.1v6',
  projects: 'M1.8 12.7V3.4h4.4l1.5 1.8h6.5v7.5z',
  sessions: 'M8 4.6V8l2.3 1.6M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0z',
  insights: 'M6.4 14.2h3.2M8 1.8a4.4 4.4 0 0 0-2.7 7.9c.5.4.7.9.7 1.4v.9h4v-.9c0-.5.2-1 .7-1.4A4.4 4.4 0 0 0 8 1.8z',
  settings: 'M2 4.8h6.2M11.8 4.8H14M2 11.2h2.2M7.8 11.2H14M11.8 4.8a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0zM7.8 11.2a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0z',
  calendar: 'M2.2 3.4h11.6v10.2H2.2zM2.2 6.6h11.6M5.3 1.8v3M10.7 1.8v3',
  filter: 'M2.5 4.2h11M4.8 8h6.4M6.8 11.8h2.4',
  down: 'M4.6 6.4 8 9.8l3.4-3.4', left: 'M9.7 4.6 6.3 8l3.4 3.4', right: 'M6.3 4.6 9.7 8l-3.4 3.4',
  check: 'M3.6 8.4l2.9 2.9 5.9-6.5', close: 'M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6', menu: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11',
  auto: 'M1.8 2.8h12.4v8H1.8zM5.5 13.6h5M8 10.8v2.8',
  light: 'M10.8 8a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 0 1 5.6 0zM8 1.5v1.2M8 13.3v1.2M1.5 8h1.2M13.3 8h1.2M3.4 3.4l.8.8M11.8 11.8l.8.8M3.4 12.6l.8-.8M11.8 4.2l.8-.8',
  dark: 'M13.3 9.6A5.6 5.6 0 0 1 6.4 2.7a5.6 5.6 0 1 0 6.9 6.9z',
  area: 'M2 13.2V9.4L5.6 6l3 2.4L14 3.4v9.8z', bars: 'M3.5 13.5V8.8M8 13.5v-11M12.5 13.5V6', lines: 'M2 8.4l3.6-4 3 2.8L14 2.8M2 13l4-2.6 3.5 1.4L14 8.4', table: 'M2.2 3h11.6v10H2.2zM2.2 6.4h11.6M2.2 9.7h11.6M6.3 6.4V13',
  up: 'M2.8 11.4l4-4L9 9.6l4.2-4.4M9.9 5.2h3.3v3.3', fall: 'M2.8 5l4 4L9 6.8l4.2 4.4M9.9 11.2h3.3V7.9',
  warn: 'M8 2.4 14.2 13.2H1.8zM8 6.6v3M8 11.3v.1', info: 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0zM8 7.4v3.4M8 5.2v.1',
}
export type Icon = keyof typeof ICONS
export const icon = (name: Icon) => svg('svg', { class: 'icon', width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] }))

/** A button with a panel below it. The panel is built when it opens, so a closed one holds nothing that could take the focus. */
export function menu(label: string, face: Child, panel: () => Child, o: { cls?: string; closed?: () => void } = {}) {
  const pop = h('div', { class: 'pop' })
  const box: HTMLDetailsElement = h('details', { class: `menu ${o.cls ?? ''}`, ontoggle: () => { if (!box.open) { pop.replaceChildren(); o.closed?.() } } },
    h('summary', { 'aria-label': label, onclick: () => { if (!box.open) pop.replaceChildren(h('div', null, panel())) } }, face, icon('down')), pop)
  return box
}
export const shut = (box: HTMLDetailsElement) => { box.open = false; box.querySelector('summary')!.focus() }

/** A form field that picks one of a list. */
export function picker(name: string, label: string, options: [id: string, text: string][]) {
  const input = h('input', { type: 'hidden', name, value: options[0][0] }), face = h('span', null, options[0][1])
  const box: HTMLDetailsElement = menu(label, face, () => rove(h('div', { class: 'items' }, options.map(([id, text]) =>
    h('button', { type: 'button', 'aria-pressed': String(id === input.value), onclick: () => { input.value = id; face.textContent = text; shut(box) } }, h('span', null, text), id === input.value && icon('check')))), () => [...box.querySelectorAll<HTMLElement>('.items button')], { ArrowDown: 1, ArrowUp: -1 }))
  return h('div', { class: 'field' }, input, box)
}
/** A form field for one day, or none. */
export function dateField(name: string, label: string, none: string, max: string) {
  const input = h('input', { type: 'hidden', name, value: '' }), face = h('span', null, none), set = (day: string) => { input.value = day; face.textContent = day ? longDay(day) : none; shut(box) }
  const box: HTMLDetailsElement = menu(label, [icon('calendar'), face], () => [monthGrid({ from: input.value, to: input.value, max, single: true, pick: set }), input.value && h('button', { type: 'button', class: 'link', onclick: () => set('') }, none)])
  return h('div', { class: 'field' }, input, box)
}

const noon = (d: string) => new Date(`${d}T12:00:00`)
export const longDay = (d: string) => noon(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/** One month of days. A range takes two choices, a single day takes one. */
export function monthGrid(o: { from: string; to: string; max: string; single?: boolean; /** How busy a day was, 0 to 6. */ shade?: (day: string) => number; pick: (from: string, to: string) => void }) {
  const box = h('div', { class: 'month' }), hint = h('p', { class: 'hint', 'aria-live': 'polite' }, 'Choose the first day')
  let month = (o.to || o.max).slice(0, 7), start = ''
  const draw = (focus = '') => {
    const first = `${month}-01`, days: string[] = []
    for (let d = first; d.startsWith(month); d = addDays(d, 1)) days.push(d)
    const tab = [focus, o.to, days.findLast(d => d <= o.max)!].find(d => days.includes(d))
    const cells = days.map((d, i) => h('button', { type: 'button', class: d === o.max ? 'today' : '', tabindex: d === tab ? 0 : -1, disabled: d > o.max, 'aria-label': fmtDay(d), style: i ? undefined : { 'grid-column-start': (noon(first).getDay() + 6) % 7 + 1 },
      onpointerenter: () => { if (start) paint(start, d) },
      onclick: () => { if (o.single) return o.pick(d, d); if (start) return o.pick(...(start < d ? [start, d] : [d, start]) as [string, string]); start = d; hint.textContent = 'Now choose the last day'; paint(d, d) } }, String(+d.slice(8)), o.shade && h('i', { class: `h${o.shade(d)}` })))
    const paint = (a: string, b: string) => { if (a > b) [a, b] = [b, a]; cells.forEach((c, i) => { c.classList.toggle('in', days[i] >= a && days[i] <= b); c.classList.toggle('edge', days[i] === a || days[i] === b); c.setAttribute('aria-pressed', String(days[i] >= a && days[i] <= b)) }) }
    paint(start || o.from, start || o.to)
    const turn = (to: string) => () => { month = to; draw(); box.querySelector<HTMLElement>(to < days[0].slice(0, 7) ? 'button' : 'button:nth-of-type(2)')?.focus() }
    box.replaceChildren(
      h('div', { class: 'turn' }, h('button', { type: 'button', 'aria-label': 'Previous month', onclick: turn(addDays(first, -1).slice(0, 7)) }, icon('left')), h('b', { 'aria-live': 'polite' }, noon(first).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })), h('button', { type: 'button', 'aria-label': 'Next month', disabled: addDays(first, 31) > o.max && days.at(-1)! >= o.max, onclick: turn(addDays(days.at(-1)!, 1).slice(0, 7)) }, icon('right'))),
      h('div', { class: 'days', onkeydown: (e: Event) => {
        const at = days[cells.indexOf(document.activeElement as HTMLButtonElement)], step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, PageUp: -28, PageDown: 28 } as Record<string, number>)[(e as KeyboardEvent).key]
        if (!at || !step) return
        e.preventDefault()
        const next = addDays(at, step) > o.max ? o.max : addDays(at, step)
        if (next.startsWith(month)) cells[days.indexOf(next)].focus(); else { month = next.slice(0, 7); draw(next); box.querySelector<HTMLElement>('.days [tabindex="0"]')!.focus() }
      } }, ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(d => h('span', { 'aria-hidden': 'true' }, d)), cells),
      o.single ? '' : hint)
  }
  draw()
  return box
}
