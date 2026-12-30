import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { columns, exists, num, roots, upsert, walk } from '../util.ts'

type Message = Map<number, (number | Buffer)[]>

/** Decodes the wire format only; Antigravity's schema is not public. Returns undefined when the bytes are not a message. */
export function decode(buf: Buffer): Message | undefined {
  const out: Message = new Map()
  let i = 0
  const varint = () => {
    let v = 0, scale = 1
    for (;;) {
      if (i >= buf.length || scale > 2 ** 63) return NaN
      const b = buf[i++]
      v += (b & 127) * scale
      if (b < 128) return v
      scale *= 128
    }
  }
  while (i < buf.length) {
    const tag = varint(), field = Math.floor(tag / 8), type = tag % 8
    if (!field || Number.isNaN(tag)) return
    let value: number | Buffer
    if (type === 0) value = varint()
    else {
      const len = type === 1 ? 8 : type === 5 ? 4 : type === 2 ? varint() : NaN
      if (!(i + len <= buf.length)) return
      value = buf.subarray(i, i += len)
    }
    if (typeof value === 'number' && Number.isNaN(value)) return
    const list = out.get(field)
    if (list) list.push(value); else out.set(field, [value])
  }
  return out
}
const subs = (m: Message | undefined, f: number) => (m?.get(f) ?? []).flatMap(v => (Buffer.isBuffer(v) ? decode(v) ?? [] : []))
const sub = (m: Message | undefined, f: number): Message | undefined => subs(m, f)[0]
const int = (m: Message | undefined, f: number) => num(m?.get(f)?.[0])
const text = (m: Message | undefined, f: number) => {
  const v = m?.get(f)?.[0]
  const s = Buffer.isBuffer(v) ? v.toString('utf8') : ''
  return /^[\x20-\x7e]+$/.test(s) ? s : undefined
}
const stamp = (m: Message | undefined) => (int(m, 1) > 1.5e9 && int(m, 1) < 4e9 ? int(m, 1) * 1000 + Math.floor(int(m, 2) / 1e6) : 0)

const MODELS: Record<number, string> = { 246: 'gemini-2.5-pro', 312: 'gemini-2.5-flash', 313: 'gemini-2.5-flash', 329: 'gemini-2.5-flash', 330: 'gemini-2.5-flash-lite', 281: 'claude-sonnet-4', 282: 'claude-sonnet-4', 290: 'claude-opus-4', 291: 'claude-opus-4', 333: 'claude-sonnet-4-5', 334: 'claude-sonnet-4-5', 340: 'claude-haiku-4-5', 341: 'claude-haiku-4-5', 342: 'gpt-oss-120b' }
const PLACEHOLDERS: [string, number[]][] = [
  ['gemini-3.8-flash', [318, 319, 320]], ['gemini-3.7-flash', [298, 299, 300]], ['gemini-3.6-flash', [71, 72, 73]], ['gemini-3.5-flash', [132, 133, 187, 20]],
  ['gemini-4-argon', [417, 418, 419]], ['gemini-3.1-pro', [36, 37, 16]], ['gemini-3.1-flash-lite', [50]], ['gemini-3-flash-preview', [18, 84, 47]],
  ['claude-opus-5-5', [402]], ['claude-opus-4-6', [26]], ['claude-sonnet-4-6', [35]],
]
const modelName = (name: string | undefined, id: number) => {
  const m = Number(/^model_placeholder_m(\d+)$/i.exec(name ?? '')?.[1] ?? (id >= 1000 ? id - 1000 : NaN))
  if (!Number.isNaN(m)) return PLACEHOLDERS.find(([, ids]) => ids.includes(m))?.[0] ?? `model_placeholder_m${m}`
  return name ?? MODELS[id] ?? (id ? `antigravity-model-${id}` : undefined)
}

