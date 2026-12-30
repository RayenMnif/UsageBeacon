export type Child = Node | string | number | null | undefined | false | Child[]
type Props = Record<string, unknown> & { style?: Record<string, string | number> }

function build(el: Element, props: Props | null, children: Child[]) {
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'style') for (const [name, value] of Object.entries(v as object)) (el as HTMLElement).style.setProperty(name, String(value))
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener)
    else if (k === 'value' || k === 'checked') (el as any)[k] = v
    else el.setAttribute(k, v === true ? '' : String(v))
  }
  // Strings only ever become text, so names found in logs cannot inject markup.
  const add = (c: Child): void => { if (Array.isArray(c)) c.forEach(add); else if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c)) }
  add(children)
  return el
}
export const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...children: Child[]) => build(document.createElement(tag), props, children) as HTMLElementTagNameMap[K]
export const svg = (tag: string, props: Props | null = null, ...children: Child[]) => build(document.createElementNS('http://www.w3.org/2000/svg', tag), props, children) as SVGElement

/** Replaces what an element shows. The control that had the keyboard focus gets it back, so a redraw does not send the reader to the top. */
export function swap(el: Element, ...content: (Node | string)[]) {
  const controls = () => [...el.querySelectorAll<HTMLElement>('a, button, input, select, summary')], old = document.activeElement as HTMLElement, at = controls().indexOf(old)
  el.replaceChildren(...content)
  const next = controls()[at]
  if (next?.tagName === old?.tagName) next?.focus({ preventScroll: true })
}

const tip = document.getElementById('tip')!
/** Shows the tooltip next to a point on screen, kept inside the window. */
export function showTip(x: number, y: number, ...content: Child[]) {
  tip.replaceChildren()
  build(tip, null, content)
  tip.hidden = false
  const { width, height } = tip.getBoundingClientRect()
  tip.style.left = `${Math.max(8, x + 16 + width > innerWidth - 8 ? x - width - 16 : x + 16)}px`
  tip.style.top = `${Math.max(8, Math.min(y - height / 2, innerHeight - height - 8))}px`
}
export const hideTip = () => { tip.hidden = true }
/** Tooltip on hover and on keyboard focus. */
export function withTip<T extends Element>(el: T, content: () => Child[]): T {
  el.addEventListener('pointermove', e => showTip((e as PointerEvent).clientX, (e as PointerEvent).clientY, ...content()))
  el.addEventListener('pointerleave', hideTip)
  el.addEventListener('focus', () => { const b = el.getBoundingClientRect(); showTip(b.right, b.top + b.height / 2, ...content()) })
  el.addEventListener('blur', hideTip)
  return el
}
/** Arrow keys move the focus between items. Each key stands for a number of places. */
export function rove<T extends Element>(root: T, items: () => HTMLElement[], steps: Record<string, number>): T {
  root.addEventListener('keydown', e => {
    const step = steps[(e as KeyboardEvent).key], list = items(), next = list[list.indexOf(document.activeElement as HTMLElement) + step]
    if (!next) return
    e.preventDefault()
    next.focus()
  })
  return root
}
export const key = (color: string, shape = 'swatch') => h('i', { class: shape, style: { '--c': color }, 'aria-hidden': 'true' })
