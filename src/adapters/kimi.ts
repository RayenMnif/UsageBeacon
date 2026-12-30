import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Adapter, Context } from '../types.ts'
import { append, exists, num, roots, str, time, walk } from '../util.ts'

const dirs = (ctx: Context) => roots(ctx, 'KIMI_DATA_DIR', path.join(ctx.home, '.kimi'), path.join(ctx.home, '.kimi-code'))
const rootOf = (file: string) => file.slice(0, file.lastIndexOf(`${path.sep}sessions${path.sep}`))

export const kimi: Adapter = {
  id: 'kimi',
  name: 'Kimi CLI',
  capabilities: { tokens: 'exact', cache: 'exact', models: 'partial', timestamps: 'exact', projects: 'partial', cost: 'none' },
  notes: 'Per-step usage from the wire log. Older versions do not record the model, so the one in the current config is assumed.',
  detect: ctx => dirs(ctx).filter(exists),
  sources: ctx => append(dirs(ctx).flatMap(d => walk(path.join(d, 'sessions'), n => n === 'wire.jsonl'))),
  async read(r) {
    const s = r.state
    if (!s.session) {
      const [folder, session] = r.path.split(`${path.sep}sessions${path.sep}`).at(-1)!.split(path.sep)
      s.session = session === 'wire.jsonl' ? folder : session
      s.project = r.ctx.projects.find(p => crypto.createHash('md5').update(p).digest('hex') === folder)
      try { s.model = str(JSON.parse(fs.readFileSync(path.join(rootOf(r.path), 'config.json'), 'utf8')).model) } catch {}
      s.model ??= 'kimi-for-coding'
    }
    await r.lines(l => l.includes('"token_usage"') || l.includes('"usage.record"'), row => {
      const old = row.message?.type === 'StatusUpdate' ? row.message.payload : undefined
      // Session-scoped records repeat the turn-scoped ones as a running sum.
      const u = old?.token_usage ?? (row.type === 'usage.record' && row.usageScope === 'turn' ? row.usage : undefined)
      const ts = time(row.timestamp ?? row.time)
      if (!u || !ts) return
      const t = { input: num(u.input_other ?? u.inputOther), output: num(u.output), cacheRead: num(u.input_cache_read ?? u.inputCacheRead), cacheWrite: num(u.input_cache_creation ?? u.inputCacheCreation) }
      if (t.input + t.output + t.cacheRead + t.cacheWrite) r.emit({ key: `${s.session}:${str(old?.message_id) ?? `${ts}:${Object.values(t).join()}`}`, ts, session: s.session, project: s.project, model: str(row.model) ?? s.model, provider: 'moonshot', ...t })
    })
  },
}