function usage(m: Message | undefined) {
  if (!m) return
  const reasoning = int(m, 9), output = int(m, 3) || reasoning + int(m, 10)
  const u = { input: int(m, 2), output, cacheWrite: int(m, 4), cacheRead: int(m, 5), reasoning: Math.min(reasoning, output) }
  if (!(u.input + u.output + u.cacheRead + u.cacheWrite)) return
  return { ...u, model: int(m, 1), id: text(m, 11) ?? text(m, 7) ?? text(m, 12) }
}

const dirs = (ctx: Context) => roots(ctx, 'ANTIGRAVITY_DATA_DIR',
  ...['antigravity', 'antigravity-cli', 'antigravity-ide', 'antigravity-backup', 'antigravity-acp'].map(d => path.join(ctx.home, '.gemini', d)),
  path.join(ctx.home, '.config/antigravity'))

export const antigravity: Adapter = {
  id: 'antigravity',
  name: 'Antigravity',
  capabilities: { tokens: 'exact', cache: 'partial', models: 'partial', timestamps: 'partial', projects: 'partial', cost: 'none' },
  notes: 'Token counts come from an undocumented binary format decoded by field number, so an app update can break it. Some models are stored only as internal numbers and may appear as placeholders.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => upsert(dirs(ctx).flatMap(d => walk(path.basename(d) === 'conversations' ? d : path.join(d, 'conversations'), n => n.endsWith('.db'), 2))),
  read(r) {
    r.db(db => {
      const session = path.basename(r.path, '.db')
      const all = (table: string, col: string): { idx: number; blob: Message }[] =>
        !columns(db, table).has(col) ? [] : db.prepare(`SELECT rowid idx, ${col} d FROM ${table} WHERE ${col} IS NOT NULL ORDER BY rowid`).all()
          .flatMap((x: any) => { const blob = decode(Buffer.from(x.d)); return blob ? [{ idx: x.idx, blob }] : [] })
      const trajectory = all('trajectory_metadata_blob', 'data')[0]?.blob
      const folder = text(sub(trajectory, 1), 1) ?? text(sub(trajectory, 1), 2)
      const project = folder?.startsWith('file://') ? decodeURIComponent(folder.slice(7)) : undefined
      const steps = new Map(all('steps', 'metadata').map(s => [s.idx, s.blob]))
      const stepTime = (s: Message | undefined) => stamp(sub(s, 8)) || stamp(sub(s, 1))
      let last = stamp(sub(trajectory, 2))
      const seen = new Set<string>()
      const add = (u: ReturnType<typeof usage>, key: string, ts: number, model: string | undefined) => {
        if (!u || !(ts ||= last) || seen.has(u.id ?? key)) return
        last = ts
        seen.add(u.id ?? key)
        const { id, model: _, ...tokens } = u
        r.emit({ key: `${session}:${id ?? key}`, ts, session, project, model, provider: 'antigravity', ...tokens })
      }
      for (const { idx, blob } of all('gen_metadata', 'data')) {
        const chat = sub(blob, 1), main = usage(sub(chat, 4))
        const packed = blob.get(2)?.[0]
        const step = typeof packed === 'number' ? packed : Buffer.isBuffer(packed) && packed.length === 1 ? packed[0] : undefined
        const ts = stamp(sub(sub(chat, 9), 4)) || stepTime(step === undefined ? undefined : steps.get(step))
        const name = (u: ReturnType<typeof usage>) => modelName(text(chat, 19) ?? text(chat, 21), int(chat, 3) || (u?.model ?? 0))
        add(main, `gen${idx}`, ts, name(main))
        subs(chat, 17).forEach((x, i) => {
          const retry = usage(sub(x, 2))
          if (retry && !(main && retry.input === main.input && retry.output === main.output && retry.cacheRead === main.cacheRead)) add(retry, `gen${idx}:retry${i}`, ts, name(retry))
        })
      }
      // Steps repeat the same usage. They only add calls that have an id missing from gen_metadata.
      for (const [idx, s] of steps) {
        const u = usage(sub(s, 9)), info = sub(s, 24)
        if (u?.id || (u && !seen.size)) add(u, `step${idx}`, stepTime(s), modelName(text(info, 12) ?? text(info, 8), int(info, 1) || u.model))
      }
    })
  },
}
